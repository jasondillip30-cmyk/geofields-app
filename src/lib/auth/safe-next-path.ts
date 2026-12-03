// Post-login redirect target (?next=). Sentinel security-checklist audit, open redirect: the old check only refused a
// leading "//", and `new URL("/..//evil.example", base)` normalises to the path "//evil.example", which the browser
// then treats as another site. Only a same-origin relative path survives here; anything else falls back to the
// caller's default page. Shared by every page that follows ?next=.
const BASE = "https://next-path.invalid";
const CONTROL_OR_BACKSLASH = /[\\\u0000-\u001f\u007f-\u009f]/;
// Encoded slash, backslash, control character or percent sign (a second encoding layer).
const ENCODED_DANGER = /%(2f|5c|25|[01][0-9a-f]|7f)/i;
// Token links (invite / join / reset) are never a ?next= target: the token would sit in the URL, history and logs.
const TOKEN_PATH = /^\/(?:(?:invite|join)\/.|reset-password(?:\/|$))/i;
const TOKEN_PARAM = /[?&]token=/i;

export function safeNextPath(raw: unknown, origin: string = BASE): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) return null;
  if (!raw.startsWith("/") || raw.startsWith("//")) return null;
  if (CONTROL_OR_BACKSLASH.test(raw) || ENCODED_DANGER.test(raw)) return null;

  let parsed: URL;
  let base: URL;
  try {
    base = new URL(origin);
    parsed = new URL(raw, base);
  } catch {
    return null;
  }
  if (parsed.origin !== base.origin || parsed.username || parsed.password) return null;
  // "/..//x", "/./%2e//x" and similar normalise to a path that starts with "//": refuse after normalising.
  if (parsed.pathname.startsWith("//") || CONTROL_OR_BACKSLASH.test(parsed.pathname)) return null;

  const pathname = parsed.pathname.replace(/^\/(login|unauthorized)\.+(?=\/|$)/i, (_, segment: string) => `/${segment.toLowerCase()}`);
  const lower = pathname.toLowerCase();
  if (lower.startsWith("/api/") || lower === "/api") return null;
  if (lower === "/login" || lower.startsWith("/login/") || lower === "/unauthorized" || lower.startsWith("/unauthorized/")) return null;
  if (TOKEN_PATH.test(pathname) || TOKEN_PARAM.test(parsed.search)) return null;

  const target = `${pathname}${parsed.search}`;
  // Belt and braces: what is returned must itself resolve to the same origin.
  try {
    if (new URL(target, base).origin !== base.origin) return null;
  } catch {
    return null;
  }
  return target;
}
