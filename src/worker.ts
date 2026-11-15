import "reflect-metadata";
import {
  processCatalogRefresh,
  processCatalogImages,
} from "./modules/catalog/catalog.processor";
import { processCatalogBrandImage } from "./modules/catalog/catalog-brands";
import { CatalogRepository } from "./modules/catalog/catalog.repository";
import { directConnection } from "./database/direct-connection";
import { POSTGRES_AUTH_OPTIONS } from "./database/postgres-options";
import { OpenAiProvider } from "./worker/ai/provider";
import { processAiJob } from "./worker/ai/processor";
import { z } from "zod";
import PgBoss from "pg-boss";
import { env } from "./config/environment";
import { logger } from "./shared/logger";
import { Database } from "./database/database";
import { LocalStorage } from "./modules/storage/local.storage";
import { R2Storage } from "./modules/storage/r2.storage";
import { generateVariants } from "./worker/variants.processor";
import { cleanupRejectedCutouts } from "./worker/cutout-cleanup";
import type { JsonObject } from "./shared/json";
import { recoverInterruptedCatalogJobs } from "./worker/catalog-recovery";
import { recoverInterruptedAiJobs } from "./worker/ai/recovery";
import { registerAiConsumers } from "./worker/ai/consumer";
import { configureImageRuntime } from "./shared/image-runtime";
import { startMemoryTelemetry } from "./shared/memory-telemetry";
import { subscribeBackgroundWake } from "./shared/background-wake";
import { IdleWorker } from "./worker/idle-worker";
import { planCatalogWake } from "./worker/catalog-timer";
import { readWorkerWorkState } from "./worker/work-state";

