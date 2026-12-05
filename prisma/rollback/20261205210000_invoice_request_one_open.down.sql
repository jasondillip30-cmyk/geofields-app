-- Rollback of the one-open-per-company invoice-request index. Safe to re-run.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';
DROP INDEX IF EXISTS "InvoiceRequest_one_open_per_company";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261205210000_invoice_request_one_open';
