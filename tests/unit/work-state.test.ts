import { readWorkerWorkState } from "../../src/worker/work-state";
import type { Database } from "../../src/database/database";

afterEach(() => jest.restoreAllMocks());

function fixture(overrides: Record<string, unknown> = {}) {
  const query = jest.fn().mockResolvedValue([
    {
      busy: false,
      outbox: false,
      next_job_at: null,
      next_recovery_at: null,
      database_now: new Date("2026-11-15T12:00:00Z"),
      ...overrides,
    },
  ]);
  return { db: { query } as unknown as Pick<Database, "query">, query };
}

test("no durable work means no periodic wake deadline", async () => {
  const { db } = fixture();
  expect(await readWorkerWorkState(db, ["ai-image"], 0)).toEqual({
    busy: false,
    nextAt: null,
  });
});

test.each([{ busy: true }, { outbox: true }])(
  "ready or running work retains fast processing: %p",
  async (state) => {
    const { db, query } = fixture(state);
    expect((await readWorkerWorkState(db, ["ai-image"], 0)).busy).toBe(true);
    expect(query).toHaveBeenCalledTimes(1);
  },
);

test("database-relative retry timing cannot spin when the worker clock is ahead", async () => {
  const localNow = new Date("2026-11-15T13:00:00Z").getTime();
  jest.spyOn(Date, "now").mockReturnValue(localNow);
  const { db } = fixture({ next_job_at: new Date("2026-11-15T12:00:30Z") });
  expect((await readWorkerWorkState(db, ["ai-image"], 0)).nextAt).toEqual(
    new Date(localNow + 30_000),
  );
});

test("an orphan recovery deadline cannot poll before the next maintenance pass", async () => {
  const now = new Date("2026-11-15T12:00:00Z").getTime();
  jest.spyOn(Date, "now").mockReturnValue(now);
  const { db } = fixture({ next_recovery_at: new Date(now - 1000) });
  expect(
    (await readWorkerWorkState(db, ["ai-image"], now + 30_000)).nextAt,
  ).toEqual(new Date(now + 30_000));
});

test("a future orphan wakes after the strict grace boundary without delaying an earlier retry", async () => {
  const now = new Date("2026-11-15T12:00:00Z").getTime();
  jest.spyOn(Date, "now").mockReturnValue(now);
  const { db, query } = fixture({ next_recovery_at: new Date(now + 60_000) });
  expect(
    (await readWorkerWorkState(db, ["ai-image"], now + 30_000)).nextAt,
  ).toEqual(new Date(now + 60_001));
  query.mockResolvedValueOnce([
    {
      busy: false,
      outbox: false,
      database_now: new Date(now),
      next_job_at: new Date(now + 3000),
      next_recovery_at: new Date(now + 60_000),
    },
  ]);
  expect(
    (await readWorkerWorkState(db, ["ai-image"], now + 30_000)).nextAt,
  ).toEqual(new Date(now + 3000));
});
