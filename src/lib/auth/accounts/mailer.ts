// Account email behind an interface (spec 3.1). The provider is not chosen yet (needs Jason's approval), so the
// default is a stub that sends nothing and logs nothing: messages carry codes and links, which are secrets.
export type AccountMail =
  | { kind: "verify_email"; to: string; code: string; linkPath: string; expiresAt: Date }
  | { kind: "password_reset"; to: string; linkPath: string; expiresAt: Date }
  | { kind: "signup_existing"; to: string }
  | { kind: "security_notice"; to: string; event: "google_linked" | "2fa_enabled" | "2fa_disabled" | "recovery_code_used" | "recovery_codes_regenerated" | "password_changed" };

export interface AccountMailer {
  send(mail: AccountMail): Promise<void>;
}

const stubMailer: AccountMailer = {
  async send() {
    // Intentionally empty: no email provider is approved yet, and nothing is logged.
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
