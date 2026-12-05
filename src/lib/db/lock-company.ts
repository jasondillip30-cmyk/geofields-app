// Lock one Company row for the rest of the transaction (mark-paid / plan writes).
// Lives under src/lib/db/ so the FOR UPDATE may use $queryRaw: Company is addressed by
// primary key, not by a tenant companyId column, and platform mark-paid can name a
// company other than the caller's session company.
import type { PrismaClient } from "@prisma/client";

export async function lockCompanyRow(tx: Pick<PrismaClient, "$queryRaw">, companyId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "Company" WHERE id = ${companyId} FOR UPDATE`;
}
