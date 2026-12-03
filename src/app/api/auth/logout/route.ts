import { NextResponse } from "next/server";

import { clearSessionCookie } from "@/lib/auth/session";
import { withCompanyRequest } from "@/lib/db/company-context";

async function handlePOST() {
  const response = NextResponse.json({ ok: true });
  clearSessionCookie(response);
  return response;
}

export const POST = withCompanyRequest(handlePOST);
