import { isDeepStrictEqual } from "node:util";
import type { JsonObject, JsonValue } from "../../../shared/json";

const serverFields = new Set([
  "version", "createdAt", "updatedAt", "updatedBy", "disabledAt", "disabledBy",
  "status", "reviewComments", "reviewHistory",
  "brochureWorkflowVersion", "pmCanEditBrochure", "brochureEditLock",
]);

function isObject(value: JsonValue | undefined): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function indexItems(items: JsonValue[], field: string) {
  const identity = ["products", "bundleProducts", "brochureVariants"].includes(field)
    ? "code"
    : field === "brochureDetails" ? "key" : "id";
  const counts = new Map<string, number>();
  const entries = new Map<string, JsonValue>();
  for (const item of items) {
    if (!isObject(item)) return;
    const id = item[identity];
    if ((typeof id !== "string" && typeof id !== "number") || id === "") return;
    const key = String(id);
    const occurrence = (counts.get(key) ?? 0) + 1;
    if (occurrence > 1 && identity !== "code") return;
    counts.set(key, occurrence);
    entries.set(JSON.stringify([key, occurrence]), item);
  }
  return entries;
}

// Insert entries from a secondary order next to a surviving neighbor.
function includeItems(order: string[], secondary: string[], available: Set<string>) {
  const included = new Set(order);
  for (let i = 0; i < secondary.length; i++) {
    const key = secondary[i]!;
    if (included.has(key) || !available.has(key)) continue;
    const before = secondary.slice(i + 1).find((item) => included.has(item));
    const after = before === undefined
      ? secondary.slice(0, i).reverse().find((item) => included.has(item))
      : undefined;
    const index = before !== undefined ? order.indexOf(before) :
      after !== undefined ? order.indexOf(after) + 1 : order.length;
    order.splice(index, 0, key);
    included.add(key);
  }
}

function mergeArrays(base: JsonValue[], current: JsonValue[], draft: JsonValue[], field: string) {
  const original = indexItems(base, field);
  const saved = indexItems(current, field);
  const incoming = indexItems(draft, field);
  if (!original || !saved || !incoming) {
    // Plain detail rows have no IDs. Same-length edits can be merged by position.
    return field === "brochureDetails" && base.length === current.length && base.length === draft.length
      ? draft.map((entry, index) => mergeValue(base[index], current[index], entry, "") ?? null)
      : draft;
  }

  const merged = new Map<string, JsonValue>();
  for (const key of new Set([...saved.keys(), ...incoming.keys()])) {
    // A deleted item stays removed unless the draft explicitly adds it back
    // from a revision where it was absent.
    if (original.has(key) && (!saved.has(key) || !incoming.has(key))) continue;
    const value = mergeValue(original.get(key), saved.get(key), incoming.get(key), "");
    if (value !== undefined) merged.set(key, value);
  }
  const available = new Set(merged.keys());
  const draftOrder = [...incoming.keys()];
  const serverOrder = [...saved.keys()];
  const draftExisting = draftOrder.filter((key) => original.has(key));
  const originalExisting = [...original.keys()].filter((key) => incoming.has(key));
  const reordered = !isDeepStrictEqual(draftExisting, originalExisting);
  const order = (reordered ? draftOrder : serverOrder).filter((key) => available.has(key));
  includeItems(order, reordered ? serverOrder : draftOrder, available);
  return order.map((key) => merged.get(key)!);
}

function mergeObjects(base: JsonObject, current: JsonObject, draft: JsonObject): JsonObject {
  const fields = new Set([...Object.keys(base), ...Object.keys(current), ...Object.keys(draft)]);
  const values: Array<[string, JsonValue]> = [];
  for (const key of fields) {
    const value = mergeValue(base[key], current[key], draft[key], key);
    if (value !== undefined) values.push([key, value]);
  }
  return Object.fromEntries(values);
}

function mergeValue(
  base: JsonValue | undefined,
  current: JsonValue | undefined,
  draft: JsonValue | undefined,
  field: string,
): JsonValue | undefined {
  if (isDeepStrictEqual(draft, base)) return current;
  if (isDeepStrictEqual(current, base) || isDeepStrictEqual(current, draft)) return draft;
  if (isObject(current) && isObject(draft) && (isObject(base) || base === undefined))
    return mergeObjects(base ?? {}, current, draft);
  if (Array.isArray(current) && Array.isArray(draft) && (Array.isArray(base) || base === undefined))
    return mergeArrays(base ?? [], current, draft, field);
  // The serialized save order decides which value wins on a shared field.
  return draft;
}

export function mergeCampaignEdits(base: JsonObject, current: JsonObject, draft: JsonObject): JsonObject {
  const content = (document: JsonObject) =>
    Object.fromEntries(Object.entries(document).filter(([key]) => !serverFields.has(key)));
  return mergeObjects(content(base), content(current), content(draft));
}
