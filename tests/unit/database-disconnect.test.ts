import "reflect-metadata";
import { EventEmitter } from "node:events";
import type { PoolClient } from "pg";
import { Database } from "../../src/database/database";
import { logger } from "../../src/shared/logger";
import {
  registerAfterCommit,
  subscribeBackgroundWake,
} from "../../src/shared/background-wake";

jest.mock("../../src/config/environment", () => ({
  env: { DATABASE_URL: "postgres://runtime:unused@localhost/isolated_test" },
}));
jest.mock("../../src/shared/logger", () => ({ logger: { warn: jest.fn() } }));

function transactionClient() {
  const events = new EventEmitter();
  return Object.assign(events, {
    query: jest.fn().mockResolvedValue({ rows: [] }),
    release: jest.fn(),
  });
}

test("an idle-pool disconnect is handled without stopping the application", async () => {
  const db = new Database();
  try {
    const error = Object.assign(new Error("read ECONNABORTED"), {
      code: "ECONNABORTED",
    });
    expect(() => db.pool.emit("error", error)).not.toThrow();
    expect(logger.warn).toHaveBeenCalledWith(
      { err: error },
      expect.stringContaining("pool will replace"),
    );
    const query = jest
      .spyOn(db.pool, "query")
      .mockResolvedValueOnce({ rows: [{ available: true }] } as never);
    await expect(db.query("SELECT true AS available")).resolves.toEqual([
      { available: true },
    ]);
    expect(query).toHaveBeenCalledTimes(1);
  } finally {
    await db.onModuleDestroy();
  }
});

test("a disconnect between transaction queries fails once, discards the client and does not replay work", async () => {
  const db = new Database();
  const client = transactionClient();
  jest.spyOn(db.pool, "connect").mockResolvedValue(client as unknown as never);
  const error = new Error("connection terminated");
  const operation = jest.fn(async (_client: PoolClient) => {
    client.emit("error", error);
    return "must not commit";
  });
  try {
    await expect(db.transaction(operation)).rejects.toBe(error);
    expect(operation).toHaveBeenCalledTimes(1);
    expect(client.query.mock.calls.map(([sql]) => sql)).toEqual(["BEGIN"]);
    expect(client.release).toHaveBeenCalledWith(true);
    expect(client.listenerCount("error")).toBe(0);
  } finally {
    await db.onModuleDestroy();
  }
});

test("rollback failure preserves the operation error and evicts the unusable connection", async () => {
  const db = new Database();
  const client = transactionClient();
  client.query
    .mockResolvedValueOnce({ rows: [] })
    .mockRejectedValueOnce(new Error("socket closed"));
  jest.spyOn(db.pool, "connect").mockResolvedValue(client as unknown as never);
  const error = new Error("operation failed");
  try {
    await expect(
      db.transaction(async () => {
        throw error;
      }),
    ).rejects.toBe(error);
    expect(client.release).toHaveBeenCalledWith(true);
    expect(client.listenerCount("error")).toBe(0);
  } finally {
    await db.onModuleDestroy();
  }
});

test("successful transactions release normally and remove their scoped listener", async () => {
  const db = new Database();
  const client = transactionClient();
  jest.spyOn(db.pool, "connect").mockResolvedValue(client as unknown as never);
  try {
    await expect(db.transaction(async () => "saved")).resolves.toBe("saved");
    expect(client.query.mock.calls.map(([sql]) => sql)).toEqual([
      "BEGIN",
      "COMMIT",
    ]);
    expect(client.release).toHaveBeenCalledWith(false);
    expect(client.listenerCount("error")).toBe(0);
  } finally {
    await db.onModuleDestroy();
  }
});

test("outbox consumers wake once only after the transaction commit succeeds", async () => {
  const db = new Database();
  const client = transactionClient();
  jest.spyOn(db.pool, "connect").mockResolvedValue(client as unknown as never);
  const order: string[] = [];
  client.query.mockImplementation(async (sql: string) => {
    order.push(sql);
    return { rows: [] };
  });
  const unsubscribe = subscribeBackgroundWake("jobs", () => order.push("wake"));
  try {
    await db.transaction(async (connection) => {
      registerAfterCommit(connection, "jobs");
      registerAfterCommit(connection, "jobs");
      expect(order).toEqual(["BEGIN"]);
    });
    expect(order).toEqual(["BEGIN", "COMMIT", "wake"]);
  } finally {
    unsubscribe();
    await db.onModuleDestroy();
  }
});

test.each(["operation", "commit"])(
  "outbox consumers never wake after a failed %s or a later reused client",
  async (failure) => {
    const db = new Database();
    const client = transactionClient();
    jest
      .spyOn(db.pool, "connect")
      .mockResolvedValue(client as unknown as never);
    const error = new Error("transaction failed");
    const wake = jest.fn();
    const unsubscribe = subscribeBackgroundWake("jobs", wake);
    if (failure === "commit")
      client.query.mockImplementation(async (sql: string) => {
        if (sql === "COMMIT") throw error;
        return { rows: [] };
      });
    try {
      await expect(
        db.transaction(async (connection) => {
          registerAfterCommit(connection, "jobs");
          if (failure === "operation") throw error;
        }),
      ).rejects.toBe(error);
      expect(wake).not.toHaveBeenCalled();
      client.query.mockResolvedValue({ rows: [] });
      await db.transaction(async () => undefined);
      expect(wake).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
      await db.onModuleDestroy();
    }
  },
);
