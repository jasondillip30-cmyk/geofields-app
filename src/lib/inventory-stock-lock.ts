import { Prisma } from "@prisma/client";
import { rawScoped } from "@/lib/db/raw-scoped";
import type { ScopedTransactionClient } from "@/lib/db/scoped-prisma";

export async function lockInventoryStock(tx: ScopedTransactionClient, itemIds: string[]) {
  if (itemIds.length === 0) return;
  // Lock in a consistent order for multi-item postings; FK checks can still reference these rows.
  await rawScoped(tx, "inventory stock lock", (company) => Prisma.sql`SELECT id FROM "InventoryItem"
    WHERE id IN (${Prisma.join(itemIds)}) AND ${company()}
    ORDER BY id FOR NO KEY UPDATE`);
}
