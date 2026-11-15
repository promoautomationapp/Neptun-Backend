import {
  CATALOG_AUTOMATIC_INTERVAL_DAYS,
  CATALOG_TIME_ZONE,
} from "../modules/catalog/catalog-schedule";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const localClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: CATALOG_TIME_ZONE,
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  hourCycle: "h23",
});

function localParts(value: Date | string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const parts = localClock.formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((item) => item.type === type)?.value);
  return {
    day: Date.UTC(part("year"), part("month") - 1, part("day")) / DAY_MS,
    hour: part("hour"),
  };
}

/** 03:00 is unambiguous on both Belgrade daylight-saving transition days. */
function threeInBelgrade(day: number): Date {
  const target = day * DAY_MS + 3 * HOUR_MS;
  let instant = target;
  for (let attempt = 0; attempt < 3; attempt++) {
    const local = localParts(new Date(instant))!;
    const adjustment = target - (local.day * DAY_MS + local.hour * HOUR_MS);
    instant += adjustment;
    if (adjustment === 0) break;
  }
  return new Date(instant);
}

/** Arm a local timer for the real three-day deadline, without daily SQL ticks. */
export function nextCatalogWake(
  lastAutomaticAttempt: Date | string | null,
  lastManualSuccess: Date | string | null,
  now = new Date(),
): Date {
  const today = localParts(now);
  if (!today) throw new RangeError("The catalog clock must be a valid date.");
  const history = [lastAutomaticAttempt, lastManualSuccess]
    .map((value) => (value ? localParts(value)?.day : undefined))
    .filter((day): day is number => day !== undefined);
  const dueDay = history.length
    ? Math.max(...history) + CATALOG_AUTOMATIC_INTERVAL_DAYS
    : today.day;
  if (dueDay <= today.day && today.hour >= 3) return new Date(now);
  return threeInBelgrade(Math.max(dueDay, today.day));
}

/** Pending refreshes retain the existing two-hour stale-run cleanup deadline. */
export function planCatalogWake(
  history: {
    automaticAt: Date | string | null;
    manualAt: Date | string | null;
    running: boolean;
    staleAt: Date | null;
  },
  now = new Date(),
): { enqueue: boolean; nextAt: Date | null } {
  const automaticAt = nextCatalogWake(
    history.automaticAt,
    history.manualAt,
    now,
  );
  if (!history.running)
    return automaticAt.getTime() <= now.getTime()
      ? { enqueue: true, nextAt: null }
      : { enqueue: false, nextAt: automaticAt };
  if (history.staleAt && history.staleAt.getTime() < now.getTime())
    return { enqueue: true, nextAt: null };
  // CatalogRepository's strict stale cleanup runs only after this boundary.
  const staleAt =
    (history.staleAt?.getTime() ?? now.getTime() + 2 * HOUR_MS) + 1;
  return {
    enqueue: false,
    nextAt: new Date(
      Math.min(
        staleAt,
        automaticAt.getTime() > now.getTime()
          ? automaticAt.getTime()
          : Infinity,
      ),
    ),
  };
}
