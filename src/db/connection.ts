/**
 * Database Connection
 * Provides lazy-loaded database connection for Tauri and fallback for dev/test.
 *
 * Architecture:
 * - In Tauri: Uses @tauri-apps/plugin-sql for SQLite access
 * - In Web Dev: Uses in-memory fallback for basic operations
 * - In Tests: Use setDatabase() to inject better-sqlite3
 */

import type { IDatabase } from './types';
import { logger } from '@/lib/logger';

let dbInstance: IDatabase | null = null;
/** Tracks which DB path the current instance is connected to (null = legacy default) */
let dbCurrentPath: string | null = null;

/**
 * Get database connection
 * Lazy-loads the Tauri SQL plugin in Tauri context,
 * returns in-memory fallback otherwise.
 */
export async function getDatabase(): Promise<IDatabase> {
  if (dbInstance && dbCurrentPath === null) return dbInstance;

  // Close stale connection to a different path (e.g. vault DB from previous user)
  if (dbInstance) await closeDatabase();

  logger.warn(
    '[DB] getDatabase() called without vault path — using legacy DB. ' +
      'This should only happen during pre-sign-in or in dev mode.',
  );

  if (typeof window !== 'undefined' && '__TAURI__' in window) {
    try {
      const Database = (await import('@tauri-apps/plugin-sql')).default;
      dbInstance = (await Database.load('sqlite:orion.db')) as unknown as IDatabase;
      dbCurrentPath = null;
      logger.info('[DB] Connected via Tauri SQL plugin');
      return dbInstance;
    } catch (error) {
      logger.warn('[DB] Tauri SQL plugin unavailable:', error);
    }
  }

  // Fallback to in-memory (web dev mode)
  logger.info('[DB] Using in-memory fallback');
  dbInstance = createInMemoryDatabase();
  dbCurrentPath = null;
  return dbInstance;
}

/**
 * Get database connection with a vault-scoped path.
 * Used when the vault system provides a per-user DB path.
 *
 * Vault System v1: Phase 4 — Per-User Database
 *
 * @param vaultDbPath - Absolute path to the vault-scoped orion.db
 * @returns Database connection pointing at the vault-scoped DB file
 */
export async function getVaultDatabase(vaultDbPath: string): Promise<IDatabase> {
  // Reuse only if connected to the SAME path — prevents stale cross-user connections
  if (dbInstance && dbCurrentPath === vaultDbPath) return dbInstance;

  // Close stale connection to a different path
  if (dbInstance) await closeDatabase();

  if (typeof window !== 'undefined' && '__TAURI__' in window) {
    try {
      const Database = (await import('@tauri-apps/plugin-sql')).default;
      dbInstance = (await Database.load(`sqlite:${vaultDbPath}`)) as unknown as IDatabase;
      dbCurrentPath = vaultDbPath;
      logger.info('[DB] Connected via Tauri SQL plugin (vault-scoped):', vaultDbPath);
      return dbInstance;
    } catch (error) {
      logger.warn('[DB] Tauri SQL plugin unavailable (vault):', error);
    }
  }

  // Fallback to in-memory (web dev mode)
  logger.info('[DB] Using in-memory fallback (vault path ignored)');
  dbInstance = createInMemoryDatabase();
  dbCurrentPath = vaultDbPath;
  return dbInstance;
}

/**
 * Close and reset the database connection.
 * Called on sign-out to prevent stale connections across vault switches.
 * Also used in tests.
 */
export async function closeDatabase(): Promise<void> {
  if (dbInstance) {
    try {
      // tauri-plugin-sql Database has a close() method
      const db = dbInstance as unknown as { close?: () => Promise<void> };
      if (typeof db.close === 'function') {
        await db.close();
        logger.info('[DB] Connection closed');
      }
    } catch (err) {
      logger.warn('[DB] Error closing connection:', err);
    }
    dbInstance = null;
    dbCurrentPath = null;
  }
}

/**
 * Current connected DB path (null = legacy default path or no connection).
 * Used by the OrionDatabase fast-path check to skip a redundant close+reopen
 * when a provider remounts with the same vault path.
 */
export function getCurrentDbPath(): string | null {
  return dbCurrentPath;
}

/**
 * Reset database instance (for testing — synchronous, no close)
 */
export function resetDatabase(): void {
  dbInstance = null;
  dbCurrentPath = null;
}

/**
 * Set a custom database instance (for testing with better-sqlite3)
 */
export function setDatabase(db: IDatabase): void {
  dbInstance = db;
}

/**
 * In-memory database for development/testing
 * Provides basic storage without actual SQL execution
 */
function createInMemoryDatabase(): IDatabase {
  const tables: Record<string, Map<string, Record<string, unknown>>> = {
    conversations: new Map(),
    messages: new Map(),
    session_index: new Map(),
  };

  return {
    async execute(query: string, params?: unknown[]): Promise<void> {
      // Basic INSERT handling for in-memory
      const insertMatch = query.match(/INSERT INTO (\w+)/i);
      if (insertMatch && params) {
        const tableName = insertMatch[1].toLowerCase();
        const table = tables[tableName];
        if (table && params[0]) {
          table.set(params[0] as string, { id: params[0] });
        }
      }

      // Basic DELETE handling
      const deleteMatch = query.match(/DELETE FROM (\w+) WHERE id = \?/i);
      if (deleteMatch && params) {
        const tableName = deleteMatch[1].toLowerCase();
        const table = tables[tableName];
        if (table && params[0]) {
          table.delete(params[0] as string);
        }
      }
    },
    async select<T>(query: string, params?: unknown[]): Promise<T[]> {
      // Basic SELECT handling
      const selectMatch = query.match(/FROM (\w+)/i);
      if (selectMatch) {
        const tableName = selectMatch[1].toLowerCase();
        const table = tables[tableName];
        if (table) {
          // If WHERE id = ?, return specific item
          if (query.includes('WHERE id = ?') && params?.[0]) {
            const item = table.get(params[0] as string);
            return item ? [item as T] : [];
          }
          return Array.from(table.values()) as T[];
        }
      }
      return [];
    },
  };
}
