// The app's Prisma client: company-scoped and fail-closed (spec multi-company.md section 2.2, layer 1).
// Every query runs for the company of the current request (entered by the API guard / page session,
// see src/lib/db/company-context.ts) or of an explicit runAsCompany(); without one it throws.
// The unscoped client lives in src/lib/db/unscoped.ts behind an ESLint allowlist.
import { unscopedPrisma } from "@/lib/db/unscoped";
import { createScopedPrisma } from "@/lib/db/scoped-prisma";

export const prisma = createScopedPrisma(unscopedPrisma);
