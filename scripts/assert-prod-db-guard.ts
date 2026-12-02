import { assertCliNotOnProdDatabase, assertPreviewNotOnProdDatabase } from "../src/lib/prod-db-guard";

const mode = process.argv.includes("--cli") ? "cli" : "preview";

try {
  if (mode === "cli") {
    assertCliNotOnProdDatabase();
  } else {
    assertPreviewNotOnProdDatabase();
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
