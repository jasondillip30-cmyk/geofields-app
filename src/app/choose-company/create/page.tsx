// Self-serve "Create a company". A real 404 when ENABLE_COMPANY_SIGNUP is off (F-CC1).
import { notFound } from "next/navigation";

import { isCompanySignupEnabled } from "@/lib/feature-flags";

import { CreateCompanyForm } from "./create-company-form";

export default function CreateCompanyPage() {
  if (!isCompanySignupEnabled()) notFound();
  return <CreateCompanyForm />;
}
