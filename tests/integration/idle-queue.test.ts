import "reflect-metadata";
import { randomUUID } from "node:crypto";
import PgBoss from "pg-boss";
import { Database } from "../../src/database/database";
import { IdleWorker } from "../../src/worker/idle-worker";
import { registerAiConsumers } from "../../src/worker/ai/consumer";
import {
  registerAfterCommit,
  subscribeBackgroundWake,
} from "../../src/shared/background-wake";

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(ready: () => boolean, description: string) {
  const deadline = Date.now() + 10_000;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(description);
    await delay(20);
  }
}

test("real PostgreSQL queues sleep empty, wake only after commit, retain concurrent pickup and timed retries", async () => {
  const db = new Database();
  const queue = `idle-${randomUUID()}`;
  const executeSql = jest.fn((text: string, values: unknown[]) =>
    db.pool.query(text, values),
  );
  const boss = new PgBoss({
    db: { executeSql },
    supervise: false,
    schedule: false,
  });
  let organizationId: string | undefined;
  const consumers: string[] = [];
  const processed: string[] = [];
  const errors: unknown[] = [];
  let idleCount = 0;
  let checks = 0;
  let retryAttempts = 0;
  let releaseSlow!: () => void;
  const slow = new Promise<void>((resolve) => {
    releaseSlow = resolve;
  });
  const worker = new IdleWorker(
    {
      start: async () => {
        consumers.push(
          ...(await registerAiConsumers(boss, queue, 2, 0.5, async (data) => {
            if (data.slow) await slow;
            if (data.retry && ++retryAttempts === 1)
              throw new Error("Temporary fixture failure");
            processed.push(String(data.label));
          })),
        );
      },
      pause: async () => {
        for (const id of consumers.splice(0)) await boss.offWork({ id });
      },
      check: async () => {
        checks++;
        await db.transaction(async (client) => {
          const rows = await client.query<{ id: string; payload: object }>(
            "SELECT id,payload FROM job_outbox WHERE queue=$1 AND dispatched_at IS NULL FOR UPDATE SKIP LOCKED",
            [queue],
          );
          for (const row of rows.rows) {
            await boss.send(queue, row.payload, { id: row.id });
            await client.query(
              "UPDATE job_outbox SET dispatched_at=now() WHERE id=$1",
              [row.id],
            );
          }
        });
        for (const id of consumers) boss.notifyWorker(id);
        const [state] = await db.query<{ busy: boolean; next_at: Date | null }>(
          "SELECT coalesce(bool_or(state='active' OR start_after<=now()),false) busy,min(start_after) FILTER(WHERE start_after>now()) next_at FROM pgboss.job WHERE name=$1 AND state IN ('created','retry','active')",
          [queue],
        );
        return { busy: state!.busy, nextAt: state!.next_at };
      },
      onIdle: async () => {
        idleCount++;
      },
      onError: (error) => {
        errors.push(error);
      },
    },
    50,
  );
  const unsubscribe = subscribeBackgroundWake("jobs", () => worker.wake());
  try {
    await boss.start();
    await boss.createQueue(queue);
    organizationId = (
      await db.query<{ id: string }>(
        "INSERT INTO organizations(name,slug) VALUES('Idle queue fixture',$1) RETURNING id",
        [randomUUID()],
      )
    )[0]!.id;
    worker.wake();
    await until(() => idleCount > 0, "Queue did not become idle");
    // Wait beyond the normal consumer polling interval; offWork must actually
    // remove the empty fetch loop, rather than merely hiding its results.
    await delay(100);
    const idleQueries = executeSql.mock.calls.length;
    const idleChecks = checks;
    await delay(650);
    expect(executeSql).toHaveBeenCalledTimes(idleQueries);
    expect(checks).toBe(idleChecks);

    let allowCommit!: () => void;
    let inserted!: () => void;
    const insertedPromise = new Promise<void>((resolve) => {
      inserted = resolve;
    });
    const commitGate = new Promise<void>((resolve) => {
      allowCommit = resolve;
    });
    const insertion = db.transaction(async (client) => {
      for (const payload of [
        { slow: true, label: "slow" },
        { label: "fast-one" },
        { label: "fast-two" },
      ])
        await client.query(
          "INSERT INTO job_outbox(organization_id,queue,job_key,payload) VALUES($1,$2,$3,$4)",
          [organizationId, queue, randomUUID(), payload],
        );
      registerAfterCommit(client, "jobs");
      inserted();
      await commitGate;
    });
    await insertedPromise;
    await delay(100);
    expect(checks).toBe(idleChecks);
    expect(processed).toEqual([]);
    allowCommit();
    await insertion;
    await until(
      () => processed.includes("fast-two"),
      "Fast slot did not refill after a committed wake",
    );
    expect(processed).not.toContain("slow");
    releaseSlow();
    await until(
      () => processed.includes("slow") && idleCount > 1,
      "Queue did not drain and pause",
    );

    const idleBeforeRetry = idleCount;
    await boss.send(
      queue,
      { retry: true, label: "retried" },
      { retryLimit: 1, retryDelay: 1 },
    );
    worker.wake();
    await until(
      () => retryAttempts === 1 && idleCount > idleBeforeRetry,
      "Future retry did not suspend until its deadline",
    );
    const sleepingRetryChecks = checks;
    await delay(200);
    expect(checks).toBe(sleepingRetryChecks);
    await until(
      () => processed.includes("retried"),
      "Durable retry was not picked up at its deadline",
    );
    expect(retryAttempts).toBe(2);
    expect(errors).toEqual([]);
  } finally {
    releaseSlow();
    unsubscribe();
    await worker.stop();
    await boss.stop({ graceful: true, timeout: 5000 });
    await db.query("DELETE FROM pgboss.job WHERE name=$1", [queue]);
    await db.query("DELETE FROM job_outbox WHERE queue=$1", [queue]);
    await db.query("DELETE FROM pgboss.queue WHERE name=$1", [queue]);
    if (organizationId)
      await db.query("DELETE FROM organizations WHERE id=$1", [organizationId]);
    await db.onModuleDestroy();
  }
});
