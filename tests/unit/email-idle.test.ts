import type { Database } from "../../src/database/database";
import {
  EmailService,
  encryptEmail,
} from "../../src/modules/email/email.service";
import { AccountEmailTransport } from "../../src/modules/email/email-transport";
import { requestBackgroundWake } from "../../src/shared/background-wake";

interface PendingMail {
  id: string;
  status: "pending" | "sending" | "sent" | "failed";
  attempts: number;
  next_attempt_at: number;
  encrypted_payload: string;
}
let service: EmailService;
beforeEach(() => {
  jest.useFakeTimers({ now: new Date("2026-11-15T12:00:00Z") });
});
afterEach(() => {
  service?.onModuleDestroy();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

function fixture() {
  const pending: PendingMail[] = [];
  const query = jest.fn(
    async (
      sql: string,
      values: unknown[] = [],
    ): Promise<Record<string, unknown>[]> => {
      if (sql.startsWith("SELECT min(next_attempt_at)")) {
        const next = pending
          .filter((row) => ["pending", "sending"].includes(row.status))
          .map((row) => row.next_attempt_at);
        return [
          {
            next_attempt_at: next.length ? new Date(Math.min(...next)) : null,
            retry_after_ms: next.length ? Math.min(...next) - Date.now() : null,
          },
        ];
      }
      if (sql.includes("RETURNING id,encrypted_payload,attempts")) {
        const row = pending.find(
          (mail) =>
            ["pending", "sending"].includes(mail.status) &&
            mail.attempts < 6 &&
            mail.next_attempt_at <= Date.now(),
        );
        if (!row) return [];
        row.status = "sending";
        row.attempts += 1;
        row.next_attempt_at = Date.now() + 120_000;
        return [{ ...row, notification_id: null }];
      }
      if (sql.startsWith("UPDATE email_outbox SET status='sent'"))
        pending.find((row) => row.id === values[0])!.status = "sent";
      if (sql.startsWith("UPDATE email_outbox SET status=$2")) {
        const row = pending.find((mail) => mail.id === values[0])!;
        row.status = values[1] as PendingMail["status"];
        row.next_attempt_at = Date.now() + 120_000;
      }
      return [];
    },
  );
  service = new EmailService({ query } as unknown as Database);
  jest.spyOn(service, "configured", "get").mockReturnValue(true);
  const send = jest
    .spyOn(AccountEmailTransport.prototype, "send")
    .mockResolvedValue("isolated-provider-id");
  const add = (id: string, delay = 0) =>
    pending.push({
      id,
      status: "pending",
      attempts: 0,
      next_attempt_at: Date.now() + delay,
      encrypted_payload: encryptEmail({
        to: "isolated@example.test",
        name: "Test",
        kind: "password-changed",
      }),
    });
  return { query, send, add, pending };
}

test("an empty mail queue performs one startup scan and no idle database checks", async () => {
  const { query, send } = fixture();
  service.onModuleInit();
  await jest.advanceTimersByTimeAsync(0);
  const startupQueries = query.mock.calls.length;
  expect(startupQueries).toBeGreaterThan(0);
  await jest.advanceTimersByTimeAsync(86_400_000);
  expect(query).toHaveBeenCalledTimes(startupQueries);
  expect(send).not.toHaveBeenCalled();
  expect(jest.getTimerCount()).toBe(0);
});

test("a committed mail wake drains multiple messages immediately and returns to sleep", async () => {
  const { query, send, add, pending } = fixture();
  service.onModuleInit();
  await jest.advanceTimersByTimeAsync(0);
  add("one");
  add("two");
  add("three");
  requestBackgroundWake("email");
  await jest.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenCalledTimes(3);
  expect(pending.map((row) => row.status)).toEqual(["sent", "sent", "sent"]);
  const completedQueries = query.mock.calls.length;
  await jest.advanceTimersByTimeAsync(3_600_000);
  expect(query).toHaveBeenCalledTimes(completedQueries);
  expect(jest.getTimerCount()).toBe(0);
});

test("startup recovers durable future mail at its exact deadline without checking in between", async () => {
  const { query, send, add } = fixture();
  add("durable-retry", 600_000);
  service.onModuleInit();
  await jest.advanceTimersByTimeAsync(0);
  const startupQueries = query.mock.calls.length;
  await jest.advanceTimersByTimeAsync(599_999);
  expect(query).toHaveBeenCalledTimes(startupQueries);
  expect(send).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1);
  expect(send).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});

test("a transient provider failure retains its two-minute retry without polling", async () => {
  const { query, send, add, pending } = fixture();
  send.mockRejectedValueOnce(new Error("temporary provider outage"));
  add("retry");
  service.onModuleInit();
  await jest.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenCalledTimes(1);
  expect(pending[0]!.status).toBe("pending");
  const completedQueries = query.mock.calls.length;
  await jest.advanceTimersByTimeAsync(119_999);
  expect(query).toHaveBeenCalledTimes(completedQueries);
  expect(send).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(1);
  expect(send).toHaveBeenCalledTimes(2);
  expect(pending[0]!.status).toBe("sent");
  expect(jest.getTimerCount()).toBe(0);
});

test("retry deadlines use the database clock even when its timestamp is behind the application clock", async () => {
  const { query, send, add } = fixture();
  add("clock-skew", 600_000);
  const originalQuery = query.getMockImplementation()!;
  query.mockImplementation(async (sql, values) => {
    const result = await originalQuery(sql, values);
    return sql.startsWith("SELECT min(next_attempt_at)")
      ? result.map((row) =>
          "next_attempt_at" in row && row.next_attempt_at
            ? { ...row, next_attempt_at: new Date(Date.now() - 600_000) }
            : row,
        )
      : result;
  });
  service.onModuleInit();
  await jest.advanceTimersByTimeAsync(0);
  const initialQueries = query.mock.calls.length;
  await jest.advanceTimersByTimeAsync(599_999);
  expect(query).toHaveBeenCalledTimes(initialQueries);
  expect(send).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1);
  expect(send).toHaveBeenCalledTimes(1);
});

