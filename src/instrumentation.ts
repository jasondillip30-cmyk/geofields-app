export async function register() {
  if (process.env.NEXT_RUNTIME === "edge") return;
  const { assertPreviewNotOnProdDatabase } = await import("./lib/prod-db-guard");
  assertPreviewNotOnProdDatabase();
  // Batch B #2 (held for Jason): refuse to boot in production without a session secret of at least 32 bytes.
  const { assertAuthSecretConfigured } = await import("./lib/auth/secret");
  assertAuthSecretConfigured();
}
