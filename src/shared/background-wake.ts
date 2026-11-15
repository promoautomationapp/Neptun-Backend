import type { PoolClient } from "pg";
import { logger } from "./logger";

export type BackgroundWakeKind = "jobs" | "email";
type WakeListener = () => void;

const listeners = new Map<BackgroundWakeKind, Set<WakeListener>>();
const pending = new Set<BackgroundWakeKind>();
const transactions = new WeakMap<PoolClient, Set<BackgroundWakeKind>>();

function wakeDeliveryFailed(error: unknown): void {
  logger.warn({ err: error }, "Background worker wake could not be sent");
  // The durable outbox is safe, but an idle worker cannot discover it without
  // this signal. Tell the supervisor to restart both children and recover it.
  if (
    process.env.NEPTUN_BACKGROUND_IPC === "1" &&
    process.connected &&
    process.disconnect
  ) {
    try {
      process.disconnect();
    } catch {
      // A concurrently closed channel already notifies the supervisor.
    }
  }
}

function notifyLocal(kind: BackgroundWakeKind): void {
  const subscribers = listeners.get(kind);
  if (!subscribers?.size) {
    pending.add(kind);
    return;
  }
  pending.delete(kind);
  for (const subscriber of [...subscribers]) {
    try {
      subscriber();
    } catch (error) {
      // A wake hint must never turn a committed save into a failed request.
      logger.warn({ err: error, kind }, "Background wake callback failed");
    }
  }
}

/** Deliver locally and, for the combined API, wake the separate worker process. */
export function requestBackgroundWake(kind: BackgroundWakeKind): void {
  notifyLocal(kind);
  if (kind !== "jobs" || !process.connected || !process.send) return;
  try {
    process.send({ type: "neptun-background-wake", kind }, (error) => {
      if (error) wakeDeliveryFailed(error);
    });
  } catch (error) {
    wakeDeliveryFailed(error);
  }
}

/** Startup notifications are retained until their consumer has registered. */
export function subscribeBackgroundWake(
  kind: BackgroundWakeKind,
  callback: WakeListener,
): () => void {
  let subscribers = listeners.get(kind);
  if (!subscribers) {
    subscribers = new Set();
    listeners.set(kind, subscribers);
  }
  subscribers.add(callback);
  if (pending.has(kind))
    queueMicrotask(() => {
      if (pending.has(kind)) notifyLocal(kind);
    });
  return () => {
    subscribers.delete(callback);
  };
}

// IPC is established by the combined supervisor before either child starts.
// Install this at import time so a wake arriving during worker setup is retained.
process.on("message", (message: unknown) => {
  if (
    typeof message === "object" &&
    message !== null &&
    "type" in message &&
    message.type === "neptun-background-wake" &&
    "kind" in message &&
    message.kind === "jobs"
  )
    notifyLocal("jobs");
});

/** Only Database.transaction owns these scopes; raw clients cannot wake early. */
export function beginBackgroundTransaction(client: PoolClient): void {
  transactions.set(client, new Set());
}

export function registerAfterCommit(
  client: PoolClient,
  kind: BackgroundWakeKind,
): void {
  transactions.get(client)?.add(kind);
}

export function commitBackgroundTransaction(client: PoolClient): void {
  const wakes = transactions.get(client);
  transactions.delete(client);
  for (const kind of wakes ?? []) requestBackgroundWake(kind);
}

export function rollbackBackgroundTransaction(client: PoolClient): void {
  transactions.delete(client);
}
