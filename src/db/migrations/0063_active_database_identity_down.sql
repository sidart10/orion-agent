-- Remove the version stamp first so an interrupted downgrade cannot claim
-- migration 0063 while its authority table or guards are already absent.
DELETE FROM schema_migrations WHERE version = 63;

DROP TRIGGER IF EXISTS trg_orion_database_identity_insert_immutable;
DROP TRIGGER IF EXISTS trg_orion_database_identity_update_immutable;
DROP TRIGGER IF EXISTS trg_orion_database_identity_delete_immutable;
DROP TABLE IF EXISTS orion_database_identity;
