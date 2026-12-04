// Command line of scripts/backfill-accounts.ts (Wave 1, Sentinel M1). Kept in a library so the guard and the modes are tested without
// connecting to anything real: the guard is a pure function of an env object, and the runner takes the PrismaClient the caller made.
// Flags:
//   --preflight          read-only report (counts and user ids, never emails); exit 2 on any blocking finding; writes nothing
//                        (the reads run inside a READ ONLY transaction).
//   --allow-production   REQUIRED to touch a database that is declared production (see assertBackfillTarget); never implied.
//   --verify-active-staff  OFF by default. NOT APPROVED BY JASON YET (Sentinel M1 recommendation only): after the backfill, sets
//                        emailVerifiedAt for accounts of ACTIVE staff, one log line per account. See verifyActiveStaff.
import type { PrismaClient } from "@prisma/client";

import { collectDatabaseTargets, hostFingerprint, isListedProdDbHost, maskHost, PROD_DB_HOSTS_ENV, assertCliNotOnProdDatabase, requireDatabaseUrlInEnv, readProdDbHosts } from "../../src/lib/prod-db-guard";
import { backfillAccounts, countActiveStaffToVerify, preflightAccounts, verifyActiveStaff, type BackfillResult, type PreflightReport } from "./account-backfill";

type Env = Record<string, string | undefined>;

export type BackfillFlags = { preflight: boolean; allowProduction: boolean; verifyActiveStaff: boolean };

const KNOWN_FLAGS = new Set(["--preflight", "--allow-production", "--verify-active-staff"]);

export function parseBackfillArgs(argv: readonly string[]): BackfillFlags {
  for (const arg of argv) if (!KNOWN_FLAGS.has(arg)) throw new Error(`Unknown option ${JSON.stringify(arg)}. Options: ${[...KNOWN_FLAGS].join(", ")}.`);
  return { preflight: argv.includes("--preflight"), allowProduction: argv.includes("--allow-production"), verifyActiveStaff: argv.includes("--verify-active-staff") };
}

const isProductionEnv = (env: Env) => env.VERCEL_ENV === "production" || env.NODE_ENV === "production";

/**
 * Without --allow-production: exactly the old rule (production environment refused; any listed production host refused; a remote host
 * needs GEOFIELDS_PROD_DB_HOSTS to be checkable). With it: the production environment is allowed, but the host guard is NOT removed.
 * Every remote database host must be positively identified: GEOFIELDS_PROD_DB_HOSTS must be set and must list it, so a Preview, a typo
 * or an unknown host is still refused. A local host is always fine. Returns the masked target for the run record (never the full host).
 */
export function assertBackfillTarget(env: Env, flags: BackfillFlags): { masked: string; fingerprint: string; local: boolean } {
  requireDatabaseUrlInEnv(env);
  if (!flags.allowProduction) {
    if (isProductionEnv(env)) throw new Error("Backfill refused: production environment. Production needs the explicit --allow-production flag (and Jason's approval).");
    assertCliNotOnProdDatabase(env);
  }
  const targets = collectDatabaseTargets(env);
  if (targets.length === 0) throw new Error("Command refused: DATABASE_URL is not set.");
  const remote = targets.filter((target) => !target.isLocal);
  if (flags.allowProduction && remote.length > 0) {
    const prodHosts = readProdDbHosts(env);
    if (prodHosts.length === 0) throw new Error(`Command refused: ${PROD_DB_HOSTS_ENV} is not set. Fail closed: --allow-production only runs on a host you declared there.`);
    const unknown = remote.filter((target) => !isListedProdDbHost(target.host, prodHosts));
    if (unknown.length > 0) throw new Error(`Command refused: ${[...new Set(unknown.map((target) => maskHost(target.host)))].join(", ")} is not listed in ${PROD_DB_HOSTS_ENV}. --allow-production does not open any other host.`);
  }
  const first = targets[0];
  return { masked: first.isLocal ? first.host : maskHost(first.host), fingerprint: hostFingerprint(first.host), local: first.isLocal };
}

export type PreflightOutput = PreflightReport & { expectedAccounts: number; activeStaffToVerify?: number };

/** Reads only, inside a READ ONLY transaction (the database itself refuses a write). Counts and ids, never emails. */
export async function runPreflight(db: PrismaClient, options: { verifyActiveStaff?: boolean } = {}): Promise<PreflightOutput> {
  return db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
    const client = tx as unknown as PrismaClient;
    const report = await preflightAccounts(client);
    const [{ n }] = await client.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(DISTINCT lower(btrim(email))) FILTER (WHERE btrim(email) <> '') AS n FROM "User"`);
    const out: PreflightOutput = { ...report, expectedAccounts: Number(n) };
    if (options.verifyActiveStaff) out.activeStaffToVerify = await countActiveStaffToVerify(client);
    return out;
  }, { timeout: 60_000 });
}

export type BackfillCliResult = { exitCode: number; output: Record<string, unknown> };

export async function runBackfillCli(db: PrismaClient, argv: readonly string[], env: Env, log: (line: string) => void = (line) => console.error(line)): Promise<BackfillCliResult> {
  const flags = parseBackfillArgs(argv);
  const target = assertBackfillTarget(env, flags);
  if (flags.preflight) {
    const report = await runPreflight(db, flags);
    return { exitCode: report.blocking ? 2 : 0, output: { mode: "preflight", target, ...report } };
  }
  const result: BackfillResult = await backfillAccounts(db);
  const verified = flags.verifyActiveStaff ? await verifyActiveStaff(db, { log }) : undefined;
  return { exitCode: 0, output: { mode: "backfill", target, ...result, ...(verified ? { verifiedActiveStaff: verified.verified } : {}) } };
}
