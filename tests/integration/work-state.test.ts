import "reflect-metadata";
import { randomUUID } from "node:crypto";
import type { PoolClient, QueryResultRow } from "pg";
import PgBoss from "pg-boss";
import { Database } from "../../src/database/database";
import { readWorkerWorkState } from "../../src/worker/work-state";

describe("durable idle-worker deadlines", () => {
  const db = new Database();
  const queue = `idle-state-${randomUUID()}`;
  const jobIds: string[] = [];
  let client: PoolClient;
  const isolated = {
    async query<T extends QueryResultRow>(
      sql: string,
      values: readonly unknown[] = [],
    ): Promise<T[]> {
      return (await client.query<T>(sql, [...values])).rows;
    },
  };
  beforeAll(async () => {
    const boss = new PgBoss({
      connectionString: process.env.DATABASE_URL!,
      supervise: false,
      schedule: false,
    });
    try {
      await boss.start();
      for (const name of [queue, "ai-image", "catalog-refresh"])
        await boss.createQueue(name);
    } finally {
      await boss.stop();
    }
    client = await db.pool.connect();
    // Session-local fixtures prevent existing integration tenants from masking
    // whether this worker would be completely idle. The PgBoss SQL is real.
    await client.query(
      "CREATE TEMP TABLE ai_jobs(id uuid,organization_id uuid,status text,started_at timestamptz)",
    );
    await client.query(
      "CREATE TEMP TABLE job_outbox(id uuid,organization_id uuid,queue text,payload jsonb,dispatched_at timestamptz)",
    );
    await client.query(
      "CREATE TEMP TABLE catalog_sync_runs(id uuid,organization_id uuid,status text,heartbeat_at timestamptz)",
    );
  });
  afterEach(async () => {
    await client.query("DELETE FROM pgboss.job WHERE id=ANY($1::uuid[])", [
      jobIds.splice(0),
    ]);
    await client.query("TRUNCATE ai_jobs,job_outbox,catalog_sync_runs");
  });
  afterAll(async () => {
    if (client) {
      await client.query(
        "DROP TABLE IF EXISTS pg_temp.ai_jobs,pg_temp.job_outbox,pg_temp.catalog_sync_runs",
      );
      await client.query("DELETE FROM pgboss.queue WHERE name=$1", [queue]);
      client.release();
    }
    await db.onModuleDestroy();
  });

  async function queueJob(
    name: string,
    state: string,
    data: object = {},
    delaySeconds = 0,
  ) {
    const id = randomUUID();
    jobIds.push(id);
    await client.query(
      "INSERT INTO pgboss.job(id,name,state,data,start_after,started_on) VALUES($1,$2,$3,$4,now()+make_interval(secs=>$5),now())",
      [id, name, state, data, delaySeconds],
    );
    return id;
  }

  test("empty durable state has no future wake; delayed retries wake at their real deadline", async () => {
    expect(await readWorkerWorkState(isolated, [queue], 0)).toEqual({
      busy: false,
      nextAt: null,
    });
    await queueJob(queue, "retry", {}, 60);
    const now = Date.now();
    const state = await readWorkerWorkState(isolated, [queue], 0);
    expect(state.busy).toBe(false);
    expect(state.nextAt!.getTime() - now).toBeGreaterThan(58_000);
    expect(state.nextAt!.getTime() - now).toBeLessThan(62_000);
  });

  test.each(["queued", "running"])(
    "a fresh orphaned %s AI job retains its reconciliation deadline",
    async (status) => {
      const organizationId = randomUUID(),
        aiId = randomUUID();
      const jobId = await queueJob("ai-image", "failed", {
        organizationId,
        jobId: aiId,
      });
      await client.query(
        "INSERT INTO ai_jobs VALUES($1,$2,$3,now()-interval '15 minutes')",
        [aiId, organizationId, status],
      );
      await client.query(
        "INSERT INTO job_outbox VALUES($1,$2,'ai-image',$3,now()-interval '1 minute')",
        [jobId, organizationId, { organizationId, jobId: aiId }],
      );
      const now = Date.now();
      const state = await readWorkerWorkState(isolated, [queue], 0);
      expect(state.busy).toBe(false);
      expect(state.nextAt!.getTime() - now).toBeGreaterThan(58_000);
      expect(state.nextAt!.getTime() - now).toBeLessThan(62_000);
    },
  );

  test("a failed catalog job waits for stale-heartbeat recovery, then completed runs need no wake", async () => {
    const organizationId = randomUUID(),
      runId = randomUUID();
    await queueJob("catalog-refresh", "failed", { organizationId, runId });
    await client.query(
      "INSERT INTO catalog_sync_runs VALUES($1,$2,'running',now())",
      [runId, organizationId],
    );
    const now = Date.now();
    const state = await readWorkerWorkState(isolated, [queue], 0);
    expect(state.busy).toBe(false);
    expect(state.nextAt!.getTime() - now).toBeGreaterThan(88_000);
    expect(state.nextAt!.getTime() - now).toBeLessThan(92_000);
    await client.query("UPDATE catalog_sync_runs SET status='completed'");
    expect(await readWorkerWorkState(isolated, [queue], 0)).toEqual({
      busy: false,
      nextAt: null,
    });
  });
});
