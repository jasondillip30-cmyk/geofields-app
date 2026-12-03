export class AuthConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthConfigurationError";
  }
}

const DEVELOPMENT_FALLBACK_SECRET = "geofields-local-dev-secret";

/**
 * Sentinel security-checklist audit, Batch B #2 (HELD until Jason confirms the production secret is at least 32
 * random bytes): in production a session secret under 32 bytes (UTF-8) is refused, so the app fails closed instead
 * of signing sessions with a guessable key. The message never contains the value or its length.
 */
export const MIN_AUTH_SECRET_BYTES = 32;

export function resolveAuthSecretValue() {
  const configuredSecret = (process.env.AUTH_SECRET || process.env.SESSION_SECRET || "").trim();
  if (configuredSecret) {
    if (process.env.NODE_ENV === "production" && new TextEncoder().encode(configuredSecret).length < MIN_AUTH_SECRET_BYTES) {
      throw new AuthConfigurationError(
        `AUTH_SECRET (or SESSION_SECRET) is too short. Production needs at least ${MIN_AUTH_SECRET_BYTES} random bytes.`
      );
    }
    return configuredSecret;
  }

  if (process.env.NODE_ENV !== "production") {
    return DEVELOPMENT_FALLBACK_SECRET;
  }

  throw new AuthConfigurationError(
    "Missing AUTH_SECRET (or SESSION_SECRET). Configure a strong session secret in production."
  );
}

export function resolveAuthSecretBytes() {
  return new TextEncoder().encode(resolveAuthSecretValue());
}

/** Production start-up check (src/instrumentation.ts): a missing or short secret stops the server from booting. */
export function assertAuthSecretConfigured() {
  if (process.env.NODE_ENV !== "production") return;
  resolveAuthSecretValue();
}
