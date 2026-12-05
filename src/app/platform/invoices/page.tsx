// Platform invoice list. A real 404 when ENABLE_COMPANY_PLANS is off (F-PL7).
import { notFound } from "next/navigation";

import { isCompanyPlansEnabled } from "@/lib/feature-flags";

import { PlatformInvoicesBoard } from "./invoices-board";

export default function PlatformInvoicesPage() {
  if (!isCompanyPlansEnabled()) notFound();
  return <PlatformInvoicesBoard />;
}
