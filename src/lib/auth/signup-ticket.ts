// Signup ticket (spec 3.1): a random value in an httpOnly cookie, set by POST /api/auth/signup on the browser that
// chose the password. Only its SHA-256 is stored (AccountToken.ticketHash). Verifying the email from the same
// browser keeps that password; from anywhere else the password is cleared and a new one is set at that step.
import type { NextResponse } from "next/server";

import { randomToken } from "@/lib/auth/accounts/crypto-util";

export const SIGNUP_TICKET_COOKIE = "gf_signup";
/** The one answer to every valid signup (spec 3.1), whatever happened to the address. */
export const CHECK_EMAIL_MESSAGE = "Check your email. If the address can be used, we sent a 6-digit code and a link.";
const SIGNUP_TICKET_TTL_SECONDS = 60 * 60;

export function newSignupTicket() {
  return randomToken(32);
}

export function readSignupTicket(request: Request): string | null {
  const header = request.headers.get("cookie") || "";
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === SIGNUP_TICKET_COOKIE) {
      const value = rest.join("=");
      return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
    }
  }
  return null;
}

function write(response: NextResponse, value: string, maxAge: number) {
  response.cookies.set({
    name: SIGNUP_TICKET_COOKIE,
    value,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/api/auth",
    maxAge
  });
}

export function setSignupTicketCookie(response: NextResponse, ticket: string) {
  write(response, ticket, SIGNUP_TICKET_TTL_SECONDS);
}

export function clearSignupTicketCookie(response: NextResponse) {
  write(response, "", 0);
}
