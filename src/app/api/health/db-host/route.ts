import { NextResponse } from "next/server";

import { parseDatabaseUrl } from "@/lib/prod-db-guard";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Host fingerprint for Preview isolation checks. Returns only { vercelEnv, dbHost }:
 * never a user, password, or URL. 404 in production so the production host is not exposed here.
 */
export async function GET() {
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
