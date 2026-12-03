-- Rollback of 20261203100300_mc_validate_composite_tenant_fks. Validation cannot be "undone" and needs no undo;
-- this only removes the migration record. Run the down files newest first; see docs/multi-company-migrations.md.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261203100300_mc_validate_composite_tenant_fks';
