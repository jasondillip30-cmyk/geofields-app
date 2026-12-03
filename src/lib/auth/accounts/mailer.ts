// Account email behind an interface (spec 3.1). Provider is Resend (Jason, Dec 2, 2026 10:58 PM, free plan);
// Jason creates the account and key near go-live. Until then the default is a stub that sends nothing and logs
// nothing: messages carry codes and links, which are secrets. No Resend dependency and no API key in this repo.
export type AccountMail =
  | { kind: "verify_email"; to: string; code: string; linkPath: string; expiresAt: Date }
  | { kind: "password_reset"; to: string; linkPath: string; expiresAt: Date }
  | { kind: "signup_existing"; to: string }
  | { kind: "invite"; to: string; companyName: string; inviterName: string; linkPath: string; expiresAt: Date }
  | { kind: "security_notice"; to: string; event: "google_linked" | "2fa_enabled" | "2fa_disabled" | "recovery_code_used" | "recovery_codes_regenerated" | "password_changed" };

export interface AccountMailer {
  send(mail: AccountMail): Promise<void>;
}

const stubMailer: AccountMailer = {
  async send() {
    // Intentionally empty: Resend is not configured yet, and nothing is logged.
  }
};

/** Named placeholder for the chosen provider. Throws until the key is added near go-live. Not the default. */
export const unconfiguredResendMailer: AccountMailer = {
  async send() {
    throw new Error("not configured");
  }
};

let current: AccountMailer = stubMailer;

export function getAccountMailer(): AccountMailer {
  return current;
}

/** Tests only: capture mail. Pass null to restore the stub. */
export function setAccountMailerForTests(mailer: AccountMailer | null) {
  current = mailer ?? stubMailer;
}

/** False while the default stub (or the named unconfigured Resend placeholder) is in use: nothing is delivered. */
export function accountMailIsConfigured(): boolean {
  return current !== stubMailer && current !== unconfiguredResendMailer;
}
