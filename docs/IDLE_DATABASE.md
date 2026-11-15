# Idle database operation

Production uses the combined API/worker supervisor. The supervisor opens a child-process IPC channel for wake hints, so no extra Redis service, public endpoint, secret, or database LISTEN connection is required.

Outbox inserts register wake hints with their transaction. The hint is emitted only after COMMIT succeeds; a rollback never starts a job or sends an email. Queue processing and email delivery remain durable in PostgreSQL. If a process or its IPC channel fails, the combined service restarts and discovers committed pending work at startup.

While queue work exists, the existing AI concurrency and fast two-second polling remain. New committed work also wakes the consumers directly. The worker never suspends a live PostgreSQL queue job. When empty, consumers are stopped and built-in PgBoss scheduler/supervision timers are disabled; maintenance and reconciliation run during work, and known future retries/recovery deadlines use local timers. The database pools release idle connections normally.

Email drains immediately after a committed enqueue and then arms only the next known retry deadline. An empty email queue has no polling timer. Provider idempotency, access rechecks, expiry, and retry limits are unchanged.

Catalog fetching still runs every three local calendar days at 03:00 Europe/Belgrade, with the existing durable lock and eligibility gate. Its next deadline is computed in memory from durable history rather than checked every minute/day. Successful manual refreshes postpone the automatic run; failed automatic attempts still count. Startup reconstructs the timer and catches up when overdue.

The hosting `/ready` probe makes an initial coalesced database check and caches successful readiness for the process lifetime. It therefore does not continuously wake PostgreSQL. This is startup/process readiness, not a continuous database availability monitor; actual requests retain their normal database error handling. Initial failures are retried and return a generic 503 without connection details.

Standalone development processes retain queue polling because separate `npm run dev` and `npm run worker` terminals lack the combined IPC channel. Use the combined runtime when verifying Neon suspension.

Neon can suspend only after its configured five-minute inactivity period. Its first request after suspension incurs a wake delay. Browser status requests, other connected clients, operator tools, or genuine pending work may legitimately keep it active. Cost savings must be confirmed from actual idle compute usage rather than promised from timer changes alone.

## Verification on 15 November 2026

Backend production build, typecheck and lint pass. The complete backend regression run passes 533 tests across 90 suites. A separate real-PostgreSQL/PgBoss integration test verifies post-COMMIT wake-up, empty-queue SQL suspension, concurrent job pickup and delayed retry wake-up. Older AI fixtures were updated to the existing negative-cache/cutout validation contract; AI runtime behavior was not changed.

Frontend production build, typecheck and lint pass, and all 33 focused idle/resume regression tests pass. A full side-by-side run against unchanged frontend commit ed25978 found no newly failing test names: 43 failing assertions in the changed checkout also fail in the unchanged baseline. These pre-existing broader frontend failures remain outside this change. Frontend release commit: 412f745.

Live suspension is distinct from local verification: the running Render worker must log that queue polling is paused, all open Neptun tabs must load the new frontend, and Neon then needs five minutes without database traffic. First-request wake latency remains an inherent Neon behavior; no reduced compute capacity or AI concurrency is used to obtain savings.

An additional compiled-worker probe used a fresh localhost `_test` database with no Neptun organization, disabled AI/mail, and no external crawling. It verified startup suspension, stable PostgreSQL query timestamps while idle, an IPC wake after a committed asset job, successful job completion, a return to idle with stable query timestamps, and graceful shutdown. The temporary database/storage were removed.
