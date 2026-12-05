// Choose a plan. A real 404 when ENABLE_COMPANY_PLANS is off (F-PL7).
import { notFound } from "next/navigation";

import { isCompanyPlansEnabled } from "@/lib/feature-flags";

import { ChoosePlanForm } from "./choose-plan-form";

export default function ChoosePlanPage() {
  if (!isCompanyPlansEnabled()) notFound();
  return <ChoosePlanForm />;
}
