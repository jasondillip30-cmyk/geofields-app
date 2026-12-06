// Profit page. Sentinel S2 (Redesign A review): a SERVER page guard on finance:view runs before any client code, so a role without it is
// redirected by the server (the client AccessGate and the finance:view API guard on /api/profit/summary stay as further layers).
import { requirePagePermission } from "@/lib/auth/page-session";
import { withCompanyRequest } from "@/lib/db/company-context";

import { SpendingProfitPageClient } from "./profit-page-client";

export const dynamic = "force-dynamic";

async function SpendingProfitPage() {
  await requirePagePermission("finance:view");
  return <SpendingProfitPageClient />;
}

export default withCompanyRequest(SpendingProfitPage);
