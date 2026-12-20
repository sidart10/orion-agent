-- Remove the version stamp first so an interrupted downgrade cannot claim
-- migration 0064 while the receipt table is already absent. Dropping the
-- receipts means every user is consent-pending again (runs Sandboxed until
-- they re-acknowledge) — that is the safe direction.
DELETE FROM schema_migrations WHERE version = 64;

DROP INDEX IF EXISTS idx_unrestricted_consent_lookup;
DROP TABLE IF EXISTS unrestricted_consent_receipts;
