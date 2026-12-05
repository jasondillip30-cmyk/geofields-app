// Wave 2 billing M2 (dec4 spec §2): project rates and contract terms import. Shared types.
/** The editable review-sheet row (all text; the plan validates). kind = contract (Project contract header) or rate (one ProjectBillingRateItem line). */
export type RateRow = {
  row: string; source: string; kind: string; project: string; client: string;
  itemCode: string; label: string; unit: string; rate: string; currency: string; effectiveFrom: string; effectiveTo: string; stage: string; depthFrom: string; depthTo: string;
  contractType: string; ratePerM: string; dayRate: string; lumpSum: string; estMetres: string; estDays: string;
  action: string; status: string; notes: string;
};
export type RateSheet = { company: string; rows: RateRow[] };

export type ContractValues = { type: "PER_METER" | "DAY_RATE" | "LUMP_SUM"; ratePerM: string; dayRate: string; lumpSum: string; estMetres: string; estDays: string };
export type FxQuote = { rate: string; rateDate: string; source: string };
/** Units of `currency` per 1 USD on the date (BoT daily mean, last published fallback). null = no rate booked. */
export type FxLookup = (currency: string, isoDate: string) => FxQuote | null;

export type ExistingRate = {
  projectId: string; itemCode: string; unit: string; unitRate: string; effectiveFrom: string | null; effectiveTo: string | null;
  originalAmount: string | null; originalCurrency: string | null; fxRate: string | null;
  /** Absent = active. An inactive line never prices and is never "the current line" for the import (see plan.ts). */
  isActive?: boolean;
};
export type Existing = {
  projects: Array<{ id: string; name: string; clientId: string; clientName: string; startDate: string; contract: ContractValues }>;
  rates: ExistingRate[];
  /** False = the rate-history contract step has not been applied (the old (projectId, itemCode) unique is still there): a code can hold ONE line. Absent = true. */
  datedLines?: boolean;
  /** Absent: no FxRate source on this build, so every non-USD rate is withheld for review (never written). */
  fx?: FxLookup;
};
