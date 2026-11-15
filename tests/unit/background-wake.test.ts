import type { PoolClient } from "pg";
import type { EventEmitter } from "node:events";
import {
  beginBackgroundTransaction,
  commitBackgroundTransaction,
  registerAfterCommit,
  requestBackgroundWake,
  rollbackBackgroundTransaction,
  subscribeBackgroundWake,
} from "../../src/shared/background-wake";
import { logger } from "../../src/shared/logger";

jest.mock("../../src/shared/logger", () => ({ logger: { warn: jest.fn() } }));

const unsubscribers: Array<() => void> = [];
const previousSend = Object.getOwnPropertyDescriptor(process, "send");
const previousConnected = Object.getOwnPropertyDescriptor(process, "connected");
const previousDisconnect = Object.getOwnPropertyDescriptor(
  process,
  "disconnect",
);
const previousIpcMode = process.env.NEPTUN_BACKGROUND_IPC;
const emitMessage = (message: unknown) =>
  (process as EventEmitter).emit("message", message);

afterEach(async () => {
  for (const unsubscribe of unsubscribers.splice(0)) unsubscribe();
  // Consume a wake intentionally sent before registration in the previous test.
  const jobs = subscribeBackgroundWake("jobs", () => undefined);
  const email = subscribeBackgroundWake("email", () => undefined);
  await Promise.resolve();
  jobs();
  email();
  for (const [name, descriptor] of [
    ["send", previousSend],
    ["connected", previousConnected],
    ["disconnect", previousDisconnect],
  ] as const) {
    if (descriptor) Object.defineProperty(process, name, descriptor);
    else Reflect.deleteProperty(process, name);
  }
  if (previousIpcMode === undefined) delete process.env.NEPTUN_BACKGROUND_IPC;
  else process.env.NEPTUN_BACKGROUND_IPC = previousIpcMode;
  jest.restoreAllMocks();
});

test("transaction wakes are coalesced until commit and discarded on rollback", () => {
  const client = {} as PoolClient;
  const jobs = jest.fn();
  const email = jest.fn();
  unsubscribers.push(
    subscribeBackgroundWake("jobs", jobs),
    subscribeBackgroundWake("email", email),
  );
  beginBackgroundTransaction(client);
  registerAfterCommit(client, "jobs");
  registerAfterCommit(client, "jobs");
  registerAfterCommit(client, "email");
  expect(jobs).not.toHaveBeenCalled();
  expect(email).not.toHaveBeenCalled();
  commitBackgroundTransaction(client);
  expect(jobs).toHaveBeenCalledTimes(1);
  expect(email).toHaveBeenCalledTimes(1);

  beginBackgroundTransaction(client);
  registerAfterCommit(client, "jobs");
  rollbackBackgroundTransaction(client);
  commitBackgroundTransaction(client);
  expect(jobs).toHaveBeenCalledTimes(1);
});

test("untracked raw clients cannot notify consumers before an unknown commit", () => {
  const jobs = jest.fn();
  unsubscribers.push(subscribeBackgroundWake("jobs", jobs));
  registerAfterCommit({} as PoolClient, "jobs");
  expect(jobs).not.toHaveBeenCalled();
});

test("wakes received during setup are retained until a consumer subscribes", async () => {
  emitMessage({
    type: "neptun-background-wake",
    kind: "jobs",
  });
  const jobs = jest.fn();
  const unsubscribe = subscribeBackgroundWake("jobs", jobs);
  unsubscribers.push(unsubscribe);
  expect(jobs).not.toHaveBeenCalled();
  await Promise.resolve();
  expect(jobs).toHaveBeenCalledTimes(1);
  unsubscribe();
  requestBackgroundWake("jobs");
  expect(jobs).toHaveBeenCalledTimes(1);
});

test("only jobs use IPC and incoming notifications are never echoed", () => {
  const send = jest.fn((_message, callback: (error: null) => void) => {
    callback(null);
    return true;
  });
  Object.defineProperty(process, "send", {
    configurable: true,
    value: send,
  });
  Object.defineProperty(process, "connected", {
    configurable: true,
    value: true,
  });
  requestBackgroundWake("jobs");
  requestBackgroundWake("email");
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]![0]).toEqual({
    type: "neptun-background-wake",
    kind: "jobs",
  });
  emitMessage({ type: "neptun-background-wake", kind: "jobs" });
  expect(send).toHaveBeenCalledTimes(1);
});

test("malformed IPC cannot wake local consumers", () => {
  const jobs = jest.fn();
  const email = jest.fn();
  unsubscribers.push(
    subscribeBackgroundWake("jobs", jobs),
    subscribeBackgroundWake("email", email),
  );
  for (const message of [
    null,
    "jobs",
    {},
    { type: "other", kind: "jobs" },
    { type: "neptun-background-wake", kind: "email" },
  ])
    emitMessage(message);
  expect(jobs).not.toHaveBeenCalled();
  expect(email).not.toHaveBeenCalled();
});

test("a listener or IPC failure cannot turn a committed write into an error", () => {
  const broken = jest.fn(() => {
    throw new Error("listener failed");
  });
  const healthy = jest.fn();
  unsubscribers.push(
    subscribeBackgroundWake("jobs", broken),
    subscribeBackgroundWake("jobs", healthy),
  );
  Object.defineProperty(process, "send", {
    configurable: true,
    value: () => {
      throw new Error("channel closed");
    },
  });
  Object.defineProperty(process, "connected", {
    configurable: true,
    value: true,
  });
  const client = {} as PoolClient;
  beginBackgroundTransaction(client);
  registerAfterCommit(client, "jobs");
  expect(() => commitBackgroundTransaction(client)).not.toThrow();
  expect(healthy).toHaveBeenCalledTimes(1);
  expect(logger.warn).toHaveBeenCalledTimes(2);
});

test("failed IPC delivery asks the combined supervisor to recover the durable outbox", () => {
  process.env.NEPTUN_BACKGROUND_IPC = "1";
  const disconnect = jest.fn();
  Object.defineProperty(process, "connected", {
    configurable: true,
    value: true,
  });
  Object.defineProperty(process, "disconnect", {
    configurable: true,
    value: disconnect,
  });
  Object.defineProperty(process, "send", {
    configurable: true,
    value: (_message: unknown, callback: (error: Error) => void) => {
      callback(new Error("IPC delivery failed"));
      return false;
    },
  });
  expect(() => requestBackgroundWake("jobs")).not.toThrow();
  expect(disconnect).toHaveBeenCalledTimes(1);
});
