// Company details for self-serve company creation (post-launch item 3, Jason Dec 5). Pure: validation and the
// stored shape. The details live in Company.settingsJson under "profile" (no migration: the column exists and is
// read-only on the scoped client, written once at creation by src/lib/auth/accounts/company-create.ts).
import type { CompanyStatus } from "@prisma/client";

import { SINGLE_COMPANY_ID } from "@/lib/db/company-context";
import { isIso3166Alpha2 } from "@/lib/company-setup/iso-3166-1-alpha-2";

/**
 * The status a self-serve company starts in. Jason, Dec 5: "New companies start active with no payment lock for
 * now". Spec multi-company.md 3.6 originally said PENDING_PAYMENT; change this one constant to go back.
 */
export const NEW_COMPANY_INITIAL_STATUS: CompanyStatus = "ACTIVE";

export const COMPANY_CURRENCIES = ["USD", "TZS"] as const;
export type CompanyCurrency = (typeof COMPANY_CURRENCIES)[number];

/** Countries offered in the form. The API accepts any officially assigned ISO 3166-1 alpha-2 code (F-CC5). */
export const COMPANY_COUNTRY_OPTIONS: ReadonlyArray<{ code: string; name: string }> = [
  { code: "TZ", name: "Tanzania" }, { code: "KE", name: "Kenya" }, { code: "UG", name: "Uganda" }, { code: "RW", name: "Rwanda" },
  { code: "BI", name: "Burundi" }, { code: "CD", name: "DR Congo" }, { code: "ZM", name: "Zambia" }, { code: "MW", name: "Malawi" },
  { code: "MZ", name: "Mozambique" }, { code: "ZA", name: "South Africa" }, { code: "ET", name: "Ethiopia" }, { code: "US", name: "United States" },
  { code: "GB", name: "United Kingdom" }
];

export const DEFAULT_COMPANY_TIMEZONE = "Africa/Dar_es_Salaam";

export type CompanyProfile = {
  country: string;
  defaultCurrency: CompanyCurrency;
  timezone: string;
  registrationNumber: string | null;
  tin: string | null;
};

export type CompanyDetailsInput = CompanyProfile & { name: string };

const NAME_MAX = 120;
const OPTIONAL_MAX = 64;

/** C0 (including TAB/CR/LF), DEL, C1, and bidirectional format controls. Rejected in company names (F-CC2). */
const CONTROL_AND_BIDI = /[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;

export function companyNameHasControlOrBidi(value: string) {
  return CONTROL_AND_BIDI.test(value);
}

function text(value: unknown, max: number) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/\s+/g, " ");
  return trimmed.length > 0 && trimmed.length <= max ? trimmed : null;
}

export function isValidTimezone(value: string) {
  if (!/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(value) && value !== "UTC") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Normalised company name for the per-account uniqueness rule (case and spacing do not make a new name). */
export function companyNameKey(name: string) {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

/** Reserved exact names (F-CC6): company #1's login code, the product name, and operator words. Compared after NFKC, trim, and spacing/case fold. */
const RESERVED_COMPANY_NAME_KEYS = new Set([SINGLE_COMPANY_ID.replace(/^cmp_/, ""), "gevro", "admin", "support"]);

export function reservedNameKey(name: string) {
  return name.normalize("NFKC").replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "").trim().replace(/\s+/g, " ").toLowerCase();
}

/** Null if the name is allowed. currentName lets a company keep its own reserved name (case/spacing insensitive). */
export function reservedCompanyNameError(name: string, currentName?: string | null) {
  const key = reservedNameKey(name);
  if (!RESERVED_COMPANY_NAME_KEYS.has(key)) return null;
  if (currentName != null && reservedNameKey(currentName) === key) return null;
  return "That name is reserved. Choose a different company name.";
}

/** Validates the create-company form. Returns field errors (all required details first, then the optional ones). */
export function parseCompanyDetails(body: unknown, options?: { currentName?: string | null }): { ok: true; value: CompanyDetailsInput } | { ok: false; errors: Record<string, string> } {
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const errors: Record<string, string> = {};
  const nameRaw = typeof record.name === "string" ? record.name : "";
  if (companyNameHasControlOrBidi(nameRaw)) {
    errors.name = "Enter the company name without control or hidden formatting characters.";
  }
  const name = errors.name ? null : text(record.name, NAME_MAX);
  if (!errors.name && (!name || name.length < 2)) errors.name = "Enter the company name (2 to 120 characters).";
  if (!errors.name && name) {
    const reserved = reservedCompanyNameError(name, options?.currentName);
    if (reserved) errors.name = reserved;
  }
  const countryRaw = typeof record.country === "string" ? record.country.trim().toUpperCase() : "";
  if (!isIso3166Alpha2(countryRaw)) errors.country = "Choose the country.";
  const currency = typeof record.defaultCurrency === "string" ? record.defaultCurrency.trim().toUpperCase() : "";
  if (!(COMPANY_CURRENCIES as readonly string[]).includes(currency)) errors.defaultCurrency = "Choose USD or TZS.";
  const timezone = typeof record.timezone === "string" ? record.timezone.trim() : "";
  if (!timezone || !isValidTimezone(timezone)) errors.timezone = "Choose a valid time zone.";
  const optional = (key: "registrationNumber" | "tin") => {
    const raw = record[key];
    if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "")) return null;
    const value = text(raw, OPTIONAL_MAX);
    if (!value) errors[key] = "Use at most 64 characters.";
    return value;
  };
  const registrationNumber = optional("registrationNumber");
  const tin = optional("tin");
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { name: name!, country: countryRaw, defaultCurrency: currency as CompanyCurrency, timezone, registrationNumber, tin } };
}

/** Company.settingsJson -> profile, or null when the required details are missing (e.g. company #1). */
export function readCompanyProfile(settingsJson: string | null | undefined): CompanyProfile | null {
  try {
    const parsed = JSON.parse(settingsJson || "{}") as { profile?: Partial<CompanyProfile> };
    const p = parsed?.profile;
    if (!p || typeof p.country !== "string" || typeof p.timezone !== "string" || !(COMPANY_CURRENCIES as readonly string[]).includes(String(p.defaultCurrency))) return null;
    return { country: p.country, defaultCurrency: p.defaultCurrency as CompanyCurrency, timezone: p.timezone, registrationNumber: p.registrationNumber ?? null, tin: p.tin ?? null };
  } catch {
    return null;
  }
}

export function companySettingsJsonWithProfile(profile: CompanyProfile, existingJson?: string | null) {
  let existing: Record<string, unknown> = {};
  if (existingJson) {
    try {
      const parsed = JSON.parse(existingJson) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) existing = parsed as Record<string, unknown>;
    } catch { /* start from a bare profile if the stored JSON is not an object */ }
  }
  return JSON.stringify({ ...existing, profile });
}

/**
 * Company code (spec 3.7: display/support slug, not a credential): from the name plus a short random suffix so two
 * accounts can both call their company "Acme Drilling". Matches the DB CHECK (3-32, lowercase, single hyphens).
 */
export function companyCodeFromName(name: string, suffix: string) {
  const slug = name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 26).replace(/-+$/g, "");
  const base = slug.length >= 2 ? slug : "co";
  return `${base}-${suffix.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 5) || "x0"}`;
}
