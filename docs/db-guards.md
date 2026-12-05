# Local / QA database guard

Smoke tests, `quality:gate`, the demo seed, and other scripts that write test data call a shared guard (`scripts/lib/assert-local-db.ts`) before they connect to a database.

The guard fails closed:

- It checks every one of `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `PGHOST`, and `PGSERVICE` that is set.
- A URL or `PGHOST` value is allowed only when its host is `localhost`, `127.0.0.1`, `::1`, a Unix socket (empty host, a host starting with `/`, or a `host=` socket query parameter), or an exact hostname listed in `GEVRO_QA_DB_HOSTS` (comma-separated; empty by default).
- If `PGSERVICE` is set, the run is refused. Service-file targets are not allowlisted.
- If `NODE_ENV=production` or `VERCEL` is set (any value), the run is refused.
- If no database target is set, or a URL will not parse as a PostgreSQL URL, the run is refused.
- Multi-host and encoded-host connection strings are refused.
- The error names the variable or condition and the rule. It never prints the URL, host, user, password, or query string.

The guard reads only the process environment. It does not load `.env`, `.env.production`, or Vercel env files.

Run the unit tests (no database required) with `npm run test:assert-local-db`.

The operator company scripts (`scripts/suspend-company.ts`, `scripts/unsuspend-company.ts`, and `scripts/companies-created-per-day.ts`) also call this guard first. See [company-operator-scripts.md](company-operator-scripts.md). Running either against production needs Jason's approval.


## Banned-host rule (no real database or storage hosts in the repo)

No tracked file may name a real database or storage host. The only allowed spelling is the literal fake host `example.neon.tech` (guard tests use hosts such as `ep-fake-alpha-00000000.example.neon.tech`). Whole files are never exempt, so a real-looking host pasted into a guard test fails.

- Test (runs in the normal suite): `scripts/test-banned-hosts.ts` scans `git ls-files` with the rule below and asserts 0 hits, plus a self-check of the rule.
- The same rule as a one-off command (whole tree, expect no output and a count of 0):

```
rg -nP '(?<!example[.])neon[.]tech|supabase[.]co|rds[.]amazonaws|[v]ercel-storage' --glob '!node_modules/**' --glob '!.next*/**' --glob '!.git/**' --glob '!*.log' . | wc -l
```

