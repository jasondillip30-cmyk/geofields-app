// Q11 F-7: a usage request made while stock was short (WAITING_FOR_STOCK) becomes READY_TO_ISSUE
// once the item has enough stock, even when the delivery was not linked to that shortage.
import type { Prisma } from "@prisma/client";

import { derivePostReceiptUsageStatus } from "@/lib/inventory-shortage-workflow";
import type { ScopedTransactionClient } from "@/lib/db/scoped-prisma";

type Db = ScopedTransactionClient;

export async function promoteWaitingUsageRequests(db: Db, itemIds: string[]) {
  const ids = Array.from(new Set(itemIds.filter(Boolean)));
  if (ids.length === 0) return [] as string[];
  const waiting = await db.inventoryUsageRequest.findMany({
    where: { itemId: { in: ids }, status: "WAITING_FOR_STOCK" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, quantity: true, status: true, item: { select: { quantityInStock: true } } }
  });
  const promoted: string[] = [];
  for (const row of waiting) {
    const next = derivePostReceiptUsageStatus({
      currentStatus: row.status,
      quantityRequested: row.quantity,
      quantityInStock: row.item.quantityInStock
    });
    if (next !== "READY_TO_ISSUE") continue;
    const updated = await db.inventoryUsageRequest.updateMany({
      where: { id: row.id, status: "WAITING_FOR_STOCK" },
      data: { status: "READY_TO_ISSUE" }
    });
    if (updated.count > 0) promoted.push(row.id);
  }
  return promoted;
}
