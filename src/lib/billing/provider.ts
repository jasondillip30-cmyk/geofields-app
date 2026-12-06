// BillingProvider seam (spec multi-company.md 3.6). No payment processor is wired. A future provider or webhook
// calls the same hooks; today the manual platform mark-paid / mark-unpaid action is the only caller.
export type BillingActor = { accountId?: string; name?: string; now?: Date; planCode?: string | null };

export interface BillingProvider {
  onPaymentReceived(companyId: string, actor?: BillingActor): Promise<void>; // paid, clear lock, status ACTIVE (never unsuspends)
  onPaymentFailedOrLapsed(companyId: string, actor?: BillingActor): Promise<void>; // unpaid / lapsed (read-only; not LOCKED_UNPAID)
}

let current: BillingProvider | null = null;

export function getBillingProvider(): BillingProvider {
  if (!current) throw new Error("BillingProvider is not configured.");
  return current;
}

export function setBillingProvider(provider: BillingProvider | null) {
  current = provider;
}
