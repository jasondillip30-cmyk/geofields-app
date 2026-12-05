import { invalidCostInputMessage } from "@/lib/cost-input-validation";
import type { Prisma } from "@prisma/client";
import type { ScopedTransactionClient } from "@/lib/db/scoped-prisma";
import { isoDay, pickCardRows } from "@/lib/billing/rate-history";

export const NEW_PROJECT_BILLING_REQUIRED = "Add at least one active billing line before creating the project.";

export interface ProjectBillingRateItemInput {
  itemCode: string;
  label: string;
  unit: string;
  unitRate: number;
  drillingStageLabel?: string | null;
  depthBandStartM?: number | null;
  depthBandEndM?: number | null;
  sortOrder: number;
  isActive: boolean;
}

export function parseProjectBillingRateItemsInput(value: unknown): {
  items: ProjectBillingRateItemInput[];
  error: string | null;
} {
  if (value === undefined || value === null) {
    return { items: [], error: null };
  }
  if (!Array.isArray(value)) {
    return { items: [], error: "Billing lines must be provided as a list." };
  }

  const parsed: ProjectBillingRateItemInput[] = [];
  const seenCodes = new Set<string>();

  for (const entry of value) {
    if (!entry || typeof entry !== "object") {
      return { items: [], error: "Billing rate card lines must be valid objects." };
    }

    const payload = entry as Record<string, unknown>;
    const itemCode = normalizeItemCode(payload.itemCode);
    const label = typeof payload.label === "string" ? payload.label.trim() : "";
    const unit = typeof payload.unit === "string" ? payload.unit.trim() : "";
    const rateInputError = invalidCostInputMessage([{ label: `Billing line ${parsed.length + 1} rate`, value: payload.unitRate }]);
    if (rateInputError) {
      return { items: [], error: rateInputError };
    }
    const unitRate = Number(payload.unitRate ?? 0);
    const drillingStageLabelRaw =
      typeof payload.drillingStageLabel === "string" ? payload.drillingStageLabel.trim() : "";
    const depthBandStartRaw =
      payload.depthBandStartM === null || payload.depthBandStartM === undefined
        ? null
        : Number(payload.depthBandStartM);
    const depthBandEndRaw =
      payload.depthBandEndM === null || payload.depthBandEndM === undefined
        ? null
        : Number(payload.depthBandEndM);
    const sortOrderRaw = Number(payload.sortOrder ?? 0);
    const isActive = payload.isActive !== false;

    if (!itemCode) {
      return { items: [], error: "Each billing line must include an item code." };
    }
    if (!label) {
      return { items: [], error: "Each billing line must include a billable item label." };
    }
    if (!unit) {
      return { items: [], error: "Each billing line must include a unit." };
    }
    if (!Number.isFinite(unitRate) || unitRate <= 0) {
      return { items: [], error: "Each billing line must include a rate greater than zero." };
    }
    if (!Number.isFinite(sortOrderRaw) || sortOrderRaw < 0) {
      return { items: [], error: "Sort order must be zero or greater." };
    }
    const isMeterBased = unit.trim().toLowerCase() === "meter";
    const hasDepthStart = depthBandStartRaw !== null;
    const hasDepthEnd = depthBandEndRaw !== null;
    if (hasDepthStart !== hasDepthEnd) {
      return { items: [], error: "Enter both from depth and to depth, or leave both empty." };
    }
    if (hasDepthStart && hasDepthEnd) {
      const depthStart = depthBandStartRaw as number;
      const depthEnd = depthBandEndRaw as number;
      if (
        !Number.isFinite(depthStart) ||
        !Number.isFinite(depthEnd) ||
        depthStart < 0 ||
        depthEnd < 0
      ) {
        return { items: [], error: "Depth values must be zero or greater." };
      }
      if (depthEnd <= depthStart) {
        return { items: [], error: "To depth must be greater than from depth." };
      }
    }
    if (seenCodes.has(itemCode)) {
      return { items: [], error: `Duplicate billing item code: ${itemCode}.` };
    }

    seenCodes.add(itemCode);
    parsed.push({
      itemCode,
      label,
      unit,
      unitRate,
      drillingStageLabel: isMeterBased ? drillingStageLabelRaw || null : null,
      depthBandStartM: isMeterBased && hasDepthStart ? depthBandStartRaw : null,
      depthBandEndM: isMeterBased && hasDepthEnd ? depthBandEndRaw : null,
      sortOrder: Math.round(sortOrderRaw),
      isActive
    });
  }

  const continuityError = validateStagedMeterContinuity(parsed);
  if (continuityError) {
    return { items: [], error: continuityError };
  }

  return {
    items: parsed.sort((left, right) => left.sortOrder - right.sortOrder),
    error: null
  };
}

/**
 * Save the project setup's rate card. With dated rate history (migration 20261204180000) a code can hold several dated lines, but the setup form only shows
 * and edits ONE line per code (the card row, see pickCardRows). So this works per code and keeps history: the card row is edited in place; a code with no
 * line gets a plain "from the project start" line; a code the form no longer lists keeps all its lines, set INACTIVE (never priced, never in force).
 * Other dated lines of an edited code are never touched (except archive/restore of the whole code: inactive stops all its lines, listing a fully-inactive code as active restores them). A rate or unit change clears the FX provenance of the edited line (it no longer describes the rate).
 */
