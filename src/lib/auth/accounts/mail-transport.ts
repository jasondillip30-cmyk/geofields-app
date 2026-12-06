// Account mail delivery (spec 3.1; Jason, Dec 6, 2026 1:59 AM): Resend over plain fetch, no SDK dependency.
// - Production (NODE_ENV=production or VERCEL_ENV=production) needs RESEND_API_KEY, EMAIL_FROM and a base URL (APP_BASE_URL, else
//   VERCEL_PROJECT_PRODUCTION_URL). Missing any: every send fails closed with MailConfigError. Never the stub in production.
// - Dev and tests use the stub: it sends nothing and records / logs metadata only (template, recipient).
// - Outside production, a test context (NODE_ENV=test, or any *_TEST flag set to 1 such as GEOFIELDS_MC_TEST) never selects Resend and the real
//   transport refuses it unless a fetch is injected.
// - Never logged: the key, codes, links, tokens, subjects, bodies, provider responses.
import type { AccountMail, AccountMailer } from "./mailer";
import { renderAccountMail } from "./mail-render";

export const RESEND_EMAILS_URL = "https://api.resend.com/emails";
export const RESEND_TIMEOUT_MS = 10_000;

export type MailMessage = { from: string; to: string; subject: string; text: string; html: string; template: AccountMail["kind"] };
export interface MailTransport { deliver(message: MailMessage): Promise<void> }
export type MailerKind = "resend" | "stub" | "unconfigured";
export type ResolvedAccountMailer = AccountMailer & { readonly kind: MailerKind };

/** Missing production mail settings. The message names no value. */
export class MailConfigError extends Error {
  constructor(missing: string[]) {
    super(`Account email is not configured (missing ${missing.join(", ")}).`);
    this.name = "MailConfigError";
  }
}

/** Provider or network failure. Always the same message; never the provider body, status text or the original error. */
export class MailDeliveryError extends Error {
  constructor() {
    super("Email could not be sent.");
    this.name = "MailDeliveryError";
  }
}

function set(value: string | undefined): string | null {
  const v = value?.trim();
  return v ? v : null;
}

export function isProductionEnv(env: NodeJS.ProcessEnv): boolean {
  return env.NODE_ENV === "production" || env.VERCEL_ENV === "production";
}

/** A test context. Never true in production (NODE_ENV or VERCEL_ENV = production): a stray *_TEST=1 there must not switch mail off (S-b). */
export function isTestEnv(env: NodeJS.ProcessEnv): boolean {
  if (isProductionEnv(env)) return false;
  if (env.NODE_ENV === "test") return true;
  return Object.keys(env).some((key) => /_TEST$/.test(key) && env[key] === "1");
}

/** APP_BASE_URL, else (production only) https://VERCEL_PROJECT_PRODUCTION_URL. Must be an http(s) origin; https in production. */
export function mailBaseUrl(env: NodeJS.ProcessEnv): string | null {
  const explicit = set(env.APP_BASE_URL);
  const raw = explicit ?? (isProductionEnv(env) && set(env.VERCEL_PROJECT_PRODUCTION_URL) ? `https://${set(env.VERCEL_PROJECT_PRODUCTION_URL)}` : null);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && !isProductionEnv(env))) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function missingSettings(env: NodeJS.ProcessEnv): string[] {
  const missing: string[] = [];
  if (!set(env.RESEND_API_KEY)) missing.push("RESEND_API_KEY");
  if (!set(env.EMAIL_FROM)) missing.push("EMAIL_FROM");
  if (!mailBaseUrl(env)) missing.push("APP_BASE_URL");
  return missing;
}

export function describeAccountMailer(env: NodeJS.ProcessEnv): { kind: MailerKind; missing: string[] } {
  if (!isProductionEnv(env)) return { kind: "stub", missing: [] };
  // Production ignores test flags (S-b): Resend when configured, otherwise fail closed. Never the stub.
  const missing = missingSettings(env);
  return missing.length ? { kind: "unconfigured", missing } : { kind: "resend", missing: [] };
}

export function createResendTransport(options: { apiKey: string; fetchImpl?: typeof fetch; timeoutMs?: number; env?: NodeJS.ProcessEnv }): MailTransport {
  if (!options.fetchImpl && isTestEnv(options.env ?? process.env)) {
    throw new Error("The real Resend transport is disabled in a test context; inject a fake transport.");
  }
  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? RESEND_TIMEOUT_MS;
  const apiKey = options.apiKey;
  return {
    async deliver(message) {
      let response: Response;
      // A plain (ref'd) timer, cleared below: AbortSignal.timeout() is unref'd and would not hold a short-lived process open.
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new DOMException("Mail request timed out.", "TimeoutError")), timeoutMs);
      try {
        response = await doFetch(RESEND_EMAILS_URL, {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({ from: message.from, to: [message.to], subject: message.subject, text: message.text, html: message.html }),
          signal: controller.signal
        });
      } catch (error) {
        const reason = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError") ? "timeout" : "network";
        console.error(`[mail] resend delivery failed: template=${message.template} reason=${reason}`);
        throw new MailDeliveryError();
      } finally {
        clearTimeout(timer);
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        console.error(`[mail] resend delivery failed: template=${message.template} status=${response.status}`);
        throw new MailDeliveryError();
      }
      await response.body?.cancel().catch(() => undefined);
    }
  };
}

export function createProviderMailer(options: { from: string; baseUrl: string; transport: MailTransport }): ResolvedAccountMailer {
  return {
    kind: "resend",
    async send(mail) {
      const rendered = renderAccountMail(mail, options.baseUrl);
      await options.transport.deliver({ from: options.from, to: mail.to, ...rendered });
    }
  };
}

export function createUnconfiguredMailer(missing: string[]): ResolvedAccountMailer {
  return {
    kind: "unconfigured",
    async send(mail) {
      console.error(`[mail] not sent: account email is not configured (template=${mail.kind})`);
      throw new MailConfigError(missing);
    }
  };
}

/** Dev / test only. Sends nothing; keeps and logs metadata only. */
export function createStubMailer(options: { env?: NodeJS.ProcessEnv } = {}): ResolvedAccountMailer & { recorded(): Array<{ to: string; template: AccountMail["kind"] }> } {
  if (isProductionEnv(options.env ?? process.env)) throw new MailConfigError(["RESEND_API_KEY", "EMAIL_FROM", "APP_BASE_URL"]);
  const seen: Array<{ to: string; template: AccountMail["kind"] }> = [];
  return {
    kind: "stub",
    async send(mail) {
      seen.push({ to: mail.to, template: mail.kind });
      console.info(`[mail] stub (not sent): template=${mail.kind} to=${mail.to}`);
    },
    recorded: () => seen.map((entry) => ({ ...entry }))
  };
}

export function resolveAccountMailer(env: NodeJS.ProcessEnv): ResolvedAccountMailer {
  const { kind, missing } = describeAccountMailer(env);
  if (kind === "stub") return createStubMailer({ env });
  if (kind === "unconfigured") return createUnconfiguredMailer(missing);
  return createProviderMailer({
    from: set(env.EMAIL_FROM)!,
    baseUrl: mailBaseUrl(env)!,
    transport: createResendTransport({ apiKey: set(env.RESEND_API_KEY)!, env })
  });
}
