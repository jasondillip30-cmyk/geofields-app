// Company code helpers (spec multi-company.md section 3.7). Signup validation and the reserved list
// land with signup (phase 3+); phase 1 only needs normalisation for the login lookup.

/** Company #1's login code (the login form and API require a code; no request falls back to this). */
export const LEGACY_DEFAULT_COMPANY_CODE = "geofields";

const CODE_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Trim + lowercase. Returns null when the result cannot be a stored code (same rule as the DB CHECK). */
export function normalizeCompanyCode(raw: string): string | null {
  const code = raw.trim().toLowerCase();
  if (code.length < 3 || code.length > 32 || !CODE_PATTERN.test(code) || /^[0-9]+$/.test(code)) return null;
  return code;
}
