import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { isIP } from "node:net";
import type { PoolClient } from "pg";
import { z } from "zod";
import type { JsonObject, JsonValue } from "../../shared/json";
import type { Actor } from "../auth/domain/actor";

export const campaignExportInput = z
  .object({
    id: z.uuid(),
    format: z.enum(["pdf", "png", "jpeg", "print"]),
    page: z.number().int().min(1).max(9999).optional(),
    revision: z.number().int().positive().optional(),
    pendingChanges: z.boolean(),
    compression: z.enum(["compact", "lossless"]).optional(),
    outcome: z.enum(["started", "failed"]),
    occurredAt: z.iso.datetime(),
  })
  .strict();
export type CampaignExportInput = z.infer<typeof campaignExportInput>;

function object(value: JsonValue | undefined): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : {};
}

function objects(value: JsonValue | undefined) {
  return Array.isArray(value) ? value.map(object) : [];
}

function changedFields(before: JsonObject, after: JsonObject) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (key) => !isDeepStrictEqual(before[key], after[key]),
  );
}

const metadataFields = new Set([
  "version",
  "createdAt",
  "updatedAt",
  "updatedBy",
  "status",
  "reviewHistory",
  "reviewComments",
  "disabledAt",
  "disabledBy",
  "brochureRecovery",
]);

function recoveryItems(campaign: JsonObject) {
  return new Map(
    objects(campaign.brochureRecovery).flatMap((item) => {
      if (
        typeof item.id !== "string" ||
        !["product", "page", "stores", "back"].includes(String(item.kind))
      )
        return [];
      return [[item.id, item] as const];
    }),
  );
}

function productChange(field: string) {
  if (
    /^(brochureDetails?|brochureSourceDetailEdits|detail|specs|warranty|bundleMemberDetails)/.test(
      field,
    )
  )
    return "details";
  if (
    /^(image|brochureImage|localImage|productArtworks|screenArtwork|cutout|skipAiCutout|brandLogo|brandImageUrl)/.test(
      field,
    )
  )
    return "images";
  if (/^(brochure(Page|Order|CardSize)|positioned)/.test(field))
    return "layout";
  if (/^(regular|sale|brochureInstallment|confirmedAboveRegular)/.test(field))
    return "pricing";
  if (/^saving/.test(field)) return "savings";
  return "product";
}

function productChanges(before: JsonObject, after: JsonObject) {
  const changes = new Set<string>();
  for (const field of changedFields(before, after)) {
    if (field === "bundleProducts") {
      const previous = objects(before[field]);
      const next = objects(after[field]);
      if (
        isDeepStrictEqual(
          previous.map((item) => item.code),
          next.map((item) => item.code),
        )
      ) {
        for (const [index, product] of next.entries())
          for (const change of productChanges(previous[index]!, product))
            changes.add(change);
      } else changes.add("product");
      continue;
    }
    if (field !== "brochureContentPlacement") {
      changes.add(productChange(field));
      continue;
    }
    for (const region of changedFields(
      object(before[field]),
      object(after[field]),
    ))
      changes.add(region === "saving" ? "savings" : "layout");
  }
  return [...changes];
}

