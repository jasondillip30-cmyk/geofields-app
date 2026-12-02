/**
 * Credentials for smoke/QA scripts come from the environment only.
 * Never commit passwords, and never point these scripts at a real business database.
 */
export function requireQaEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(
      `Missing required environment variable ${name}. ` +
        "Set it to the password of a synthetic account in an isolated QA database (see .env.example)."
    );
  }
  return value;
}
