/** Platform operators (internal invoice list and mark-paid). Account ids only, never logged. */
export function isPlatformAdmin(accountId: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.PLATFORM_ADMIN_ACCOUNT_IDS ?? "";
  const allowed = raw.split(",").map((part) => part.trim()).filter(Boolean);
  return allowed.includes(accountId);
}
