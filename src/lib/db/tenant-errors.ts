// Multi-company (Scout F4): a write that names another company's row fails in the database, not in the route:
// the scoped client finds nothing (P2025) or a composite company FK refuses the link (P2003; raw SQL: 23503 on
// Postgres 17, 23001 on 19). To the caller that row does not exist, so routes answer 404, never 500.
import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";

const FK_SQLSTATES = new Set(["23503", "23001"]);

export function isCrossCompanyReferenceError(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (error.code === "P2003" || error.code === "P2025") return true;
  if (error.code === "P2010") {
    const code = (error.meta as { code?: unknown } | undefined)?.code;
    return typeof code === "string" && FK_SQLSTATES.has(code);
  }
  return false;
}

/** 404 response when `error` is a cross-company reference/not-found error, otherwise null. */
export function crossCompanyNotFound(error: unknown, message: string): NextResponse | null {
  return isCrossCompanyReferenceError(error) ? NextResponse.json({ message }, { status: 404 }) : null;
}
