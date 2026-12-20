/**
 * Tests for Consolidated Database Initialization
 * Database Initialization Fix - Phase 0.3
 *
 * TDD Phase: RED - Write failing tests first
 *
 * Tests the NEW combined init.ts module that:
 * 1. Runs PRAGMA statements
 * 2. Creates tables using Drizzle-generated SQL
 * 3. Verifies configuration
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// These imports will work after implementation
import {
  initializeDatabase,
  initializeDatabaseWithConnection,
  verifyConfig,
} from '@/db/init';
import { resetDatabase, setDatabase } from '@/db/connection';
import type { IDatabase, DbConfigResult } from '@/db/types';

const CANONICAL_IDENTITY_TRIGGER_ROWS = [
  {
    name: 'trg_orion_database_identity_delete_immutable',
    tbl_name: 'orion_database_identity',
    sql: "CREATE TRIGGER trg_orion_database_identity_delete_immutable BEFORE DELETE ON orion_database_identity FOR EACH ROW BEGIN SELECT RAISE(ABORT, 'Orion database identity is immutable'); END",
  },
  {
    name: 'trg_orion_database_identity_insert_immutable',
    tbl_name: 'orion_database_identity',
    sql: "CREATE TRIGGER trg_orion_database_identity_insert_immutable BEFORE INSERT ON orion_database_identity FOR EACH ROW WHEN EXISTS (SELECT 1 FROM orion_database_identity) BEGIN SELECT RAISE(ABORT, 'Orion database identity is immutable'); END",
  },
  {
    name: 'trg_orion_database_identity_update_immutable',
    tbl_name: 'orion_database_identity',
    sql: "CREATE TRIGGER trg_orion_database_identity_update_immutable BEFORE UPDATE ON orion_database_identity FOR EACH ROW BEGIN SELECT RAISE(ABORT, 'Orion database identity is immutable'); END",
  },
];

type SelectImplementation = (sql: string, params?: unknown[]) => Promise<unknown[]>;

function withMigration0063Select(select: SelectImplementation): SelectImplementation {
  return async (sql, params) => {
    if (sql.includes('FROM orion_database_identity')) {
      return [{ singleton: 1, instance_id: 'a'.repeat(64) }];
    }
    if (
      sql.includes('FROM sqlite_master') &&
      sql.includes('trg_orion_database_identity_insert_immutable')
    ) {
      return CANONICAL_IDENTITY_TRIGGER_ROWS;
    }
    return select(sql, params);
  };
}

describe('Database Initialization (Consolidated)', () => {
  let mockDb: IDatabase;

  beforeEach(() => {
    resetDatabase();
  });

  afterEach(() => {
    resetDatabase();
    vi.clearAllMocks();
  });

  describe('verifyConfig', () => {
    it('should pass valid configuration with all tables', () => {
      const config: DbConfigResult = {
        walEnabled: true,
        foreignKeysEnabled: true,
        journalMode: 'wal',
        tablesCreated: ['conversations', 'messages', 'session_index'],
      };

      const result = verifyConfig(config);

      expect(result.valid).toBe(true);
      expect(result.errors).toHaveLength(0);
    });

    it('should fail when WAL mode is not enabled', () => {
      const config: DbConfigResult = {
        walEnabled: false,
        foreignKeysEnabled: true,
        journalMode: 'delete',
        tablesCreated: ['conversations', 'messages', 'session_index'],
      };

      const result = verifyConfig(config);

      expect(result.valid).toBe(false);
      expect(result.errors).toContain('WAL mode not enabled. Current mode: delete');
    });

    it('should fail when foreign keys are not enabled', () => {
      const config: DbConfigResult = {
        walEnabled: true,
        foreignKeysEnabled: false,
        journalMode: 'wal',
        tablesCreated: ['conversations', 'messages', 'session_index'],
      };

      const result = verifyConfig(config);

      expect(result.valid).toBe(false);
      expect(result.errors).toContain('Foreign keys not enabled');
    });

    it('should fail when required tables are missing', () => {
      const config: DbConfigResult = {
        walEnabled: true,
        foreignKeysEnabled: true,
        journalMode: 'wal',
        tablesCreated: ['conversations'], // Missing messages, session_index
      };

      const result = verifyConfig(config);

      expect(result.valid).toBe(false);
      expect(result.errors[0]).toContain('Missing tables');
      expect(result.errors[0]).toContain('messages');
      expect(result.errors[0]).toContain('session_index');
    });

    it('should report multiple errors', () => {
      const config: DbConfigResult = {
        walEnabled: false,
        foreignKeysEnabled: false,
        journalMode: 'delete',
        tablesCreated: [], // All tables missing
      };

      const result = verifyConfig(config);

      expect(result.valid).toBe(false);
      expect(result.errors.length).toBeGreaterThanOrEqual(3);
    });
  });

  describe('initializeDatabaseWithConnection', () => {
    beforeEach(() => {
      mockDb = {
        execute: vi.fn().mockResolvedValue(undefined),
        // Query-aware mock: returns correct data based on SQL content
        select: vi.fn().mockImplementation(withMigration0063Select(async (sql: string) => {
          if (sql.includes('journal_mode')) return Promise.resolve([{ journal_mode: 'wal' }]);
          if (sql.includes('foreign_keys')) return Promise.resolve([{ foreign_keys: 1 }]);
          if (sql.includes('sqlite_master')) return Promise.resolve([
            { name: 'conversations' },
            { name: 'messages' },
            { name: 'session_index' },
          ]);
          // Default: return empty array for any other select (migrations, seeds, etc.)
          return Promise.resolve([]);
        })),
      };
    });

    it('should execute PRAGMA statements', async () => {
      const config = await initializeDatabaseWithConnection(mockDb);

      // Verify PRAGMA statements were executed
      expect(mockDb.execute).toHaveBeenCalledWith('PRAGMA journal_mode = WAL');
      expect(mockDb.execute).toHaveBeenCalledWith('PRAGMA foreign_keys = ON');
      expect(mockDb.execute).toHaveBeenCalledWith('PRAGMA synchronous = NORMAL');
      expect(mockDb.execute).toHaveBeenCalledWith('PRAGMA cache_size = -64000');
      expect(mockDb.execute).toHaveBeenCalledWith('PRAGMA temp_store = MEMORY');
    });

    it('should create tables using Drizzle-generated SQL', async () => {
      await initializeDatabaseWithConnection(mockDb);

      // Verify CREATE TABLE statements were executed
      const executeCalls = vi.mocked(mockDb.execute).mock.calls;
      const createTableCalls = executeCalls.filter(([sql]) =>
        sql.includes('CREATE TABLE IF NOT EXISTS')
      );

      expect(createTableCalls.length).toBeGreaterThan(0);
    });

    it('should return correct config with tablesCreated', async () => {
      const config = await initializeDatabaseWithConnection(mockDb);

      expect(config.walEnabled).toBe(true);
      expect(config.foreignKeysEnabled).toBe(true);
      expect(config.journalMode).toBe('wal');
      expect(config.tablesCreated).toContain('conversations');
      expect(config.tablesCreated).toContain('messages');
      expect(config.tablesCreated).toContain('session_index');
    });

    it('should handle WAL uppercase response', async () => {
      mockDb.select = vi.fn().mockImplementation(withMigration0063Select(async (sql: string) => {
        if (sql.includes('journal_mode')) return Promise.resolve([{ journal_mode: 'WAL' }]);
        if (sql.includes('foreign_keys')) return Promise.resolve([{ foreign_keys: 1 }]);
        if (sql.includes('sqlite_master')) return Promise.resolve([
          { name: 'conversations' }, { name: 'messages' }, { name: 'session_index' },
        ]);
        return Promise.resolve([]);
      }));

      const config = await initializeDatabaseWithConnection(mockDb);

      expect(config.walEnabled).toBe(true);
      expect(config.journalMode).toBe('WAL');
    });

    it('should throw error when required tables are missing', async () => {
      mockDb.select = vi.fn().mockImplementation(withMigration0063Select(async (sql: string) => {
        if (sql.includes('journal_mode')) return Promise.resolve([{ journal_mode: 'wal' }]);
        if (sql.includes('foreign_keys')) return Promise.resolve([{ foreign_keys: 1 }]);
        // Return empty for sqlite_master table check — simulates missing tables
        return Promise.resolve([]);
      }));

      await expect(initializeDatabaseWithConnection(mockDb))
        .rejects.toThrow('Database init incomplete. Missing tables');
    });

    it('should handle foreign keys disabled', async () => {
      mockDb.select = vi.fn().mockImplementation(withMigration0063Select(async (sql: string) => {
        if (sql.includes('journal_mode')) return Promise.resolve([{ journal_mode: 'wal' }]);
        if (sql.includes('foreign_keys')) return Promise.resolve([{ foreign_keys: 0 }]);
        if (sql.includes('sqlite_master')) return Promise.resolve([
          { name: 'conversations' }, { name: 'messages' }, { name: 'session_index' },
        ]);
        return Promise.resolve([]);
      }));

      const config = await initializeDatabaseWithConnection(mockDb);

      expect(config.foreignKeysEnabled).toBe(false);
    });

    it('should handle missing PRAGMA results gracefully', async () => {
      mockDb.select = vi.fn().mockImplementation(withMigration0063Select(async (sql: string) => {
        if (sql.includes('journal_mode')) return Promise.resolve([]);
        if (sql.includes('foreign_keys')) return Promise.resolve([]);
        if (sql.includes('sqlite_master')) return Promise.resolve([
          { name: 'conversations' }, { name: 'messages' }, { name: 'session_index' },
        ]);
        return Promise.resolve([]);
      }));

      const config = await initializeDatabaseWithConnection(mockDb);

      expect(config.journalMode).toBe('unknown');
      expect(config.walEnabled).toBe(false);
      expect(config.foreignKeysEnabled).toBe(false);
    });
  });

  describe('initializeDatabase (uses getDatabase)', () => {
    it('should call initializeDatabaseWithConnection with the db instance', async () => {
      // Set up a mock database
      mockDb = {
        execute: vi.fn().mockResolvedValue(undefined),
        select: vi.fn().mockImplementation(withMigration0063Select(async (sql: string) => {
          if (sql.includes('journal_mode')) return Promise.resolve([{ journal_mode: 'wal' }]);
          if (sql.includes('foreign_keys')) return Promise.resolve([{ foreign_keys: 1 }]);
          if (sql.includes('sqlite_master')) return Promise.resolve([
            { name: 'conversations' }, { name: 'messages' }, { name: 'session_index' },
          ]);
          return Promise.resolve([]);
        })),
      };

      setDatabase(mockDb);

      const config = await initializeDatabase();

      expect(config.walEnabled).toBe(true);
      expect(mockDb.execute).toHaveBeenCalled();
    });
  });
});
