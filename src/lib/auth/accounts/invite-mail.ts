// Company and inviter names for invite mail: links are stripped and the display name is capped at 80
// after cleanup. sanitizeMailDisplayName returns plain text. HTML escaping happens once, at the mailer
// (escapeMailHtml), so a future Resend provider must not be handed pre-escaped fields and the subject
// stays plain text (F-CC3). The default mailer stays a stub (sends nothing).
export const MAIL_DISPLAY_NAME_MAX = 80;

export function sanitizeMailDisplayName(raw: string | null | undefined): string {
  let s = String(raw ?? "");
  s = s.replace(/https?:\/\/\S+/gi, " ");
  s = s.replace(/\bwww\.\S+/gi, " ");
  s = s.replace(/\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/gi, " ");
  // Bare domains such as x.com (two or more labels, alphabetic TLD). "Acme Inc." and "St. Louis" do not match.
  s = s.replace(/\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}\b/gi, " ");
  s = s.replace(/\s+/g, " ").trim();
  if (s.length > MAIL_DISPLAY_NAME_MAX) s = s.slice(0, MAIL_DISPLAY_NAME_MAX).trimEnd();
  return s;
}

/** HTML-escape a already-cleaned display name. Call only when rendering HTML, never before inviteMailSubject. */
export function escapeMailHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function inviteMailSubject(input: { companyName: string }): string {
  return `You're invited to join ${sanitizeMailDisplayName(input.companyName)}`;
}

export function inviteMailBody(input: { companyName: string; inviterName: string; linkPath: string; expiresAt: Date }): string {
  const company = sanitizeMailDisplayName(input.companyName);
  const inviter = sanitizeMailDisplayName(input.inviterName);
  return `${inviter} invited you to join ${company}. Open ${input.linkPath} before ${input.expiresAt.toISOString()} to accept.`;
}
