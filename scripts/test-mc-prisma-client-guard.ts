// Sentinel F5: `new PrismaClient(` is only allowed in scripts/prisma-client-allowlist.json files.
// Checks the arch:guard rule and the ESLint rule both catch a violation. No database.
import assert from "node:assert/strict";
import { ESLint } from "eslint";
import { checkRepoPrismaClients, findPrismaClientViolations, loadPrismaClientAllowlist } from "./lib/prisma-client-guard";

async function main() {
  const allowlist = loadPrismaClientAllowlist();
  assert.ok(allowlist["src/lib/prisma.ts"] && allowlist["prisma/seed.ts"]);
  assert.deepEqual(checkRepoPrismaClients(), [], "repo has no stray PrismaClient");

  const bad = [
    { file: "src/app/api/x/route.ts", text: 'import { PrismaClient } from "@prisma/client";\nconst db = new PrismaClient();\n' },
    { file: "src/lib/y.ts", text: "const db = new Prisma.PrismaClient ({ log: [] });\n" },
    { file: "scripts/new-script.ts", text: "const db = new PrismaClient<Prisma.PrismaClientOptions>();\n" }
  ];
  const found = findPrismaClientViolations(bad, allowlist);
  assert.equal(found.length, 3, found.join("\n"));
  assert.match(found[0], /^src\/app\/api\/x\/route\.ts:2: new PrismaClient\(/);
  assert.deepEqual(findPrismaClientViolations([{ file: "src/lib/prisma.ts", text: "new PrismaClient()" }], allowlist), []);
  assert.match(findPrismaClientViolations([], { "scripts/z.ts": "" }).join(), /needs a reason/);

  const eslint = new ESLint();
  const [res] = await eslint.lintText('import { PrismaClient } from "@prisma/client";\nexport const db = new PrismaClient();\n', { filePath: "src/lib/stray-client.ts" });
  assert.ok(res.messages.some((m) => m.ruleId === "no-restricted-syntax"), "ESLint flags a stray PrismaClient");
  const [ok] = await eslint.lintText('import { PrismaClient } from "@prisma/client";\nexport const db = new PrismaClient();\n', { filePath: "src/lib/prisma.ts" });
  assert.ok(!ok.messages.some((m) => m.ruleId === "no-restricted-syntax"), "allowlisted file passes");
  console.log("prisma client guard passed: arch:guard and ESLint both reject new PrismaClient( outside the allowlist");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
