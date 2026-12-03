import { Prisma } from "@prisma/client";
import { transitionalCompanyId } from "@/lib/db/company-context";

export async function lockInventoryStock(tx: Prisma.TransactionClient, itemIds: string[]) {
  if (itemIds.length === 0) return;
  // Lock in a consistent order for multi-item postings; FK checks can still reference these rows.
  const companyId = transitionalCompanyId("inventory stock lock");
  await tx.$queryRaw`SELECT id FROM "InventoryItem"
    WHERE id IN (${Prisma.join(itemIds)}) AND "companyId" = ${companyId}
    ORDER BY id FOR NO KEY UPDATE`;
}
