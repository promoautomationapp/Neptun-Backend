import type { Database } from "../database/database";
import type { IdleWorkState } from "./idle-worker";

/** Read durable deadlines only while awake. Empty queues need no next check. */
export async function readWorkerWorkState(
  db: Pick<Database, "query">,
  queues: readonly string[],
  maintenanceNotBefore: number,
): Promise<IdleWorkState> {
  const [state] = await db.query<{
    busy: boolean;
    outbox: boolean;
    next_job_at: Date | null;
    database_now: Date;
  }>(
    `SELECT coalesce(bool_or(state='active' OR start_after<=now()),false) busy,
       min(start_after) FILTER(WHERE state IN ('created','retry') AND start_after>now()) next_job_at,
       now() database_now,EXISTS(SELECT 1 FROM job_outbox WHERE dispatched_at IS NULL) outbox
     FROM pgboss.job WHERE name=ANY($1::text[]) AND state IN ('created','retry','active')`,
    [queues],
  );
  if (!state) throw new Error("Background work state is unavailable.");
  // Recovery history is inspected only as the worker becomes idle, rather than
  // adding joins over all AI history to the active two-second pickup cadence.
  if (state.busy || state.outbox) return { busy: true, nextAt: null };
  const deadlines: number[] = [];
  if (state.next_job_at)
    deadlines.push(
      Date.now() +
        Math.max(1, state.next_job_at.getTime() - state.database_now.getTime()),
    );
  const [recovery] = await db.query<{
    next_recovery_at: Date | null;
    database_now: Date;
  }>(
    `WITH recovery_deadlines AS (
       SELECT CASE WHEN a.status='queued' THEN o.dispatched_at+interval '2 minutes'
         ELSE a.started_at+interval '16 minutes' END deadline
       FROM ai_jobs a JOIN job_outbox o ON o.organization_id=a.organization_id
         AND o.payload->>'organizationId'=a.organization_id::text
         AND o.payload->>'jobId'=a.id::text AND o.queue IN ('ai-image','ai-text')
       LEFT JOIN pgboss.job q ON q.id=o.id AND q.name=o.queue
       WHERE a.status IN ('queued','running') AND o.dispatched_at IS NOT NULL
         AND (q.id IS NULL OR q.state IN ('completed','cancelled','failed'))
       UNION ALL
       SELECT r.heartbeat_at+interval '90 seconds'
       FROM pgboss.job j JOIN catalog_sync_runs r ON j.data->>'runId'=r.id::text
         AND j.data->>'organizationId'=r.organization_id::text
       WHERE j.name='catalog-refresh' AND j.state IN ('active','failed') AND r.status='running'
     )
     SELECT now() database_now,min(deadline) next_recovery_at FROM recovery_deadlines`,
  );
  if (!recovery) throw new Error("Background recovery state is unavailable.");
  const localNow = Date.now();
  const databaseNow = recovery.database_now.getTime();
  if (recovery.next_recovery_at)
    deadlines.push(
      Math.max(
        localNow +
          Math.max(1, recovery.next_recovery_at.getTime() - databaseNow + 1),
        // Recovery uses strict age comparisons and a 30-second maintenance cadence.
        // An already-due orphan must not produce a one-millisecond polling loop.
        maintenanceNotBefore,
      ),
    );
  return {
    busy: false,
    nextAt: deadlines.length ? new Date(Math.min(...deadlines)) : null,
  };
}
