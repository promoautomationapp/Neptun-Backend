import {
  nextCatalogWake,
  planCatalogWake,
} from "../../src/worker/catalog-timer";
import {
  automaticCatalogRefreshDue,
  catalogAutomaticWindowOpen,
} from "../../src/modules/catalog/catalog-schedule";

test.each([
  ["2026-01-30T02:00:00Z", "2026-01-31T12:00:00Z", "2026-02-02T02:00:00Z"],
  ["2026-12-30T02:00:00Z", "2026-12-31T12:00:00Z", "2027-01-02T02:00:00Z"],
  ["2026-03-26T02:00:00Z", "2026-03-27T12:00:00Z", "2026-03-29T01:00:00Z"],
  ["2026-10-22T01:00:00Z", "2026-10-23T12:00:00Z", "2026-10-25T02:00:00Z"],
])(
  "wakes three local days after %s, across calendar and DST changes",
  (last, now, expected) => {
    const wake = nextCatalogWake(last, null, new Date(now));
    expect(wake.toISOString()).toBe(new Date(expected).toISOString());
    expect(automaticCatalogRefreshDue(last, null, wake)).toBe(true);
    expect(catalogAutomaticWindowOpen(wake)).toBe(true);
  },
);

test("a successful manual update postpones the timer from the last automatic attempt", () => {
  expect(
    nextCatalogWake(
      "2026-11-10T02:00:00Z",
      "2026-11-14T18:00:00Z",
      new Date("2026-11-15T12:00:00Z"),
    ).toISOString(),
  ).toBe("2026-11-17T02:00:00.000Z");
});

test("the last automatic attempt counts even if an earlier manual success exists", () => {
  expect(
    nextCatalogWake(
      "2026-11-14T02:00:00Z",
      "2026-11-10T18:00:00Z",
      new Date("2026-11-15T12:00:00Z"),
    ).toISOString(),
  ).toBe("2026-11-17T02:00:00.000Z");
});

test.each([
  [null, "2026-03-29T00:59:59Z", "2026-03-29T01:00:00Z"],
  [null, "2026-10-25T01:59:59Z", "2026-10-25T02:00:00Z"],
  ["2026-11-01T02:00:00Z", "2026-11-15T00:30:00Z", "2026-11-15T02:00:00Z"],
])(
  "missing or overdue history waits for today's 03:00 before the window",
  (last, now, expected) => {
    expect(nextCatalogWake(last, null, new Date(now)).toISOString()).toBe(
      new Date(expected).toISOString(),
    );
  },
);

test.each(["2026-11-15T02:00:00Z", "2026-11-15T17:45:23.456Z"])(
  "missing or overdue history catches up immediately during the window at %s",
  (instant) => {
    const now = new Date(instant);
    expect(nextCatalogWake(null, null, now)).toEqual(now);
    expect(nextCatalogWake("2026-11-01T02:00:00Z", null, now)).toEqual(now);
  },
);

test("local midnight, rather than UTC midnight, determines the interval", () => {
  expect(
    nextCatalogWake(
      "2026-10-24T22:30:00Z",
      null,
      new Date("2026-10-27T12:00:00Z"),
    ).toISOString(),
  ).toBe("2026-10-28T02:00:00.000Z");
});

test("an unfinished catalog blocks a due automatic crawl only until its known stale deadline", () => {
  const now = new Date("2026-11-15T12:00:00Z");
  const history = {
    automaticAt: new Date("2026-11-01T02:00:00Z"),
    manualAt: null,
    running: true,
    staleAt: new Date("2026-11-15T13:00:00Z"),
  };
  expect(planCatalogWake(history, now)).toEqual({
    enqueue: false,
    nextAt: new Date("2026-11-15T13:00:00.001Z"),
  });
  expect(
    planCatalogWake(history, new Date("2026-11-15T13:00:00Z")).enqueue,
  ).toBe(false);
  expect(
    planCatalogWake(history, new Date("2026-11-15T13:00:00.001Z")),
  ).toEqual({ enqueue: true, nextAt: null });
});

test("an orphaned pending run can be cleaned up before the next automatic date without an early fetch", () => {
  const now = new Date("2026-11-15T12:00:00Z");
  expect(
    planCatalogWake(
      {
        automaticAt: new Date("2026-11-15T02:00:00Z"),
        manualAt: null,
        running: true,
        staleAt: new Date("2026-11-15T13:00:00Z"),
      },
      now,
    ),
  ).toEqual({ enqueue: false, nextAt: new Date("2026-11-15T13:00:00.001Z") });
  expect(
    planCatalogWake(
      {
        automaticAt: new Date("2026-11-15T02:00:00Z"),
        manualAt: null,
        running: false,
        staleAt: null,
      },
      now,
    ),
  ).toEqual({ enqueue: false, nextAt: new Date("2026-11-18T02:00:00Z") });
});

test("the normal automatic deadline is checked first if an existing run is still fresh then", () => {
  expect(
    planCatalogWake(
      {
        automaticAt: new Date("2026-11-12T02:00:00Z"),
        manualAt: null,
        running: true,
        staleAt: new Date("2026-11-15T03:30:00Z"),
      },
      new Date("2026-11-15T01:30:00Z"),
    ),
  ).toEqual({ enqueue: false, nextAt: new Date("2026-11-15T02:00:00Z") });
});
