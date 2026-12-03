import { NextResponse, type NextRequest } from "next/server";

import { requireApiPermission } from "@/lib/auth/api-guard";
import { parseDatabaseUrl } from "@/lib/prod-db-guard";
import { withCompanyRequest } from "@/lib/db/company-context";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Host fingerprint for Preview isolation checks. Returns only { vercelEnv, dbHost }:
 * never a user, password, or URL. Sentinel S4: needs a signed-in ADMIN (it used to be public). 404 in production, even for an Admin,
 * so the production host is not exposed here.
 */
async function handleGET(request: NextRequest) {
  const auth = await requireApiPermission(request, "employees:manage");
  if (!auth.ok) return auth.response;
  if (auth.session.role !== "ADMIN") return NextResponse.json({ message: "Only an Admin can read this." }, { status: 403 });
  if (process.env.VERCEL_ENV === "production") {
    return NextResponse.json({ message: "Not found" }, { status: 404 });
  }

  let dbHost: string | null = null;
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (databaseUrl) {
    try {
      dbHost = parseDatabaseUrl(databaseUrl).host;
    } catch {
      dbHost = null;
    }
  }

  return NextResponse.json({
    vercelEnv: process.env.VERCEL_ENV ?? null,
    dbHost
  });
}

export const GET = withCompanyRequest(handleGET);
