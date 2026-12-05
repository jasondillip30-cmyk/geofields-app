// Dated rate history (migration 20261204180000_wave2_rate_history): a project can hold several ProjectBillingRateItem lines for one item code, one per
// effectiveFrom, plus at most one "from the project start" (effectiveFrom NULL) line. Code that shows or edits "the rate card" (not a price on one date)
// still wants ONE line per code: pickCardRows gives it. Pricing never uses this: it uses ratesInForce (summary-billable.ts) on the document's own date.
// Pure: no database.
import { normalizeItemCode } from "./summary-billable";

export type DatedRateRow = { itemCode: string; effectiveFrom?: Date | string | null; effectiveTo?: Date | string | null; isActive?: boolean };

export const isoDay = (d: Date | string) => (typeof d === "string" ? d.slice(0, 10) : d.toISOString().slice(0, 10));

/**
 * One line per item code, original order kept: the line in force on `isoToday` (latest start wins, a line with an explicit date beats a NULL start on the
 * same day); with none in force, the latest line that already started (it ended); with none started, the earliest future line. Inactive lines are NOT
 * filtered here (callers that price pass only active lines).
 */
export function pickCardRows<T extends DatedRateRow>(rows: readonly T[], isoToday: string, projectStart: string): T[] {
  type Cand = { row: T; from: string; to: string | null; explicit: boolean };
  const groups = new Map<string, Cand[]>();
  for (const row of rows) {
    const code = normalizeItemCode(row.itemCode);
    const cand: Cand = { row, from: row.effectiveFrom ? isoDay(row.effectiveFrom) : projectStart, to: row.effectiveTo ? isoDay(row.effectiveTo) : null, explicit: row.effectiveFrom != null };
    groups.set(code, [...(groups.get(code) ?? []), cand]);
  }
  // Inactive lines never count while the code has an active one; a code with only inactive lines still shows its (archived) card line.
  for (const [code, cands] of groups) {
    const active = cands.filter((c) => c.row.isActive !== false);
    if (active.length > 0) groups.set(code, active);
  }
  const later = (a: Cand, b: Cand) => a.from > b.from || (a.from === b.from && a.explicit && !b.explicit);
  const chosen = new Set<T>();
  for (const cands of groups.values()) {
    const inForce = cands.filter((c) => c.from <= isoToday && (c.to === null || isoToday <= c.to));
    const started = cands.filter((c) => c.from <= isoToday);
    let best: Cand | undefined;
    if (inForce.length > 0) best = inForce.reduce((a, b) => (later(b, a) ? b : a));
    else if (started.length > 0) best = started.reduce((a, b) => (later(b, a) ? b : a));
    else best = cands.reduce((a, b) => (later(a, b) ? b : a)); // all in the future: the earliest
    chosen.add(best.row);
  }
  return rows.filter((row) => chosen.has(row));
}
