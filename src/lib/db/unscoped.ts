// The plain (unscoped) Prisma client: no company filter at all (spec multi-company.md section 2.2).
// Only for code that must work before or across companies: login (company lookup by code), seeds,
// provisioning and migration scripts, tests. ESLint `no-restricted-imports` allows importing this module
// only from the files in scripts/unscoped-prisma-allowlist.json; everything else uses `prisma` from
// src/lib/prisma.ts, which is the company-scoped client.
import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as {
  unscopedPrisma: PrismaClient | undefined;
};

export const unscopedPrisma =
  globalForPrisma.unscopedPrisma ??
  new PrismaClient({
    log: ["warn", "error"]
  });

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.unscopedPrisma = unscopedPrisma;
}
