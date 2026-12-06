// Renders account mail to subject / text / html with absolute links. Names are sanitised (sanitizeMailDisplayName, plain text) and
// HTML-escaped exactly once here; subjects stay plain text. Nothing in this module logs.
import { escapeMailHtml, inviteMailBody, inviteMailSubject, sanitizeMailDisplayName } from "./invite-mail";
import type { AccountMail } from "./mailer";

export type RenderedMail = { template: AccountMail["kind"]; subject: string; text: string; html: string };

const BRAND = "Gevro";

const SECURITY_EVENTS: Record<Extract<AccountMail, { kind: "security_notice" }>["event"], string> = {
  google_linked: "Google sign-in was linked to your account.",
  "2fa_enabled": "Two-step verification was turned on for your account.",
  "2fa_disabled": "Two-step verification was turned off for your account.",
  recovery_code_used: "A recovery code was used to sign in to your account.",
  recovery_codes_regenerated: "New recovery codes were generated for your account.",
  password_changed: "Your password was changed."
};

/** Joins the configured base URL and an app-relative path ("/invite/..."). Throws on anything that is not a relative path. */
export function absoluteMailLink(baseUrl: string, linkPath: string): string {
  if (!linkPath.startsWith("/") || linkPath.startsWith("//")) throw new Error("Mail link must be an app-relative path.");
  return `${baseUrl.replace(/\/+$/, "")}${linkPath}`;
}

function formatExpiry(date: Date): string {
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(date) + " UTC";
}

function html(paragraphs: string[], link?: { href: string; label: string }): string {
  const body = paragraphs.map((p) => `<p>${p}</p>`).join("");
  const button = link ? `<p><a href="${escapeMailHtml(link.href)}">${escapeMailHtml(link.label)}</a></p><p>${escapeMailHtml(link.href)}</p>` : "";
  return `<!doctype html><html><body style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#1f2937">${body}${button}<p style="color:#6b7280;font-size:12px">${BRAND}</p></body></html>`;
}

const IGNORE = "If you did not expect this email, you can ignore it.";
const NOT_YOU = "If this was not you, reset your password and contact your company admin.";

export function renderAccountMail(mail: AccountMail, baseUrl: string): RenderedMail {
  switch (mail.kind) {
    case "verify_email": {
      const link = absoluteMailLink(baseUrl, mail.linkPath);
      const expires = formatExpiry(mail.expiresAt);
      return {
        template: mail.kind,
        subject: `Your ${BRAND} verification code`,
        text: `Your ${BRAND} verification code is ${mail.code}.\n\nOr open this link to verify your email: ${link}\n\nThe code and link expire ${expires}. ${IGNORE}`,
        html: html([`Your ${BRAND} verification code is <strong>${escapeMailHtml(mail.code)}</strong>.`, `The code and link expire ${escapeMailHtml(expires)}. ${IGNORE}`], { href: link, label: "Verify email" })
      };
    }
    case "password_reset": {
      const link = absoluteMailLink(baseUrl, mail.linkPath);
      const expires = formatExpiry(mail.expiresAt);
      return {
        template: mail.kind,
        subject: `Reset your ${BRAND} password`,
        text: `Open this link to choose a new password: ${link}\n\nThe link expires ${expires}. If you did not ask for a reset, ignore this email; your password stays the same.`,
        html: html([`Use the link below to choose a new password. It expires ${escapeMailHtml(expires)}.`, "If you did not ask for a reset, ignore this email; your password stays the same."], { href: link, label: "Reset password" })
      };
    }
    case "signup_existing": {
      const link = absoluteMailLink(baseUrl, "/login");
      return {
        template: mail.kind,
        subject: `You already have a ${BRAND} account`,
        text: `Someone tried to sign up with this email, but it already has an account. Sign in at ${link}, or reset your password from there. ${IGNORE}`,
        html: html([`Someone tried to sign up with this email, but it already has an account. Sign in, or reset your password from the sign-in page.`, IGNORE], { href: link, label: "Sign in" })
      };
    }
    case "invite": {
      const link = absoluteMailLink(baseUrl, mail.linkPath);
      const company = sanitizeMailDisplayName(mail.companyName);
      const inviter = sanitizeMailDisplayName(mail.inviterName);
      const expires = formatExpiry(mail.expiresAt);
      return {
        template: mail.kind,
        subject: inviteMailSubject({ companyName: mail.companyName }),
        text: `${inviteMailBody({ companyName: mail.companyName, inviterName: mail.inviterName, linkPath: link, expiresAt: mail.expiresAt })}\n\n${IGNORE}`,
        html: html([`${escapeMailHtml(inviter)} invited you to join ${escapeMailHtml(company)} on ${BRAND}.`, `The invite expires ${escapeMailHtml(expires)}. ${IGNORE}`], { href: link, label: "Accept invite" })
      };
    }
    case "security_notice": {
      const line = SECURITY_EVENTS[mail.event];
      return {
        template: mail.kind,
        subject: `${BRAND} security notice`,
        text: `${line}\n\n${NOT_YOU}`,
        html: html([escapeMailHtml(line), NOT_YOU])
      };
    }
  }
}