async function main(): Promise<void> {
  configureImageRuntime();
  const stopMemoryTelemetry = startMemoryTelemetry("worker");
  const connectionString = directConnection(
    env.DATABASE_URL,
    env.DIRECT_DATABASE_URL,
  );
  const boss = new PgBoss({
    ...POSTGRES_AUTH_OPTIONS,
    connectionString,
    pollingIntervalSeconds: env.QUEUE_POLL_SECONDS,
    // Both built-in timers query PostgreSQL while no work exists.
    supervise: false,
    schedule: false,
  });
  boss.on("error", (error) =>
    logger.error({ err: error }, "Worker queue error"),
  );
  await boss.start();
  const db = new Database(connectionString);
  const storage =
    env.STORAGE_DRIVER === "local"
      ? new LocalStorage(env.LOCAL_STORAGE_DIR)
      : new R2Storage();
  const queues = [
    "catalog-refresh",
    "catalog-images",
    "catalog-brand-images",
    "catalog-daily",
    "asset-variants",
    "ai-image",
    "ai-text",
  ];
  for (const queue of queues) await boss.createQueue(queue);
  const catalog = new CatalogRepository(db);
  let catalogTimer: ReturnType<typeof setTimeout> | undefined;
  const enqueueAutomaticCatalog = async () => {
    for (const organization of await db.query<{ id: string }>(
      "SELECT id FROM organizations WHERE slug='neptun'",
    ))
      await catalog.enqueue(organization.id, "daily");
  };
  let scheduleRunning: Promise<void> | undefined;
  let scheduleAgain = false;
  const armCatalog = (): Promise<void> => {
    scheduleAgain = true;
    if (scheduleRunning) return scheduleRunning;
    scheduleRunning = Promise.resolve()
      .then(async () => {
        while (scheduleAgain && !stopping) {
          scheduleAgain = false;
          clearTimeout(catalogTimer);
          const [history] = await db.query<{
            automatic_at: Date | null;
            manual_at: Date | null;
            running: boolean;
            stale_at: Date | null;
            current_time: Date;
          }>(
            `SELECT max(r.created_at) FILTER(WHERE r.trigger='daily') automatic_at,
            max(r.completed_at) FILTER(WHERE r.trigger='manual' AND r.status='completed') manual_at,
            coalesce(bool_or(r.status IN ('queued','running')),false) running,
            min(r.heartbeat_at+interval '2 hours') FILTER(WHERE r.status IN ('queued','running')) stale_at,
            now() current_time
           FROM organizations o LEFT JOIN catalog_sync_runs r ON r.organization_id=o.id
           WHERE o.slug='neptun' GROUP BY o.id`,
          );
          if (!history || stopping) return;
          const plan = planCatalogWake(
            {
              automaticAt: history.automatic_at,
              manualAt: history.manual_at,
              running: history.running,
              staleAt: history.stale_at,
            },
            history.current_time,
          );
          if (plan.enqueue) {
            // The repository first clears only rows past its existing two-hour
            // threshold, then applies the same durable three-day automatic gate.
            await enqueueAutomaticCatalog();
            worker.wake();
            // Re-read the committed attempt without recursive single-flight promises.
            scheduleAgain = true;
            continue;
          }
          const next = plan.nextAt;
          if (!next) return;
          catalogTimer = setTimeout(
            () => {
              void armCatalog().catch((error) => {
                logger.error(
                  { err: error },
                  "Catalog schedule failed; retrying",
                );
                catalogTimer = setTimeout(() => {
                  worker.wake();
                }, 2000);
              });
            },
            Math.max(1, next.getTime() - history.current_time.getTime()),
          );
          logger.info(
            { nextAt: next.toISOString() },
            "Next automatic catalog refresh scheduled",
          );
        }
      })
      .finally(() => {
        scheduleRunning = undefined;
      });
    return scheduleRunning;
  };
  const consumerIds: string[] = [];
  const startConsumers = async () => {
    consumerIds.push(
      await boss.work<{
        organizationId: string;
        brandId: number;
        sourceImageUrl: string;
      }>("catalog-brand-images", { batchSize: 2 }, async (jobs) => {
        await Promise.all(
          jobs.map((job) => processCatalogBrandImage(db, storage, job.data)),
        );
      }),
    );
    // Drain any durable ticks left by the previous release; new deadlines are local.
    consumerIds.push(await boss.work("catalog-daily", enqueueAutomaticCatalog));
    consumerIds.push(
      await boss.work<{ organizationId: string; runId: string }>(
        "catalog-refresh",
        { batchSize: 1 },
        async (jobs) => {
          for (const job of jobs) await processCatalogRefresh(db, job.data);
        },
      ),
    );
    consumerIds.push(
      await boss.work<{
        organizationId: string;
        productId: string;
        imageUrls: string[];
      }>("catalog-images", { batchSize: 2 }, async (jobs) => {
        await Promise.all(
          jobs.map((job) => processCatalogImages(db, storage, job.data)),
        );
      }),
    );
    consumerIds.push(
      await boss.work<JsonObject>(
        "asset-variants",
        {
          batchSize: 8,
          pollingIntervalSeconds: Math.min(env.QUEUE_POLL_SECONDS, 2),
        },
        async (jobs) => {
          for (const job of jobs)
            if (job.data.cleanupRejected === true)
              await cleanupRejectedCutouts(db, storage, job.data);
            else await generateVariants(db, storage, job.data);
        },
      ),
    );
    for (const [queue, concurrency] of [
      ["ai-image", env.AI_IMAGE_CONCURRENCY],
      ["ai-text", env.AI_TEXT_CONCURRENCY],
    ] as const) {
      consumerIds.push(
        ...(await registerAiConsumers(
          boss,
          queue,
          concurrency,
          Math.min(env.QUEUE_POLL_SECONDS, 2),
          async (data) => {
            const { organizationId } = z
              .object({ organizationId: z.uuid() })
              .parse(data);
            return processAiJob(
              db,
              storage,
              data,
              new OpenAiProvider(db, storage, organizationId),
            );
          },
        )),
      );
    }
  };
  let stopping = false;
  let dispatching = false;
  const dispatch = async () => {
    if (stopping || dispatching) return;
    dispatching = true;
    try {
      await db.transaction(async (client) => {
        const rows = await client.query<{
          id: string;
          queue: string;
          job_key: string;
          payload: JsonObject;
        }>(
          "SELECT id,queue,job_key,payload FROM job_outbox WHERE dispatched_at IS NULL ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 200",
        );
        for (const row of rows.rows) {
          const sent = await boss.send(row.queue, row.payload, {
            id: row.id,
            singletonKey: row.job_key,
            retryLimit:
              row.queue === "catalog-refresh"
                ? 0
                : row.queue.startsWith("ai-")
                  ? 1
                  : 2,
            retryDelay: 3,
            retryBackoff: true,
            expireInSeconds: row.queue === "catalog-refresh" ? 7200 : 900,
          });
          if (!sent && !(await boss.getJobById(row.queue, row.id)))
            throw new Error(
              `The job queue did not accept ${row.queue}. The outbox will retry.`,
            );
          await client.query(
            "UPDATE job_outbox SET dispatched_at=now() WHERE id=$1",
            [row.id],
          );
        }
      });
    } catch (error) {
      logger.error({ err: error }, "Outbox dispatch failed");
    } finally {
      dispatching = false;
    }
  };
  const idleEnabled =
    process.env.NEPTUN_BACKGROUND_IPC === "1" && Boolean(process.send);
  let lastMaintenance = 0;
  const worker = new IdleWorker(
    {
      start: startConsumers,
      pause: async () => {
        for (const id of consumerIds.splice(0)) await boss.offWork({ id });
      },
      check: async () => {
        await dispatch();
        if (Date.now() - lastMaintenance >= 30_000) {
          await recoverInterruptedCatalogJobs(db);
          await recoverInterruptedAiJobs(db);
          await boss.maintain();
          lastMaintenance = Date.now();
        }
        for (const id of consumerIds) boss.notifyWorker(id);
        const state = await readWorkerWorkState(
          db,
          queues,
          lastMaintenance + 30_000,
        );
        return { ...state, busy: !idleEnabled || state.busy };
      },
      onError: (error) =>
        logger.error(
          { err: error },
          "Background worker check failed; retrying",
        ),
      onIdle: async () => {
        await armCatalog();
        logger.info("Background queues idle; database polling paused");
      },
    },
    Math.min(env.QUEUE_POLL_SECONDS, 2) * 1000,
  );
  const unsubscribe = subscribeBackgroundWake("jobs", () => worker.wake());
  await recoverInterruptedCatalogJobs(db);
  await recoverInterruptedAiJobs(db);
  await armCatalog();
  worker.wake();
  if (!idleEnabled)
    logger.warn(
      "Standalone worker retains polling; use the combined runtime for idle database suspension",
    );
  logger.info("Neptun worker connected to PostgreSQL");
  const stop = async () => {
    stopping = true;
    stopMemoryTelemetry();
    clearTimeout(catalogTimer);
    unsubscribe();
    await worker.stop();
    await boss.stop({ graceful: true, timeout: 30_000 });
    await db.onModuleDestroy();
    process.exit(0);
  };
  process.once("SIGINT", () => {
    void stop();
  });
  process.once("SIGTERM", () => {
    void stop();
  });
}
void main().catch((error) => {
  logger.fatal({ err: error }, "Worker startup failed");
  process.exitCode = 1;
});
