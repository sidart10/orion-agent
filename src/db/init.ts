/**
 * Database Initialization
 * Combined PRAGMA configuration + table creation.
 * Single source of truth for database setup.
 *
 * This module consolidates:
 * - PRAGMA configuration
 * - Table creation (from Drizzle-generated SQL)
 * - Migration runner (incremental schema changes)
 * - YAML ID migration (one-time PARA fix)
 * - Default area seeding
 */

import type { IDatabase, DbConfigResult } from './types';
import { getDatabase } from './connection';
import { initialSchema } from './migrations/sql';
import { applyMigrations } from './migrations/runner';
import { migrateYamlIds } from './migrations/yaml-id-migration';
import { logger } from '@/lib/logger';
import { seedDefaultAreas } from '@/lib/para/areas';
import { seedOnboardingProject } from '@/lib/para/onboarding';
import { normalizeDbPaths } from '@/lib/para/db-normalize';

/** PRAGMA initialization queries */
const INIT_PRAGMAS = [
  'PRAGMA journal_mode = WAL',
  'PRAGMA foreign_keys = ON',
  'PRAGMA synchronous = NORMAL',
  'PRAGMA busy_timeout = 15000',
  'PRAGMA cache_size = -64000',
  'PRAGMA temp_store = MEMORY',
];

/**
 * Required tables for verification
 *
 * NOTE (PRE-MORTEM): Only core chat tables are verified here.
 * PARA tables (from src/db/schema/para.ts) are NOT included because:
 * 1. They're created by the same migration SQL (initialSchema)
 * 2. PARA features may not be enabled for all users
 * 3. Verifying chat tables is sufficient to prove init succeeded
 *
 * If PARA functionality breaks, add PARA tables to this list.
 */
const REQUIRED_TABLES = ['conversations', 'messages', 'session_index'];

/**
 * Initialize database with PRAGMAs and tables
 * This is the SINGLE entry point for database initialization.
 *
 * @param vaultDbPath - Optional vault-scoped absolute path to orion.db.
 *   When provided, uses the vault-scoped DB file instead of the shared default.
 *   Vault System v1: Phase 4 — Per-User Database.
 */
export async function initializeDatabase(vaultDbPath?: string): Promise<DbConfigResult> {
  let db: IDatabase;
  if (vaultDbPath) {
    const { getVaultDatabase } = await import('./connection');
    db = await getVaultDatabase(vaultDbPath);
  } else {
    db = await getDatabase();
  }
  return initializeDatabaseWithConnection(db);
}

/**
 * Module-level lock to prevent concurrent initialization.
 * React 19 Strict Mode double-mounts components, causing two initDb() calls
 * to race on the same SQLite connection. Migration 0019's destructive
 * DROP TABLE → RENAME sequence is not safe under concurrent execution.
 * The lock ensures the second call awaits the first instead of racing.
 */
let _initLock: Promise<DbConfigResult> | null = null;

/**
 * Initialize database with provided connection (for testing)
 */
export function initializeDatabaseWithConnection(db: IDatabase): Promise<DbConfigResult> {
  if (_initLock) return _initLock;
  _initLock = _doInitialize(db).finally(() => { _initLock = null; });
  return _initLock;
}

