/**
 * Phase 4.5: DB Path Normalization Tests
 *
 * Tests normalizeDbPaths() which converts legacy PARA entity paths
 * in the database to absolute vault-scoped paths.
 *
 * Historical path formats that need normalization:
 * 1. "Orion/Areas/slug" (relative, from seedDefaultAreas)
 * 2. "~/Orion/Projects/slug" (tilde-prefixed, from rebuild.ts)
 * 3. "/Users/example/Orion/vaults/uid/Projects/slug/_meta.yaml" (absolute WITH _meta.yaml suffix)
 * 4. "/Users/example/Orion/vaults/uid/Areas/slug" (absolute, correct - no change needed)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock Tauri APIs
vi.mock('@tauri-apps/api/path', () => ({
  homeDir: vi.fn().mockResolvedValue('/Users/test'),
}));

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

// Mock path-service with controllable vault root
const MOCK_VAULT_ROOT = '/Users/test/Orion/vaults/uid123';
vi.mock('@/lib/path-service', () => ({
  isPathServiceReady: vi.fn(() => true),
  getOrionRoot: vi.fn(() => MOCK_VAULT_ROOT),
}));

import { normalizeDbPaths } from '@/lib/para/db-normalize';
import type { IDatabase } from '@/db/types';

// =============================================================================
// Mock Database
// =============================================================================

interface ExecuteCall {
  sql: string;
  params: unknown[];
}

interface SelectCall {
  sql: string;
  params: unknown[];
}

function createMockDb() {
  const executeCalls: ExecuteCall[] = [];
  const selectCalls: SelectCall[] = [];

  const selectFn = async (sql: string, params?: unknown[]) => {
    selectCalls.push({ sql, params: params ?? [] });
    // Return table exists by default
    if (sql.includes('sqlite_master')) {
      return [{ name: 'found' }];
    }
    return [];
  };

  return {
    _executeCalls: executeCalls,
    _selectCalls: selectCalls,
    execute: vi.fn(async (sql: string, params?: unknown[]) => {
      executeCalls.push({ sql, params: params ?? [] });
    }),
    select: vi.fn(selectFn) as IDatabase['select'],
  };
}

// =============================================================================
// Tests
// =============================================================================

describe('normalizeDbPaths (Phase 4.5)', () => {
  let mockDb: ReturnType<typeof createMockDb>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockDb = createMockDb();
  });

  // ---------------------------------------------------------------------------
  // Core behavior: processes all PARA tables
  // ---------------------------------------------------------------------------

  describe('table coverage', () => {
    it('processes all 5 PARA entity tables', async () => {
      await normalizeDbPaths(mockDb);

      const executedSqls = mockDb._executeCalls.map(c => c.sql);

      // Each table should get at least the _meta.yaml strip and relative/tilde fix
      const tables = [
        'para_projects',
        'para_areas',
        'para_resources',
        'para_inbox_items',
        'para_contacts',
      ];
      for (const table of tables) {
        const tableQueries = executedSqls.filter(sql => sql.includes(table));
        expect(tableQueries.length).toBeGreaterThanOrEqual(1);
      }
    });

    it('checks table existence before running updates', async () => {
      await normalizeDbPaths(mockDb);

      // Should query sqlite_master for each table
      const selectSqls = mockDb._selectCalls.map(c => c.sql);
      const masterChecks = selectSqls.filter(sql => sql.includes('sqlite_master'));
      expect(masterChecks.length).toBe(5);
    });

    it('skips tables that do not exist', async () => {
      // Override select to return empty for sqlite_master checks
      mockDb.select = vi.fn(async (sql: string) => {
        if (sql.includes('sqlite_master')) return [];
        return [];
      }) as IDatabase['select'];

      await normalizeDbPaths(mockDb);

      // No execute calls should be made for missing tables
      expect(mockDb._executeCalls).toHaveLength(0);
    });
  });

  // ---------------------------------------------------------------------------
  // Format 1: Strip /_meta.yaml suffix
  // ---------------------------------------------------------------------------

  describe('_meta.yaml suffix stripping', () => {
    it('issues UPDATE to strip /_meta.yaml from paths ending with it', async () => {
      await normalizeDbPaths(mockDb);

      const metaUpdates = mockDb._executeCalls.filter(
        c => c.sql.includes('_meta.yaml') && c.sql.includes('REPLACE')
      );

      // One per table
      expect(metaUpdates.length).toBe(5);

      // Verify the SQL pattern for one of them
      const firstMetaUpdate = metaUpdates[0];
      expect(firstMetaUpdate.sql).toContain("REPLACE(path, '/_meta.yaml', '')");
      expect(firstMetaUpdate.sql).toContain("LIKE '%/_meta.yaml'");
    });
  });

  // ---------------------------------------------------------------------------
  // Format 2: Fix relative "Orion/..." paths
  // ---------------------------------------------------------------------------

  describe('relative path normalization (Orion/...)', () => {
    it('converts Orion/... paths to absolute vault-scoped paths', async () => {
      await normalizeDbPaths(mockDb);

      const relativeUpdates = mockDb._executeCalls.filter(
        c => c.sql.includes("LIKE 'Orion/%'")
      );

      expect(relativeUpdates.length).toBe(5);

      // Verify it uses vault root and strips "Orion" prefix correctly
      for (const update of relativeUpdates) {
        expect(update.params).toContain(MOCK_VAULT_ROOT);
        // substr(path, 6) skips "Orion" (5 chars) + "/" to get the rest
        expect(update.sql).toContain('substr(path, 6)');
      }
    });
  });

  // ---------------------------------------------------------------------------
  // Format 3: Fix tilde "~/Orion/..." paths
  // ---------------------------------------------------------------------------

  describe('tilde path normalization (~/Orion/...)', () => {
    it('converts ~/Orion/... paths to absolute vault-scoped paths', async () => {
      await normalizeDbPaths(mockDb);

      const tildeUpdates = mockDb._executeCalls.filter(
        c => c.sql.includes("LIKE '~/Orion/%'")
      );

      expect(tildeUpdates.length).toBe(5);

      // Verify it uses vault root and strips "~/Orion" prefix correctly
      for (const update of tildeUpdates) {
        expect(update.params).toContain(MOCK_VAULT_ROOT);
        // substr(path, 8) skips "~/Orion" (7 chars) + "/" to get the rest
        expect(update.sql).toContain('substr(path, 8)');
      }
    });
  });

  // ---------------------------------------------------------------------------
  // Format 4: Already-absolute paths are untouched
  // ---------------------------------------------------------------------------

  describe('idempotency', () => {
    it('does not modify already-absolute vault-scoped paths', async () => {
      // Already-absolute paths won't match any LIKE pattern:
      // - Not LIKE '%/_meta.yaml' (no suffix)
      // - Not LIKE 'Orion/%' (starts with /)
      // - Not LIKE '~/Orion/%' (starts with /)
      // So: no rows affected. The function itself is safe to call repeatedly.
      await normalizeDbPaths(mockDb);
      // Verify no problematic patterns target absolute paths
      const absolutePathUpdates = mockDb._executeCalls.filter(c =>
        c.sql.includes("LIKE '/%'") || c.sql.includes("LIKE '/Users/%'")
      );
      expect(absolutePathUpdates).toHaveLength(0);
    });

    it('can be called multiple times safely', async () => {
      await normalizeDbPaths(mockDb);
      const firstCallCount = mockDb._executeCalls.length;

      mockDb._executeCalls.length = 0;
      await normalizeDbPaths(mockDb);
      const secondCallCount = mockDb._executeCalls.length;

      // Same operations issued each time (idempotent SQL)
      expect(secondCallCount).toBe(firstCallCount);
    });
  });

  // ---------------------------------------------------------------------------
  // Deduplication
  // ---------------------------------------------------------------------------

  describe('deduplication after normalization', () => {
    it('removes duplicate paths keeping the most recent row', async () => {
      await normalizeDbPaths(mockDb);

      const dedupQueries = mockDb._executeCalls.filter(
        c => c.sql.includes('DELETE') && c.sql.includes('GROUP BY path')
      );

      // One dedup per table
      expect(dedupQueries.length).toBe(5);

      // Verify the dedup pattern: keep MAX(rowid) per path
      for (const q of dedupQueries) {
        expect(q.sql).toContain('MAX(rowid)');
        expect(q.sql).toContain('GROUP BY path');
      }
    });
  });

  // ---------------------------------------------------------------------------
  // Execution order
  // ---------------------------------------------------------------------------

  describe('execution order', () => {
    it('strips _meta.yaml BEFORE fixing relative paths (to avoid double transform)', async () => {
      await normalizeDbPaths(mockDb);

      // For each table, _meta.yaml strip should come before Orion/ fix
      const tables = ['para_projects', 'para_areas', 'para_resources', 'para_inbox_items', 'para_contacts'];

      for (const table of tables) {
        const tableOps = mockDb._executeCalls.filter(c => c.sql.includes(table));
        const metaIndex = tableOps.findIndex(c => c.sql.includes('_meta.yaml'));
        const relativeIndex = tableOps.findIndex(c => c.sql.includes("LIKE 'Orion/%'"));

        if (metaIndex !== -1 && relativeIndex !== -1) {
          expect(metaIndex).toBeLessThan(relativeIndex);
        }
      }
    });

    it('runs dedup AFTER all path transformations', async () => {
      await normalizeDbPaths(mockDb);

      const tables = ['para_projects', 'para_areas', 'para_resources', 'para_inbox_items', 'para_contacts'];

      for (const table of tables) {
        const tableOps = mockDb._executeCalls.filter(c => c.sql.includes(table));
        const dedupIndex = tableOps.findIndex(c => c.sql.includes('GROUP BY path'));
        const lastTransformIndex = Math.max(
          tableOps.findIndex(c => c.sql.includes("LIKE '~/Orion/%'")),
          tableOps.findIndex(c => c.sql.includes("LIKE 'Orion/%'")),
          tableOps.findIndex(c => c.sql.includes('_meta.yaml')),
        );

        if (dedupIndex !== -1 && lastTransformIndex !== -1) {
          expect(dedupIndex).toBeGreaterThan(lastTransformIndex);
        }
      }
    });
  });

  // ---------------------------------------------------------------------------
  // Error handling
  // ---------------------------------------------------------------------------

  describe('error handling', () => {
    it('does not throw if a table update fails', async () => {
      // Make execute fail for one table
      let callCount = 0;
      const failingDb: IDatabase = {
        execute: async () => {
          callCount++;
          if (callCount === 2) throw new Error('SQLITE_ERROR: no such table');
        },
        select: mockDb.select,
      };

      // Should not throw
      await expect(normalizeDbPaths(failingDb)).resolves.not.toThrow();
    });

    it('continues processing other tables after one fails', async () => {
      // Track which tables were attempted
      const tablesAttempted = new Set<string>();
      const tables = ['para_projects', 'para_areas', 'para_resources', 'para_inbox_items', 'para_contacts'];

      const resilientDb: IDatabase = {
        select: (async (sql: string) => {
          if (sql.includes('sqlite_master')) return [{ name: 'found' }];
          return [];
        }) as IDatabase['select'],
        execute: async (sql: string) => {
          for (const t of tables) {
            if (sql.includes(t)) {
              tablesAttempted.add(t);
              break;
            }
          }
          if (sql.includes('para_projects')) throw new Error('boom');
        },
      };

      await normalizeDbPaths(resilientDb);

      // Should have attempted more than just para_projects
      expect(tablesAttempted.size).toBeGreaterThan(1);
    });
  });

  // ---------------------------------------------------------------------------
  // Return value
  // ---------------------------------------------------------------------------

  describe('return value', () => {
    it('returns a summary of normalization results', async () => {
      const result = await normalizeDbPaths(mockDb);

      expect(result).toBeDefined();
      expect(typeof result.tablesProcessed).toBe('number');
      expect(result.tablesProcessed).toBe(5);
    });

    it('reports tables skipped when they do not exist', async () => {
      // Only para_projects and para_areas exist
      let selectCallCount = 0;
      mockDb.select = vi.fn(async (sql: string) => {
        if (sql.includes('sqlite_master')) {
          selectCallCount++;
          return selectCallCount <= 2 ? [{ name: 'found' }] : [];
        }
        return [];
      }) as IDatabase['select'];

      const result = await normalizeDbPaths(mockDb);

      expect(result.tablesProcessed).toBe(2);
      expect(result.tablesSkipped).toBe(3);
    });
  });
});
