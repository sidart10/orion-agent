-- Remove the version stamp first so an interrupted downgrade cannot claim
-- migration 0065 while the grants table is already absent. Dropping the
-- grants means every previously granted path prompts again (Allow once) —
-- the safe direction.
DELETE FROM schema_migrations WHERE version = 65;

DROP INDEX IF EXISTS idx_path_grants_request;
DROP INDEX IF EXISTS idx_path_grants_lookup;
DROP TABLE IF EXISTS path_access_grants;
