// Company and inviter names for invite mail: links are stripped and the display name is capped at 80
// after cleanup. sanitizeMailDisplayName returns plain text. HTML escaping happens once, at the mailer
// (escapeMailHtml), so a future Resend provider must not be handed pre-escaped fields and the subject
// stays plain text (F-CC3). Link stripping runs after NFKC and after C0, zero-width, and bidi characters are removed (F-CC4). The default mailer stays a stub (sends nothing).
export const MAIL_DISPLAY_NAME_MAX = 80;

export function sanitizeMailDisplayName(raw: string | null | undefined): string {
  let s = String(raw ?? "");
  // F-CC4: normalise first (NFKC, drop C0/DEL, zero-width and bidi), then strip links.
  s = s.replace(/[\u0000-\u001F\u007F]/g, "");
  s = s.normalize("NFKC");
  s = s.replace(/[\u0000-\u001F\u007F\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF\u00AD]/g, "");
  // Dot lookalikes that NFKC does not fold (e.g. ideographic full stop), plus [.] / (dot) obfuscation.
  s = s.replace(/[\u3002\uFF61\u2024\u2027\u00B7]/g, ".");
  s = s.replace(/\[\s*\.\s*\]|\(\s*(?:dot|\.)\s*\)/gi, ".");
  s = s.replace(/https?:\/\/\S+/gi, " ");
  s = s.replace(/\bftp:\/\/\S*/gi, " ");
  s = s.replace(/\bwww\.\S+/gi, " ");
  s = s.replace(/\bmailto:\S*/gi, " ");
  s = s.replace(/\b[\p{L}0-9._%+-]+@[\p{L}0-9.-]+\.[\p{L}]{2,}\b/giu, " ");
  // IPv4 host, optional port and path (192.0.2.10/login).
  s = s.replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{2,5})?(?:\/\S*)?/g, " ");
  // Bare domains including IDN labels (two or more). "Acme Inc." and "St. Louis" do not match.
  s = s.replace(/\b(?:[\p{L}0-9](?:[\p{L}0-9-]*[\p{L}0-9])?\.)+[\p{L}]{2,}\b/giu, " ");
  // Scheme / port / path remnants left after a stripped URL or address.
  s = s.replace(/\b(?:mailto|ftp|https?|file|javascript):\/*/gi, " ");
  s = s.replace(/(?:^|\s):\d{2,5}(?:\/\S*)?/g, " ");
  s = s.replace(/(?:^|\s)\/\S+/g, " ");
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
