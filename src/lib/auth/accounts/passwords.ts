// Account passwords (spec multi-company.md 3.1): at least 10 characters, at most 72 bytes (bcrypt's limit, so
// nothing is silently cut), not one of the most common passwords; bcrypt cost 10. Existing hashes stay valid; the
// rule applies on the next set/change/reset. Google-only accounts have no password.
import { compare, hash } from "bcryptjs";

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_BYTES = 72;
/** Fixed bcrypt hash of a random string: compared on every miss so timing does not reveal whether an account exists. */
export const DUMMY_PASSWORD_HASH = "$2b$10$97QZOjoAZx3DTZqVAcoV7uqNymJG4waA1orgqJt3fh/G5yF3jj7AK";

// Most common passwords of 10+ characters (public breach top lists), lowercased; plus obvious app/company words.
const COMMON = new Set([
  "1234567890", "0123456789", "12345678910", "1234567891", "123456789a", "1q2w3e4r5t", "1qaz2wsx3edc", "qwertyuiop",
  "qwerty1234", "qwerty12345", "password1", "password12", "password123", "password1234", "passw0rd123", "iloveyou12",
  "abcdefghij", "abc1234567", "a123456789", "aaaaaaaaaa", "0000000000", "1111111111", "2222222222", "9876543210",
  "zaq12wsxcde", "asdfghjkl1", "football12", "princess12", "sunshine12", "welcome123", "welcome1234", "letmein123",
  "monkey1234", "dragon1234", "baseball12", "superman12", "trustno123", "changeme123", "administrator", "admin12345",
  "admin123456", "geofields1", "geofields12", "geofields123", "geofields2026", "drilling123", "tanzania123",
  "q1w2e3r4t5", "1q2w3e4r5t6y", "qazwsxedcrfv", "passwordpassword", "qwertyuiop123", "11111111111", "123123123123"
]);

export type PasswordProblem = "too_short" | "too_long" | "too_common";

export function passwordProblem(password: string): PasswordProblem | null {
  if (password.length < PASSWORD_MIN_LENGTH) return "too_short";
  if (Buffer.byteLength(password, "utf8") > PASSWORD_MAX_BYTES) return "too_long";
  const lower = password.toLowerCase();
  if (COMMON.has(lower) || /^(.)\1+$/.test(password) || /^(0123456789|1234567890|9876543210)+$/.test(password)) return "too_common";
  return null;
}

export function passwordProblemMessage(problem: PasswordProblem) {
  if (problem === "too_short") return `Use at least ${PASSWORD_MIN_LENGTH} characters.`;
  if (problem === "too_long") return "That password is too long.";
  return "That password is too common. Choose another.";
}

export async function hashAccountPassword(password: string) {
  const problem = passwordProblem(password);
  if (problem) throw new Error(passwordProblemMessage(problem));
  return hash(password, 10);
}

/** Constant-work check: a missing hash (unknown, Google-only, disabled) still costs one bcrypt compare. */
export async function verifyAccountPassword(password: string, passwordHash: string | null | undefined) {
  if (!passwordHash) {
    await compare(password, DUMMY_PASSWORD_HASH);
    return false;
  }
  return compare(password, passwordHash);
}
