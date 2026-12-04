// Map a Prisma foreign-key refuse (P2003) to a 409 when a project or rig cannot be deleted because other rows still refer to it.
// Historical drilling summaries use ON DELETE RESTRICT (and a BEFORE TRUNCATE guard), so an imported project or rig is not silently dropped.
import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";

export function isFkRestrictError(error: unknown): error is Prisma.PrismaClientKnownRequestError {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003";
}

function mentionsDrillingSummary(error: Prisma.PrismaClientKnownRequestError): boolean {
  return /drillingsummary/i.test(`${error.message}\n${JSON.stringify(error.meta ?? {})}`);
}

/** 409 response, or null when this is not a foreign-key restrict. */
export function deleteRestrictedResponse(entity: "project" | "rig", error: unknown): NextResponse | null {
  if (!isFkRestrictError(error)) return null;
  const noun = entity;
  const message = mentionsDrillingSummary(error)
    ? `This ${noun} has imported historical drilling summaries and cannot be deleted.`
    : `This ${noun} cannot be deleted because other records still refer to it.`;
  return NextResponse.json({ message }, { status: 409 });
}
