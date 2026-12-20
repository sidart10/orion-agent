-- ============================================================
-- Migration 0054: PARA entity `path` re-value FILE -> DIR
-- orion-fresh-start-phase1 (VAL-1D)
-- ============================================================
--
-- STAGED / UNCHAINED: this .sql pair is the Drizzle artifact. The intended
-- executed path is `applyMigration0054` in src/db/migrations/runner.ts, which
-- is itself UNCHAINED (NOT in applyMigrations(), LATEST_MIGRATION_VERSION NOT
-- bumped) pending the gated Phase-1 live-cutover session.
--
-- WHAT: `para_projects.path` (and `para_areas.path`, `para_resources.path`)
-- historically stored the manifest FILE path of an entity bundle (legacy
-- `<dir>/_meta.yaml`). The 1a write path (src/lib/para/create-project.ts) now
-- persists the bundle DIRECTORY (`<dir>`). This migration re-values existing
-- FILE paths to DIR so the UNIQUE `path` column becomes uniform.
--
-- SCOPE (verified against the live profile DB, read-only census 2026-06-17):
--   - para_projects   29 rows, 25 FILE-suffixed -> MIGRATE
--   - para_areas       9 rows,  9 FILE-suffixed -> MIGRATE
--   - para_resources  14 rows, 13 FILE-suffixed -> MIGRATE
--   - para_contacts    0 FILE-suffixed -> EXCLUDED (path IS the file, e.g.
--                       firstname-lastname.yaml — NOT a manifest-bundle dir)
--   - para_inbox_items 0 FILE-suffixed -> EXCLUDED (individual file, not a bundle)
--
-- TRANSFORM: pure path-STRING transform mirroring getProjectDir() in
-- src/lib/para/project-path.ts EXACTLY — strip a trailing `/_meta.yaml` or
-- `/index.md` (POSIX `/` or Windows `\` separator); leave an already-directory
-- path unchanged (IDEMPOTENT). Never consults the filesystem (orphan rows are
-- re-valued too). Uses EXACT tail comparison (substr(path, -N) = literal) — NOT
-- LIKE, because the `_` in `_meta.yaml` is a LIKE wildcard that would over-match.
-- Touches ONLY the `path` column, NEVER `id` (zero id corruption).
--
-- REVERSIBILITY: before re-valuing, every changed row's pre-image (table, id,
-- old FILE path) is snapshotted into `_migration_0054_path_backup`. The DOWN
-- artifact restores `path` from that snapshot keyed by id and drops the table,
-- so it is a FAITHFUL inverse — an already-dir row (never snapshotted) is left
-- untouched on rollback, and a future `index.md` row is restored to `index.md`
-- (not blindly to `_meta.yaml`).
-- ============================================================

-- Pre-image backup table (DOWN restores from this).
CREATE TABLE IF NOT EXISTS _migration_0054_path_backup (
  entity_table TEXT NOT NULL,
  id TEXT NOT NULL,
  old_path TEXT NOT NULL,
  PRIMARY KEY (entity_table, id)
);

-- para_projects
INSERT OR IGNORE INTO _migration_0054_path_backup (entity_table, id, old_path) SELECT 'para_projects', id, path FROM para_projects WHERE substr(path, -11) = '/_meta.yaml';
UPDATE para_projects SET path = substr(path, 1, length(path) - 11) WHERE substr(path, -11) = '/_meta.yaml';
INSERT OR IGNORE INTO _migration_0054_path_backup (entity_table, id, old_path) SELECT 'para_projects', id, path FROM para_projects WHERE substr(path, -11) = '\_meta.yaml';
UPDATE para_projects SET path = substr(path, 1, length(path) - 11) WHERE substr(path, -11) = '\_meta.yaml';
INSERT OR IGNORE INTO _migration_0054_path_backup (entity_table, id, old_path) SELECT 'para_projects', id, path FROM para_projects WHERE substr(path, -9) = '/index.md';
UPDATE para_projects SET path = substr(path, 1, length(path) - 9)  WHERE substr(path, -9)  = '/index.md';
INSERT OR IGNORE INTO _migration_0054_path_backup (entity_table, id, old_path) SELECT 'para_projects', id, path FROM para_projects WHERE substr(path, -9) = '\index.md';
UPDATE para_projects SET path = substr(path, 1, length(path) - 9)  WHERE substr(path, -9)  = '\index.md';

-- para_areas
INSERT OR IGNORE INTO _migration_0054_path_backup (entity_table, id, old_path) SELECT 'para_areas', id, path FROM para_areas WHERE substr(path, -11) = '/_meta.yaml';
UPDATE para_areas SET path = substr(path, 1, length(path) - 11) WHERE substr(path, -11) = '/_meta.yaml';
INSERT OR IGNORE INTO _migration_0054_path_backup (entity_table, id, old_path) SELECT 'para_areas', id, path FROM para_areas WHERE substr(path, -11) = '\_meta.yaml';
UPDATE para_areas SET path = substr(path, 1, length(path) - 11) WHERE substr(path, -11) = '\_meta.yaml';
INSERT OR IGNORE INTO _migration_0054_path_backup (entity_table, id, old_path) SELECT 'para_areas', id, path FROM para_areas WHERE substr(path, -9) = '/index.md';
UPDATE para_areas SET path = substr(path, 1, length(path) - 9)  WHERE substr(path, -9)  = '/index.md';
INSERT OR IGNORE INTO _migration_0054_path_backup (entity_table, id, old_path) SELECT 'para_areas', id, path FROM para_areas WHERE substr(path, -9) = '\index.md';
UPDATE para_areas SET path = substr(path, 1, length(path) - 9)  WHERE substr(path, -9)  = '\index.md';

-- para_resources
INSERT OR IGNORE INTO _migration_0054_path_backup (entity_table, id, old_path) SELECT 'para_resources', id, path FROM para_resources WHERE substr(path, -11) = '/_meta.yaml';
UPDATE para_resources SET path = substr(path, 1, length(path) - 11) WHERE substr(path, -11) = '/_meta.yaml';
INSERT OR IGNORE INTO _migration_0054_path_backup (entity_table, id, old_path) SELECT 'para_resources', id, path FROM para_resources WHERE substr(path, -11) = '\_meta.yaml';
UPDATE para_resources SET path = substr(path, 1, length(path) - 11) WHERE substr(path, -11) = '\_meta.yaml';
INSERT OR IGNORE INTO _migration_0054_path_backup (entity_table, id, old_path) SELECT 'para_resources', id, path FROM para_resources WHERE substr(path, -9) = '/index.md';
UPDATE para_resources SET path = substr(path, 1, length(path) - 9)  WHERE substr(path, -9)  = '/index.md';
INSERT OR IGNORE INTO _migration_0054_path_backup (entity_table, id, old_path) SELECT 'para_resources', id, path FROM para_resources WHERE substr(path, -9) = '\index.md';
UPDATE para_resources SET path = substr(path, 1, length(path) - 9)  WHERE substr(path, -9)  = '\index.md';

-- ============================================================
-- Version stamp
-- ============================================================
INSERT OR IGNORE INTO schema_migrations (version) VALUES (54);
