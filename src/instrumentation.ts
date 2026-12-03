export async function register() {
  if (process.env.NEXT_RUNTIME === "edge") return;
  const { assertPreviewNotOnProdDatabase } = await import("./lib/prod-db-guard");
  assertPreviewNotOnProdDatabase();
}
