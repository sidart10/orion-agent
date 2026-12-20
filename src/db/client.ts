/**
 * Database Client
 * Singleton client managing SQLite connection with proper initialization.
 *
 * Architecture:
 * - Uses consolidated init.ts for PRAGMA + table creation
 * - Uses Tauri IPC for directory setup (db_ensure_dir)
 * - Uses @tauri-apps/plugin-sql for SQLite access
 */

import { invoke } from '@tauri-apps/api/core';
import type { DbHealthStatus, DbConnectionState, DbConfigResult, IDatabase } from './types';
import { initializeDatabaseWithConnection, verifyConfig } from './init';
import { logger } from '@/lib/logger';
import { getDatabase, getVaultDatabase, closeDatabase, getCurrentDbPath } from './connection';

// Database interface from tauri-plugin-sql (extends IDatabase with close)
interface TauriDatabase extends IDatabase {
  close(): Promise<void>;
}

/**
 * Orion Database Client
 *
 * Singleton client managing SQLite connection with proper initialization.
 *
 * NOTE (Pre-Mortem 2026-01-27): This client coexists with SessionStore which
 * also connects to SQLite. Current architecture:
 * - OrionDatabase: Connection management, PRAGMA configuration, health checks
 * - SessionStore: Session-specific CRUD operations (owns 'sessions' table)
 *
 * Future consolidation (Plan 3+): SessionStore will be refactored to use
 * this singleton instead of creating its own connection.
 */
export class OrionDatabase {
  private db: TauriDatabase | null = null;
  private state: DbConnectionState = 'disconnected';
  private initPromise: Promise<void> | null = null;
  private config: DbConfigResult | null = null;

  /**
   * Get current connection state
   */
  getState(): DbConnectionState {
    return this.state;
  }

  /**
   * Get database configuration (after init)
   */
  getConfig(): DbConfigResult | null {
    return this.config;
  }

  /**
   * True when the singleton is fully initialized against this exact vault DB
   * path. Lets DatabaseProvider skip the close()+reopen (and its full-screen
   * loading state) on remount — e.g. returning from /settings. Safe for
   * migrations: the first successful init of this path already ran them.
   */
  isReadyForVaultPath(vaultDbPath: string): boolean {
    return this.state === 'connected' && this.db !== null && getCurrentDbPath() === vaultDbPath;
  }

  /**
   * Initialize database connection
   * Ensures PRAGMA settings are applied, tables created, and verified
   */
  async init(): Promise<void> {
    // Return existing init promise if in progress
    if (this.initPromise) {
      return this.initPromise;
    }

    // Don't retry if we're in error state - call close() first to reset
    if (this.state === 'error') {
      throw new Error('Database initialization failed previously. Call close() to reset.');
    }

    // Already initialized
    if (this.state === 'connected' && this.db) {
      return;
    }

    this.initPromise = this._doInit();

    try {
      await this.initPromise;
    } catch (error) {
      // Clear promise on error but keep error state
      this.initPromise = null;
      throw error;
    }

    // Only clear promise on success
    this.initPromise = null;
  }

  /**
   * Initialize database with a vault-scoped DB path.
   * Vault System v1: Phase 4 — Per-User Database.
   *
   * When a vault is active, the DB should live at:
   *   app_data/profiles/{uid}/orion.db
   * instead of the legacy shared:
   *   app_data/orion.db
   *
   * @param vaultDbPath - Absolute path to the vault-scoped orion.db
   */
  async initWithVaultPath(vaultDbPath: string): Promise<void> {
    // Return existing init promise if in progress
    if (this.initPromise) {
      return this.initPromise;
    }

    // Don't retry if we're in error state - call close() first to reset
    if (this.state === 'error') {
      throw new Error('Database initialization failed previously. Call close() to reset.');
    }

    // Already initialized
    if (this.state === 'connected' && this.db) {
      return;
    }

    this.initPromise = this._doInit(vaultDbPath);

    try {
      await this.initPromise;
    } catch (error) {
      this.initPromise = null;
      throw error;
    }

    this.initPromise = null;
  }

  private async _doInit(vaultDbPath?: string): Promise<void> {
    this.state = 'connecting';

    try {
      // Check if we're in Tauri environment
      if (typeof window === 'undefined' || !('__TAURI__' in window)) {
        logger.warn('[OrionDB] Not in Tauri environment, SQLite not available');
        this.state = 'error';
        throw new Error('SQLite not available outside Tauri environment');
      }

      // Ensure app data directory exists
      await invoke('db_ensure_dir');

      // UNIFIED CONNECTION: Delegate to connection.ts so there is exactly ONE
      // underlying SQLite connection shared by schema init and runtime queries.
      // This eliminates the dual-connection-manager bug where connection.ts and
      // client.ts could point to different DB files.
      this.db = (vaultDbPath
        ? await getVaultDatabase(vaultDbPath)
        : await getDatabase()) as unknown as TauriDatabase;

      if (vaultDbPath) {
        logger.info('[OrionDB] Initialized with vault-scoped path:', vaultDbPath);
      }

      // Use consolidated initialization (PRAGMAs + tables)
      this.config = await initializeDatabaseWithConnection(this.db);

      // Verify configuration
      const verification = verifyConfig(this.config);
      if (!verification.valid) {
        logger.error('[OrionDB] Configuration verification failed:', verification.errors);
        throw new Error(`Database configuration invalid: ${verification.errors.join(', ')}`);
      }

      this.state = 'connected';
      logger.info('[OrionDB] Initialized successfully');
    } catch (error) {
      this.state = 'error';
      this.db = null;
      this.config = null;
      throw error;
    }
  }

  /**
   * Get health status from Rust backend
   */
  async healthCheck(): Promise<DbHealthStatus> {
    return invoke<DbHealthStatus>('db_health_check');
  }

  /**
   * Execute SQL statement
   */
  async execute(sql: string, params?: unknown[]): Promise<void> {
    await this.init();
    if (!this.db) {
      throw new Error('Database not initialized');
    }
    return this.db.execute(sql, params);
  }

  /**
   * Execute SELECT query
   *
   * Transforms snake_case column names from SQLite to camelCase to match
   * Drizzle schema types (e.g., created_at → createdAt, area_id → areaId).
   * Single-word columns are unaffected.
   */
  async select<T>(sql: string, params?: unknown[]): Promise<T[]> {
    await this.init();
    if (!this.db) {
      throw new Error('Database not initialized');
    }
    const rows = await this.db.select<Record<string, unknown>>(sql, params);
    return rows.map((row) => {
      const mapped: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(row)) {
        mapped[key.replace(/_([a-z])/g, (_, c) => c.toUpperCase())] = value;
      }
      return mapped as T;
    });
  }

  /**
   * Close database connection and reset state.
   * Also resets error state to allow retry.
   *
   * RACE FIX: Awaits any in-flight init before resetting. Without this,
   * a pending _doInit() could complete after close() and silently restore
   * a stale (legacy) connection, causing initWithVaultPath() to early-return.
   */
  async close(): Promise<void> {
    // Await any in-flight init to prevent it from overwriting state after close
    if (this.initPromise) {
      try {
        await this.initPromise;
      } catch {
        // Ignore errors — we're closing anyway
      }
    }
    this.initPromise = null;

    // Clear local references (connection.ts owns the actual connection)
    this.db = null;
    this.state = 'disconnected';
    this.config = null;

    // Close via the unified connection manager
    await closeDatabase();
  }
}

// Export singleton instance
export const db = new OrionDatabase();
