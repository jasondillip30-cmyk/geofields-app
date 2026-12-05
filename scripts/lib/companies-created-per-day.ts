// Read-only listing of companies whose createdAt falls in the last N days. SELECT / findMany only.
import type { PrismaClient } from "@prisma/client";

export type CreatedCompanyRow = {
  id: string;
  code: string;
  name: string;
  status: string;
  createdAt: Date;
};

export function parseCreatedPerDayArgs(argv: string[]): { days: number } {
  let days = 1;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--days") {
      const raw = argv[i + 1];
      i += 1;
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1 || n > 3650) throw new Error("Pass --days as an integer from 1 to 3650.");
      days = n;
    } else {
      throw new Error(`Unknown option: ${a}`);
    }
  }
  return { days };
}

export function createdSince(days: number): Date {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

export async function listCompaniesCreatedSince(db: PrismaClient, since: Date): Promise<CreatedCompanyRow[]> {
  return db.company.findMany({
    where: { createdAt: { gte: since } },
    select: { id: true, code: true, name: true, status: true, createdAt: true },
    orderBy: { createdAt: "asc" }
  });
}
