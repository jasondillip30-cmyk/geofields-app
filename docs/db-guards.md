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
