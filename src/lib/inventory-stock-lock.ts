import { Prisma } from "@prisma/client";
import { requireCompanyId } from "@/lib/db/company-context";
import type { ScopedTransactionClient } from "@/lib/db/scoped-prisma";

export async function lockInventoryStock(tx: ScopedTransactionClient, itemIds: string[]) {
  if (itemIds.length === 0) return;
  // Lock in a consistent order for multi-item postings; FK checks can still reference these rows.
  const companyId = requireCompanyId("inventory stock lock");
  await tx.$queryRaw`SELECT id FROM "InventoryItem"
    WHERE id IN (${Prisma.join(itemIds)}) AND "companyId" = ${companyId}
    ORDER BY id FOR NO KEY UPDATE`;
}
