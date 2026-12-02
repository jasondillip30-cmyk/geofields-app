import { assertCliNotOnProdDatabase, assertPreviewNotOnProdDatabase, scrubHosts } from "../src/lib/prod-db-guard";

const mode = process.argv.includes("--cli") ? "cli" : "preview";

try {
  if (mode === "cli") {
    assertCliNotOnProdDatabase();
  } else {
    assertPreviewNotOnProdDatabase();
  }
} catch (error) {
  // Never print a full host or URL: mask every host named in the environment.
  console.error(scrubHosts(error instanceof Error ? error.message : String(error)));
  process.exit(1);
}
