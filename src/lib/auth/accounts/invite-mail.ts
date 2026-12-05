// S2 (Sentinel create-company review): company and inviter names that go into invite mail (subject and body,
// and the fields passed to the mailer) are stripped of links, length-capped, then HTML-escaped. Applied before
// send so a future Resend provider receives already-clean text. The default mailer stays a stub (sends nothing).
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
  return escapeHtml(s);
}

function escapeHtml(value: string): string {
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
