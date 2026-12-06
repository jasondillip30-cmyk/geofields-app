// Account email behind an interface (spec 3.1). Provider is Resend (Jason, Dec 2, 2026 10:58 PM, free plan), sent over plain fetch
// in mail-transport.ts (no SDK dependency). The default mailer is resolved from the environment on every send:
// production needs RESEND_API_KEY, EMAIL_FROM and APP_BASE_URL and fails closed without them; dev and tests get a stub that sends
// nothing and logs metadata only. Messages carry codes and links, which are secrets: nothing here logs them.
import { createUnconfiguredMailer, describeAccountMailer, resolveAccountMailer } from "./mail-transport";

export type AccountMail =
  | { kind: "verify_email"; to: string; code: string; linkPath: string; expiresAt: Date }
  | { kind: "password_reset"; to: string; linkPath: string; expiresAt: Date }
  | { kind: "signup_existing"; to: string }
  | { kind: "invite"; to: string; companyName: string; inviterName: string; linkPath: string; expiresAt: Date }
  | { kind: "security_notice"; to: string; event: "google_linked" | "2fa_enabled" | "2fa_disabled" | "recovery_code_used" | "recovery_codes_regenerated" | "password_changed" };

export interface AccountMailer {
  send(mail: AccountMail): Promise<void>;
}

/** A mailer that always fails closed with MailConfigError ("not configured"). */
export const unconfiguredResendMailer: AccountMailer = createUnconfiguredMailer(["RESEND_API_KEY", "EMAIL_FROM", "APP_BASE_URL"]);

let override: AccountMailer | null = null;

export function getAccountMailer(): AccountMailer {
  return override ?? resolveAccountMailer(process.env);
}

/** Tests only: capture mail. Pass null to go back to the environment's mailer (the stub in tests). */
export function setAccountMailerForTests(mailer: AccountMailer | null) {
  override = mailer;
}

/** True only when mail is really delivered: Resend fully configured in production, or a test's capture mailer. */
export function accountMailIsConfigured(): boolean {
  if (override) return override !== unconfiguredResendMailer;
  return describeAccountMailer(process.env).kind === "resend";
}

/**
 * For unauthenticated paths where a mail failure must not change the answer (it would reveal whether an address has an account):
 * never throws. Logs the template and the error class only, never the address, code, link or provider detail. Returns whether it was sent.
 */
export async function sendAccountMailQuietly(mail: AccountMail): Promise<boolean> {
  try {
    await getAccountMailer().send(mail);
    return true;
  } catch (error) {
    console.error(`[mail] ${mail.kind} not sent (${error instanceof Error ? error.name : typeof error})`);
    return false;
  }
}