async function _doInitialize(db: IDatabase): Promise<DbConfigResult> {
  // Execute PRAGMA statements
  for (const pragma of INIT_PRAGMAS) {
    await db.execute(pragma);
  }

  // Fast path: skip createTables if core tables already exist (returning user).
  // These are created by initialSchema (Drizzle-generated) and use
  // CREATE TABLE IF NOT EXISTS, so running them is safe but wastes ~55 IPC calls.
  const existingCoreTables = await db.select<{ name: string }>(
    `SELECT name FROM sqlite_master WHERE type='table' AND name IN ('conversations', 'messages', 'session_index')`
  );
  if (existingCoreTables.length < REQUIRED_TABLES.length) {
    await createTables(db);
  }

  // Apply migrations
  await applyMigrations(db);

  // NOTE: Service catalog reconciliation (reconcileCatalogWithStatic) was moved to
  // DatabaseProvider.tsx to break a circular dependency deadlock. The OrionDatabase
  // singleton's init() calls this function, and reconcileCatalogWithStatic() uses
  // the singleton via connection-cache.ts — creating a promise deadlock.

  // Seed default PARA areas on first run
  try {
    await seedDefaultAreas(db);
  } catch (seedError) {
    // Non-fatal — app works without default areas
    logger.warn('[DB] Default area seeding failed:', seedError);
  }

  // Seed onboarding project on first run
  try {
    await seedOnboardingProject(db);
  } catch (seedError) {
    // Non-fatal — app works without onboarding project
    logger.warn('[DB] Onboarding project seeding failed:', seedError);
  }

  // Normalize legacy PARA paths to absolute vault-scoped paths
  try {
    await normalizeDbPaths(db);
  } catch (normalizeError) {
    // Non-fatal — paths will be normalized on next startup
    logger.warn('[DB] PARA path normalization failed:', normalizeError);
  }

  // Phase 0D: One-time migration to fix random IDs to match YAML IDs
  // Must run BEFORE store hydration (stores read from DB at mount time)
  try {
    await migrateYamlIds(db);
  } catch (migrateError) {
    // Non-fatal — app works with random IDs, migration retries on next startup
    logger.warn('[DB] YAML ID migration failed (will retry):', migrateError);
  }

  // Verify configuration
  const [journalResult] = await db.select<{ journal_mode: string }>('PRAGMA journal_mode');
  const [fkResult] = await db.select<{ foreign_keys: number }>('PRAGMA foreign_keys');

  const journalMode = journalResult?.journal_mode ?? 'unknown';
  const foreignKeysEnabled = fkResult?.foreign_keys === 1;

  // Verify tables exist
  const tables = await db.select<{ name: string }>(
    `SELECT name FROM sqlite_master WHERE type='table' AND name IN (${REQUIRED_TABLES.map(() => '?').join(',')})`,
    REQUIRED_TABLES
  );

  const tablesCreated = tables.map(t => t.name);
  const missingTables = REQUIRED_TABLES.filter(t => !tablesCreated.includes(t));

  if (missingTables.length > 0) {
    throw new Error(`Database init incomplete. Missing tables: ${missingTables.join(', ')}`);
  }

  logger.debug('[DB] Database initialized:', {
    journalMode,
    foreignKeysEnabled,
    tablesCreated,
  });

  return {
    walEnabled: journalMode.toLowerCase() === 'wal',
    foreignKeysEnabled,
    journalMode,
    tablesCreated,
  };
}

/**
 * Create all tables using generated migration SQL
 * Single source of truth: imports from migrations/sql.ts (auto-generated by drizzle-kit)
 */
async function createTables(db: IDatabase): Promise<void> {
  const statements = initialSchema
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  for (const stmt of statements) {
    // Add IF NOT EXISTS for idempotency
    const idempotentStmt = stmt
      .replace(/CREATE TABLE `/g, 'CREATE TABLE IF NOT EXISTS `')
      .replace(/CREATE INDEX `/g, 'CREATE INDEX IF NOT EXISTS `')
      .replace(/CREATE UNIQUE INDEX `/g, 'CREATE UNIQUE INDEX IF NOT EXISTS `');
    await db.execute(idempotentStmt);
  }
}

/**
 * Verify database configuration meets requirements
 */
export function verifyConfig(config: DbConfigResult): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  if (!config.walEnabled) {
    errors.push(`WAL mode not enabled. Current mode: ${config.journalMode}`);
  }

  if (!config.foreignKeysEnabled) {
    errors.push('Foreign keys not enabled');
  }

  if (config.tablesCreated.length < REQUIRED_TABLES.length) {
    const missing = REQUIRED_TABLES.filter(t => !config.tablesCreated.includes(t));
    errors.push(`Missing tables: ${missing.join(', ')}`);
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}