test("disabled email never starts idle SQL or timers", async () => {
  const { query } = fixture();
  jest.spyOn(service, "configured", "get").mockReturnValue(false);
  service.onModuleInit();
  requestBackgroundWake("email");
  await jest.advanceTimersByTimeAsync(86_400_000);
  expect(query).not.toHaveBeenCalled();
  expect(jest.getTimerCount()).toBe(0);
});

test("an enqueue committing during the final deadline query is not stranded", async () => {
  const { query, send, add, pending } = fixture();
  service.onModuleInit();
  await jest.advanceTimersByTimeAsync(0);
  const originalQuery = query.getMockImplementation()!;
  let finishDeadline!: () => void;
  let paused = false;
  query.mockImplementation(async (sql, values) => {
    if (sql.startsWith("SELECT min(next_attempt_at)") && !paused) {
      paused = true;
      await new Promise<void>((resolve) => {
        finishDeadline = resolve;
      });
      return [{ next_attempt_at: null, retry_after_ms: null }];
    }
    return originalQuery(sql, values);
  });
  requestBackgroundWake("email");
  await jest.advanceTimersByTimeAsync(0);
  expect(paused).toBe(true);
  add("committed-during-scan");
  requestBackgroundWake("email");
  finishDeadline();
  await jest.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenCalledTimes(1);
  expect(pending[0]!.status).toBe("sent");
  expect(jest.getTimerCount()).toBe(0);
});

test("a database failure retries recovery, then stops checking the empty queue", async () => {
  const { query } = fixture();
  query.mockRejectedValueOnce(new Error("temporary database outage"));
  service.onModuleInit();
  await jest.advanceTimersByTimeAsync(0);
  expect(query).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(29_999);
  expect(query).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(1);
  const recoveredQueries = query.mock.calls.length;
  expect(recoveredQueries).toBeGreaterThan(1);
  await jest.advanceTimersByTimeAsync(86_400_000);
  expect(query).toHaveBeenCalledTimes(recoveredQueries);
  expect(jest.getTimerCount()).toBe(0);
});
