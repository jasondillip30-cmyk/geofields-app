// Wave 1: a client name is one btree key in unique (companyId, name) (Client_companyId_name_key); Postgres refuses a key over
// about 2.7 KB with a 500. 200 characters (at most 800 bytes) is far above any real company name and far below that limit.
export const CLIENT_NAME_MAX_LENGTH = 200;
export const CLIENT_NAME_TOO_LONG_MESSAGE = `Client name must be ${CLIENT_NAME_MAX_LENGTH} characters or fewer.`;

// Scout F2: a name that already exists in the company hits unique (companyId, name) (Client_companyId_name_key); that is a 409 with this
// message, not a 500. The index is per company, so another company may use the same name.
export const CLIENT_NAME_TAKEN_MESSAGE = "A client with this name already exists. Use a different name.";

export function isClientNameConflict(error: unknown): boolean {
  const e = error as { code?: string; meta?: { target?: unknown } } | null;
  if (e?.code !== "P2002") return false;
  const target = e.meta?.target;
  return target === undefined || String(target).includes("name");
}
