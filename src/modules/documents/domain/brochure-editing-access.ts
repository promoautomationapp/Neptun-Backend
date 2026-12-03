import { ConflictException, ForbiddenException } from "@nestjs/common";
import { z } from "zod";
import type { JsonObject } from "../../../shared/json";
import type { Actor } from "../../auth/domain/actor";
import type { Campaign } from "./document";

export const brochureEditingAccessInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("lock") }).strict(),
  z.object({ action: z.literal("unlock") }).strict(),
  z.object({ action: z.literal("pm-access"), enabled: z.boolean() }).strict(),
]);
export type BrochureEditingAccessInput = z.infer<
  typeof brochureEditingAccessInput
>;
export type BrochureEditingState = { version: number } & Pick<
  Campaign,
  "brochureWorkflowVersion" | "pmCanEditBrochure" | "brochureEditLock"
>;

export function anonymizeBrochureLock(
  lock: NonNullable<Campaign["brochureEditLock"]>,
  label: string,
) {
  return {
    ...lock,
    ownerId: "00000000-0000-4000-8000-000000000000",
    ownerName: label,
  };
}

const isAdministrator = (actor: Actor) =>
  actor.accountRole === "admin" || actor.accountRole === "superadmin";

const isProjectManager = (actor: Actor) =>
  !isAdministrator(actor) &&
  (actor.accountRole === "pm" || actor.reviewRole === "pm");

export function requireBrochureEditing(
  actor: Actor,
  campaign: Campaign | undefined,
) {
  if (campaign && campaign.brochureWorkflowVersion !== 1) return;
  if (isProjectManager(actor) && campaign?.pmCanEditBrochure !== true)
    throw new ForbiddenException({
      code: "BROCHURE_PREVIEW_ONLY",
      error: "This brochure is available in preview mode for project managers.",
    });
  if (
    campaign?.brochureEditLock &&
    campaign.brochureEditLock.ownerId !== actor.userId
  )
    throwBrochureLocked(campaign);
}

function throwBrochureLocked(campaign: Campaign): never {
  throw new ConflictException({
    code: "BROCHURE_EDIT_LOCKED",
    error: "Another team member has locked this brochure for editing.",
    currentVersion: campaign.version,
  });
}

/** Full-draft saves and duplicated documents cannot transfer server-owned permissions. */
export function preserveBrochureEditingAccess(
  document: JsonObject,
  prior: Campaign | undefined,
  importing: boolean,
) {
  delete document.pmCanEditBrochure;
  delete document.brochureEditLock;
  if (prior) {
    delete document.brochureWorkflowVersion;
    if (prior.brochureWorkflowVersion !== 1) return;
    document.brochureWorkflowVersion = 1;
    if (prior.pmCanEditBrochure !== undefined)
      document.pmCanEditBrochure = prior.pmCanEditBrochure;
    if (prior.brochureEditLock)
      document.brochureEditLock = prior.brochureEditLock;
  } else if (!importing) document.brochureWorkflowVersion = 1;
}

export function applyBrochureEditingAccess(
  campaign: Campaign,
  actor: Actor,
  input: BrochureEditingAccessInput,
  now: string,
) {
  if (campaign.brochureWorkflowVersion !== 1)
    throw new ConflictException({
      code: "BROCHURE_WORKFLOW_UNAVAILABLE",
      error:
        "Editing access controls are available for newly created brochures.",
    });
  const lock = campaign.brochureEditLock;
  const next = { ...campaign };
  if (input.action === "pm-access") {
    if (!isAdministrator(actor))
      throw new ForbiddenException(
        "Only administrators can change project manager editing access.",
      );
    if ((campaign.pmCanEditBrochure === true) === input.enabled)
      return campaign;
    next.pmCanEditBrochure = input.enabled;
  } else if (input.action === "lock") {
    if (isProjectManager(actor))
      throw new ForbiddenException(
        "Only staff and administrators can lock a brochure.",
      );
    if (lock?.ownerId === actor.userId) return campaign;
    if (lock) throwBrochureLocked(campaign);
    next.brochureEditLock = {
      ownerId: actor.userId,
      ownerName: (
        actor.name?.trim() ||
        actor.username?.trim() ||
        "Staff"
      ).slice(0, 200),
      lockedAt: now,
    };
  } else {
    if (!lock) return campaign;
    if (lock.ownerId !== actor.userId && !isAdministrator(actor))
      throw new ForbiddenException(
        "Only the lock owner or an administrator can unlock the brochure.",
      );
    delete next.brochureEditLock;
  }
  return next;
}