export function campaignEditContext(
  before: JsonObject,
  after: JsonObject,
  revision: number,
): JsonObject | null {
  const sections = new Set<string>();
  const priorRecovery = recoveryItems(before);
  const deletions: JsonObject[] = [];
  const restorations: JsonObject[] = [];
  for (const [id, item] of recoveryItems(after)) {
    const prior = priorRecovery.get(id);
    const context = {
      id,
      kind: String(item.kind),
      title: String(item.title ?? "").slice(0, 150),
      ...(typeof item.pageNumber === "number" ? { page: item.pageNumber } : {}),
    };
    if (!prior) deletions.push(context);
    if (item.restoredAt && !prior?.restoredAt) restorations.push(context);
  }
  if (deletions.length) sections.add("removed");
  if (restorations.length) sections.add("restored");
  const products = [];
  const previousProducts = objects(before.products);
  const nextProducts = objects(after.products);
  // Include the occurrence number because old brochures can contain duplicate SKU rows.
  const indexProducts = (items: JsonObject[]) => {
    const counts = new Map<string, number>();
    return new Map(
      items.map((item) => {
        const code = String(item.code ?? "");
        const count = (counts.get(code) ?? 0) + 1;
        counts.set(code, count);
        return [`${code}:${count}`, item] as const;
      }),
    );
  };
  const previous = indexProducts(previousProducts);
  const next = indexProducts(nextProducts);
  for (const key of new Set([...previous.keys(), ...next.keys()])) {
    const old = previous.get(key);
    const current = next.get(key);
    const changes =
      old && current
        ? productChanges(old, current)
        : [current ? "added" : "removed"];
    if (!changes.length) continue;
    const product = current ?? old!;
    for (const change of changes) sections.add(change);
    products.push({
      code: String(product.code ?? "").slice(0, 100),
      name: String(product.name ?? "").slice(0, 150),
      ...(typeof product.brochurePage === "number"
        ? { page: product.brochurePage }
        : {}),
      changes,
    });
  }
  if (!isDeepStrictEqual([...previous.keys()], [...next.keys()]))
    sections.add("layout");
  const oldArt = object(before.pageArtworks);
  const newArt = object(after.pageArtworks);
  const artworkPages = changedFields(oldArt, newArt);
  const bannerSavings = [];
  for (const key of artworkPages) {
    sections.add("artwork");
    const oldItems = new Map(
      objects(oldArt[key]).map((item) => [item.id, item]),
    );
    for (const item of objects(newArt[key])) {
      const oldItem = oldItems.get(item.id);
      if (
        item.productBanner &&
        !isDeepStrictEqual(
          oldItem?.bannerSavingsOffset,
          item.bannerSavingsOffset,
        )
      ) {
        sections.add("banner-savings");
        const offer = object(object(item.productBanner).offer);
        bannerSavings.push({
          page: key,
          name: String(offer.name ?? item.name ?? "").slice(0, 150),
        });
      }
    }
  }
  for (const field of changedFields(before, after)) {
    if (
      metadataFields.has(field) ||
      field === "products" ||
      field === "pageArtworks"
    )
      continue;
    sections.add(field === "pages" ? "layout" : "design");
  }
  if (!sections.size) return null;
  return {
    revision,
    sections: [...sections],
    products,
    artworkPages,
    bannerSavings,
    deletions,
    restorations,
  };
}

export function campaignEditAction(context: JsonObject) {
  const deletions = objects(context.deletions);
  const restorations = objects(context.restorations);
  if (deletions.length + restorations.length !== 1) return "campaign.edit";
  const item = (deletions[0] ?? restorations[0])!;
  const verb = deletions.length ? "delete" : "restore";
  return `campaign.${verb}-${item.kind === "product" ? "product" : "page"}`;
}

export async function recordCampaignActivity(
  client: PoolClient,
  actor: Actor,
  campaignId: string,
  action: string,
  route: string,
  context: JsonObject,
  status = 200,
  ip?: string,
  eventKey?: string,
) {
  await client.query(
    `INSERT INTO activity_audit(organization_id,actor_id,actor_role,action,target_type,target_id,method,route,source_ip,status_code,duration_ms,request_id,event_key,context)
     VALUES($1,$2,$3,$4,'campaign',$5,'POST',$6,$7,$8,0,$9,$10,$11)
     ON CONFLICT (organization_id,event_key) WHERE event_key IS NOT NULL DO NOTHING`,
    [
      actor.organizationId,
      actor.userId,
      actor.accountRole ?? "staff",
      action,
      campaignId,
      route,
      ip && isIP(ip) ? ip : null,
      status,
      randomUUID(),
      eventKey ?? null,
      context,
    ],
  );
}