export async function replaceProjectBillingRateItems(
  tx: ScopedTransactionClient,
  projectId: string,
  items: ProjectBillingRateItemInput[]
) {
  const project = await tx.project.findUnique({ where: { id: projectId }, select: { startDate: true } });
  const existing = await tx.projectBillingRateItem.findMany({ where: { projectId } });
  const today = new Date().toISOString().slice(0, 10);
  const start = project?.startDate ? isoDay(project.startDate) : "0000-01-01";
  const byCode = new Map<string, typeof existing>();
  for (const row of existing) byCode.set(row.itemCode, [...(byCode.get(row.itemCode) ?? []), row]);

  const keep = new Set(items.map((entry) => entry.itemCode));
  // A code the form no longer lists is REMOVED from the setup, but its lines (the dated history included) are kept, INACTIVE: they never price, never count as in force, and
  // the import never treats them as the current line. Nothing is deleted, so a removal can be undone by listing the code again.
  const removedCodes = [...byCode.keys()].filter((code) => !keep.has(code));
  if (removedCodes.length > 0) {
    await tx.projectBillingRateItem.updateMany({ where: { projectId, itemCode: { in: removedCodes }, isActive: true }, data: { isActive: false } });
  }

  const toCreate: Array<Omit<Prisma.ProjectBillingRateItemCreateManyInput, "companyId">> = [];
  for (const entry of items) {
    const fields = {
      label: entry.label,
      unit: entry.unit,
      unitRate: entry.unitRate,
      drillingStageLabel: entry.drillingStageLabel || null,
      depthBandStartM: entry.depthBandStartM ?? null,
      depthBandEndM: entry.depthBandEndM ?? null,
      sortOrder: entry.sortOrder,
      isActive: entry.isActive
    };
    const rows = byCode.get(entry.itemCode);
    // Archiving a code (inactive) stops the whole code; listing a code again as active when ALL its lines are inactive (a removal or an archive) restores all of them.
    if (rows && !entry.isActive) {
      await tx.projectBillingRateItem.updateMany({ where: { projectId, itemCode: entry.itemCode, isActive: true }, data: { isActive: false } });
    } else if (rows && entry.isActive && rows.every((row) => !row.isActive)) {
      await tx.projectBillingRateItem.updateMany({ where: { projectId, itemCode: entry.itemCode }, data: { isActive: true } });
      for (const row of rows) row.isActive = true;
    }
    const card = rows ? pickCardRows(rows, today, start)[0] : undefined;
    if (!card) {
      toCreate.push({ projectId, itemCode: entry.itemCode, ...fields });
      continue;
    }
    const rateChanged = card.unitRate !== entry.unitRate || card.unit !== entry.unit;
    await tx.projectBillingRateItem.update({
      where: { id: card.id },
      data: rateChanged ? { ...fields, originalAmount: null, originalCurrency: null, fxRate: null, fxRateDate: null, fxSource: null } : fields
    });
  }
  if (toCreate.length > 0) {
    await tx.projectBillingRateItem.createMany({ data: toCreate });
  }
}

function normalizeItemCode(value: unknown) {
  if (typeof value !== "string") {
    return "";
  }
  const upper = value.trim().toUpperCase();
  const sanitized = upper.replace(/[^A-Z0-9_]/g, "_").replace(/_+/g, "_");
  return sanitized.replace(/^_+|_+$/g, "");
}

function validateStagedMeterContinuity(items: ProjectBillingRateItemInput[]) {
  const stagedMeterLines = items
    .filter((item) => item.isActive)
    .filter((item) => item.unit.trim().toLowerCase() === "meter")
    .filter(
      (item) =>
        Number.isFinite(item.depthBandStartM) &&
        Number.isFinite(item.depthBandEndM)
    )
    .map((item) => ({
      itemCode: item.itemCode,
      start: Number(item.depthBandStartM),
      end: Number(item.depthBandEndM)
    }))
    .sort((left, right) => left.start - right.start);

  if (stagedMeterLines.length === 0) {
    return null;
  }

  const firstStart = stagedMeterLines[0].start;
  if (!isDepthEqual(firstStart, 0)) {
    return "Staged depth lines must continue from the previous end depth.";
  }

  for (let index = 1; index < stagedMeterLines.length; index += 1) {
    const previous = stagedMeterLines[index - 1];
    const current = stagedMeterLines[index];

    if (current.start < previous.end && !isDepthEqual(current.start, previous.end)) {
      return "Staged depth lines cannot overlap.";
    }

    if (current.start > previous.end && !isDepthEqual(current.start, previous.end)) {
      return "This stage breaks the sequence. Adjust this stage or the next stage depth.";
    }
  }

  return null;
}

function isDepthEqual(left: number, right: number) {
  return Math.abs(left - right) < 0.000001;
}
