// Sentinel F5: `new PrismaClient(` is only allowed in scripts/prisma-client-allowlist.json files.
// Phase 2: the unscoped client (src/lib/db/unscoped.ts) only from scripts/unscoped-prisma-allowlist.json files.
// Checks the arch:guard rules and the ESLint rules both catch a violation. No database.
import assert from "node:assert/strict";
import { ESLint } from "eslint";
import {
  checkRepoPrismaClients,
  checkRepoUnscopedImports,
  findPrismaClientViolations,
  findUnscopedImportViolations,
  loadPrismaClientAllowlist,
  loadUnscopedAllowlist
} from "./lib/prisma-client-guard";

async function main() {
  const allowlist = loadPrismaClientAllowlist();
  assert.ok(allowlist["src/lib/db/unscoped.ts"] && allowlist["prisma/seed.ts"]);
  assert.ok(!allowlist["src/lib/prisma.ts"], "src/lib/prisma.ts wraps the unscoped client; it no longer creates one");
  assert.deepEqual(checkRepoPrismaClients(), [], "repo has no stray PrismaClient");

  const bad = [
    { file: "src/app/api/x/route.ts", text: 'import { PrismaClient } from "@prisma/client";\nconst db = new PrismaClient();\n' },
    { file: "src/lib/y.ts", text: "const db = new Prisma.PrismaClient ({ log: [] });\n" },
    { file: "scripts/new-script.ts", text: "const db = new PrismaClient<Prisma.PrismaClientOptions>();\n" }
  ];
  const found = findPrismaClientViolations(bad, allowlist);
  assert.equal(found.length, 3, found.join("\n"));
  assert.match(found[0], /^src\/app\/api\/x\/route\.ts:2: new PrismaClient\(/);
  assert.deepEqual(findPrismaClientViolations([{ file: "src/lib/db/unscoped.ts", text: "new PrismaClient()" }], allowlist), []);
  assert.match(findPrismaClientViolations([], { "scripts/z.ts": "" }).join(), /needs a reason/);

  const eslint = new ESLint();
  const [res] = await eslint.lintText('import { PrismaClient } from "@prisma/client";\nexport const db = new PrismaClient();\n', { filePath: "src/lib/stray-client.ts" });
  assert.ok(res.messages.some((m) => m.ruleId === "no-restricted-syntax"), "ESLint flags a stray PrismaClient");
  const [ok] = await eslint.lintText('import { PrismaClient } from "@prisma/client";\nexport const db = new PrismaClient();\n', { filePath: "src/lib/db/unscoped.ts" });
  assert.ok(!ok.messages.some((m) => m.ruleId === "no-restricted-syntax"), "allowlisted file passes");

  // Unscoped client imports.
  const unscoped = loadUnscopedAllowlist();
  assert.deepEqual(checkRepoUnscopedImports(), [], "repo imports the unscoped client only from allowlisted files");
  assert.ok(unscoped["src/lib/auth/accounts/accounts.ts"] && unscoped["src/lib/prisma.ts"]);
  assert.ok(!Object.keys(unscoped).some((f) => f.startsWith("src/app/")), "no route imports the unscoped client (login reads accounts through src/lib/auth/accounts/)");
  const badImports = findUnscopedImportViolations([
    { file: "src/app/api/x/route.ts", text: 'import { unscopedPrisma } from "@/lib/db/unscoped";\n' },
    { file: "src/lib/y.ts", text: 'const { unscopedPrisma } = await import("../db/unscoped");\n' },
    { file: "scripts/z.cjs", text: 'const { unscopedPrisma } = require("../src/lib/db/unscoped.ts");\n' },
    { file: "src/lib/multi.ts", text: 'import {\n  unscopedPrisma\n} from "../db/unscoped";\n' },
    { file: "src/lib/ok.ts", text: '// see "@/lib/db/unscoped" for the plain client\nimport { prisma } from "@/lib/prisma";\n' }
  ], unscoped);
  assert.equal(badImports.length, 4, badImports.join("\n"));
  // Sentinel P2 F8: the relative import from inside src/lib/db/ and re-exports were not matched before.
  const holes = findUnscopedImportViolations([
    { file: "src/lib/db/new-helper.ts", text: 'import { unscopedPrisma } from "./unscoped";\n' },
    { file: "src/lib/db/new-helper2.ts", text: 'import { unscopedPrisma } from "./unscoped.ts";\n' },
    { file: "src/lib/db/reexport.ts", text: 'export { unscopedPrisma } from "./unscoped";\n' },
    { file: "src/lib/db/reexport2.ts", text: 'export * from "../db/unscoped";\n' },
    { file: "src/lib/db/dyn.ts", text: 'const m = await import("./unscoped");\n' },
    { file: "src/lib/db/fine.ts", text: 'import { createScopedPrisma } from "./scoped-prisma";\n// import x from "./unscoped"\n' }
  ], unscoped);
  assert.equal(holes.length, 5, holes.join("\n"));
  const [lintDot] = await eslint.lintText('import { unscopedPrisma } from "./unscoped";\nexport const db = unscopedPrisma;\n', { filePath: "src/lib/db/new-helper.ts" });
  assert.ok(lintDot.messages.some((m) => m.ruleId === "no-restricted-imports"), "ESLint flags ./unscoped inside src/lib/db");
  const [lintSelf] = await eslint.lintText('import { PrismaClient } from "@prisma/client";\nexport const unscopedPrisma = new PrismaClient();\n', { filePath: "src/lib/db/unscoped.ts" });
  assert.ok(!lintSelf.messages.some((m) => m.ruleId === "no-restricted-imports"), "unscoped.ts itself is fine");
  const [lintBad] = await eslint.lintText('import { unscopedPrisma } from "@/lib/db/unscoped";\nexport const db = unscopedPrisma;\n', { filePath: "src/app/api/stray/route.ts" });
  assert.ok(lintBad.messages.some((m) => m.ruleId === "no-restricted-imports"), "ESLint flags an unscoped import");
  const [lintRel] = await eslint.lintText('import { unscopedPrisma } from "../db/unscoped";\nexport const db = unscopedPrisma;\n', { filePath: "src/lib/auth/stray.ts" });
  assert.ok(lintRel.messages.some((m) => m.ruleId === "no-restricted-imports"), "ESLint flags a relative unscoped import");
  const [lintOk] = await eslint.lintText('import { unscopedPrisma } from "@/lib/db/unscoped";\nexport const db = unscopedPrisma;\n', { filePath: "src/lib/auth/accounts/accounts.ts" });
  assert.ok(!lintOk.messages.some((m) => m.ruleId === "no-restricted-imports"), "allowlisted accounts module passes");
  const [lintLogin] = await eslint.lintText('import { unscopedPrisma } from "@/lib/db/unscoped";\nexport const db = unscopedPrisma;\n', { filePath: "src/app/api/auth/login/route.ts" });
  assert.ok(lintLogin.messages.some((m) => m.ruleId === "no-restricted-imports"), "the login route is no longer allowlisted");
  console.log("prisma client guard passed: arch:guard and ESLint both reject new PrismaClient( and unscoped-client imports outside their allowlists");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
