import { accountMailIsConfigured } from "@/lib/auth/accounts/mailer";

import { VerifyEmailForm } from "./verify-form";

export default function VerifyEmailPage() {
  return <VerifyEmailForm mailConfigured={accountMailIsConfigured()} />;
}
