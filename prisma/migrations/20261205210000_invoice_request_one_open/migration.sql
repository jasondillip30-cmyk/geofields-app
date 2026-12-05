-- At most one open invoice request per company (local-only, after 20261205190000_company_plans).
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';
CREATE UNIQUE INDEX IF NOT EXISTS "InvoiceRequest_one_open_per_company"
  ON "InvoiceRequest" ("companyId") WHERE status = 'open';
