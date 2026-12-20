/**
 * Connection Cache -- Unit Tests
 *
 * Tests the SQLite read/write layer for connection caching.
 * Mocks the db singleton to verify raw SQL operations.
 *
 * @module tests/unit/lib/ipc/connection-cache
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock the database singleton (same pattern as canvas-persistence.spec.ts)
vi.mock('@/db', () => ({
  db: {
    execute: vi.fn(),
    select: vi.fn(),
  },
}));

vi.mock('@/lib/logger', () => ({
  logger: {
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
    error: vi.fn(),
  },
}));

import {
  loadServiceCatalog,
  loadConnectionCache,
  loadAccountCache,
  getCacheAge,
  writeConnectionCache,
  writeAccountCache,
  updateCatalogEntry,
  upsertCatalog,
  deleteAccountFromCache,
  updateAccountInCache,
  type ToolkitConnection,
  type ConnectedAccountInfo,
} from '@/lib/ipc/connection-cache';
import { db } from '@/db';

const mockExecute = db.execute as ReturnType<typeof vi.fn>;
const mockSelect = db.select as ReturnType<typeof vi.fn>;

// ─────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────

function makeToolkitConnection(overrides: Partial<ToolkitConnection> = {}): ToolkitConnection {
  return {
    toolkit: 'gmail',
    connected: true,
    accountAlias: 'user@gmail.com',
    status: 'ACTIVE',
    isDisabled: false,
    ...overrides,
  };
}

function makeAccountInfo(overrides: Partial<ConnectedAccountInfo> = {}): ConnectedAccountInfo {
  return {
    id: 'ca_abc123',
    toolkit: 'gmail',
    status: 'ACTIVE',
    statusReason: null,
    isDisabled: false,
    accountAlias: 'user@gmail.com',
    ...overrides,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────────────────

describe('Connection Cache', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockExecute.mockResolvedValue(undefined);
    mockSelect.mockResolvedValue([]);
  });

  // =====================================================================
  // loadServiceCatalog
  // =====================================================================
  describe('loadServiceCatalog', () => {
    it('should return rows from service_catalog where is_available = 1', async () => {
      const catalogRows = [
        { slug: 'gmail', display_name: 'Gmail', is_available: 1 },
        { slug: 'slack', display_name: 'Slack', is_available: 1 },
      ];
      mockSelect.mockResolvedValueOnce(catalogRows);

      const result = await loadServiceCatalog();

      expect(result).toEqual(catalogRows);
      expect(mockSelect).toHaveBeenCalledOnce();
      // Verify query filters by is_available = 1
      const sql = mockSelect.mock.calls[0][0] as string;
      expect(sql).toContain('service_catalog');
      expect(sql).toContain('is_available');
    });

    it('should return empty array on DB error', async () => {
      mockSelect.mockRejectedValueOnce(new Error('DB crashed'));

      const result = await loadServiceCatalog();

      expect(result).toEqual([]);
    });

    it('should return empty array when table is empty', async () => {
      mockSelect.mockResolvedValueOnce([]);

      const result = await loadServiceCatalog();

      expect(result).toEqual([]);
    });
  });

  // =====================================================================
  // loadConnectionCache
  // =====================================================================
  describe('loadConnectionCache', () => {
    it('should return all rows from connection_cache', async () => {
      const rows = [
        { slug: 'gmail', is_connected: 1, status: 'ACTIVE' },
        { slug: 'slack', is_connected: 0, status: 'UNKNOWN' },
      ];
      mockSelect.mockResolvedValueOnce(rows);

      const result = await loadConnectionCache();

      expect(result).toEqual(rows);
      expect(mockSelect).toHaveBeenCalledOnce();
      const sql = mockSelect.mock.calls[0][0] as string;
      expect(sql).toContain('connection_cache');
    });

    it('should return empty array on DB error', async () => {
      mockSelect.mockRejectedValueOnce(new Error('DB locked'));

      const result = await loadConnectionCache();

      expect(result).toEqual([]);
    });
  });

  // =====================================================================
  // loadAccountCache
  // =====================================================================
  describe('loadAccountCache', () => {
    it('should return all rows when no toolkit filter', async () => {
      const rows = [
        { id: 'ca_1', toolkit: 'gmail' },
        { id: 'ca_2', toolkit: 'slack' },
      ];
      mockSelect.mockResolvedValueOnce(rows);

      const result = await loadAccountCache();

      expect(result).toEqual(rows);
      const sql = mockSelect.mock.calls[0][0] as string;
      expect(sql).toContain('account_cache');
      // No params for unfiltered query
      expect(mockSelect.mock.calls[0]).toHaveLength(1);
    });

    it('should filter by toolkit when specified', async () => {
      const rows = [{ id: 'ca_1', toolkit: 'gmail' }];
      mockSelect.mockResolvedValueOnce(rows);

      const result = await loadAccountCache('gmail');

      expect(result).toEqual(rows);
      const sql = mockSelect.mock.calls[0][0] as string;
      expect(sql).toContain('toolkit');
      expect(mockSelect.mock.calls[0][1]).toEqual(['gmail']);
    });

    it('should return empty array on DB error', async () => {
      mockSelect.mockRejectedValueOnce(new Error('table missing'));

      const result = await loadAccountCache();

      expect(result).toEqual([]);
    });
  });

  // =====================================================================
  // getCacheAge
  // =====================================================================
  describe('getCacheAge', () => {
    it('should return null when no cache entries exist', async () => {
      mockSelect.mockResolvedValueOnce([]);

      const result = await getCacheAge();

      expect(result).toBeNull();
    });

    it('should return the most recent fetched_at timestamp', async () => {
      const rows = [
        { fetched_at: '2026-02-20T10:00:00Z' },
        { fetched_at: '2026-02-21T12:00:00Z' },
        { fetched_at: '2026-02-19T08:00:00Z' },
      ];
      mockSelect.mockResolvedValueOnce(rows);

      const result = await getCacheAge();

      expect(result).toBe('2026-02-21T12:00:00Z');
    });

    it('should return null on DB error', async () => {
      mockSelect.mockRejectedValueOnce(new Error('DB down'));

      const result = await getCacheAge();

      expect(result).toBeNull();
    });

    it('should return single timestamp when only one row', async () => {
      const rows = [{ fetched_at: '2026-02-21T00:00:00Z' }];
      mockSelect.mockResolvedValueOnce(rows);

      const result = await getCacheAge();

      expect(result).toBe('2026-02-21T00:00:00Z');
    });
  });

  // =====================================================================
  // writeConnectionCache
  // =====================================================================
  describe('writeConnectionCache', () => {
    it('should upsert each connection then delete stale rows', async () => {
      const connections = [
        makeToolkitConnection({ toolkit: 'gmail', connected: true }),
        makeToolkitConnection({ toolkit: 'slack', connected: false, status: 'INACTIVE' }),
      ];

      await writeConnectionCache(connections);

      // Individual upserts (no transaction): 2 UPSERTs + 1 DELETE stale
      expect(mockExecute).toHaveBeenCalledTimes(3);
      const calls = mockExecute.mock.calls;

      // Verify UPSERTs (INSERT ... ON CONFLICT)
      expect((calls[0][0] as string)).toContain('INSERT');
      expect((calls[1][0] as string)).toContain('INSERT');

      // Verify DELETE stale rows
      expect((calls[2][0] as string)).toContain('DELETE');
      expect((calls[2][0] as string)).toContain('connection_cache');
    });

    it('should map connected boolean to 0/1 integer', async () => {
      const connections = [
        makeToolkitConnection({ toolkit: 'gmail', connected: true }),
        makeToolkitConnection({ toolkit: 'slack', connected: false }),
      ];

      await writeConnectionCache(connections);

      // UPSERT calls are at index 0 and 1 (no transaction wrapping)
      const gmailParams = mockExecute.mock.calls[0][1] as unknown[];
      const slackParams = mockExecute.mock.calls[1][1] as unknown[];

      // is_connected is the second param (after slug)
      expect(gmailParams[1]).toBe(1);  // connected: true -> 1
      expect(slackParams[1]).toBe(0);  // connected: false -> 0

      // No booleans in any UPSERT params
      for (const call of mockExecute.mock.calls) {
        const params = call[1] as unknown[] | undefined;
        if (params) {
          params.forEach((p: unknown) => {
            expect(typeof p).not.toBe('boolean');
          });
        }
      }
    });

    it('should handle empty connections array (clear all)', async () => {
      await writeConnectionCache([]);

      // Empty array: single DELETE FROM connection_cache (no upserts)
      expect(mockExecute).toHaveBeenCalledTimes(1);
      const sql = mockExecute.mock.calls[0][0] as string;
      expect(sql).toContain('DELETE');
    });

    it('should include fetchedAt timestamp', async () => {
      const connections = [makeToolkitConnection()];

      await writeConnectionCache(connections);

      // UPSERT call is at index 0
      const params = mockExecute.mock.calls[0][1] as unknown[];
      const isoTimestamp = params.find(
        (p: unknown) => typeof p === 'string' && /\d{4}-\d{2}-\d{2}T/.test(p as string)
      );
      expect(isoTimestamp).toBeTruthy();
    });

    it('should store rawJson as JSON string', async () => {
      const conn = makeToolkitConnection({ toolkit: 'github' });

      await writeConnectionCache([conn]);

      // UPSERT call is at index 0
      const params = mockExecute.mock.calls[0][1] as unknown[];
      const jsonParam = params.find(
        (p: unknown) => typeof p === 'string' && (p as string).includes('"github"')
      );
      expect(jsonParam).toBeTruthy();
      expect(() => JSON.parse(jsonParam as string)).not.toThrow();
    });

    it('should not throw on DB error (logs warning instead)', async () => {
      mockExecute.mockRejectedValueOnce(new Error('disk full'));

      await expect(writeConnectionCache([makeToolkitConnection()])).resolves.not.toThrow();
    });

    it('should handle null accountAlias', async () => {
      const conn = makeToolkitConnection({ accountAlias: undefined });

      await writeConnectionCache([conn]);

      // UPSERT call at index 0
      const params = mockExecute.mock.calls[0][1] as unknown[];
      // accountAlias is the 4th param (slug, is_connected, status, accountAlias)
      expect(params[3]).toBeNull();
    });
  });

  // =====================================================================
  // writeAccountCache
  // =====================================================================
  describe('writeAccountCache', () => {
    it('should upsert each account then delete stale rows', async () => {
      const accounts = [
        makeAccountInfo({ id: 'ca_1', toolkit: 'gmail' }),
        makeAccountInfo({ id: 'ca_2', toolkit: 'slack' }),
      ];

      await writeAccountCache(accounts);

      // Individual upserts (no transaction): 2 UPSERTs + 1 DELETE stale
      expect(mockExecute).toHaveBeenCalledTimes(3);
      const calls = mockExecute.mock.calls;

      expect((calls[0][0] as string)).toContain('INSERT');
      expect((calls[1][0] as string)).toContain('INSERT');
      expect((calls[2][0] as string)).toContain('DELETE');
      expect((calls[2][0] as string)).toContain('account_cache');
    });

    it('should map isDisabled boolean to 0/1 integer', async () => {
      const accounts = [
        makeAccountInfo({ id: 'ca_1', isDisabled: true }),
        makeAccountInfo({ id: 'ca_2', isDisabled: false }),
      ];

      await writeAccountCache(accounts);

      // UPSERT calls at index 0 and 1 (no transaction wrapping)
      for (const call of [mockExecute.mock.calls[0], mockExecute.mock.calls[1]]) {
        const params = call[1] as unknown[];
        if (params) {
          params.forEach((p: unknown) => {
            expect(typeof p).not.toBe('boolean');
          });
        }
      }
    });

    it('should handle empty accounts array (clear all)', async () => {
      await writeAccountCache([]);

      // Empty array: single DELETE FROM account_cache (no upserts)
      expect(mockExecute).toHaveBeenCalledTimes(1);
      const sql = mockExecute.mock.calls[0][0] as string;
      expect(sql).toContain('DELETE');
    });

    it('should include all account fields in insert', async () => {
      const account = makeAccountInfo({
        id: 'ca_test',
        toolkit: 'notion',
        status: 'EXPIRED',
        statusReason: 'Token expired',
        isDisabled: false,
        accountAlias: 'workspace-1',
      });

      await writeAccountCache([account]);

      // UPSERT call at index 0
      const params = mockExecute.mock.calls[0][1] as unknown[];
      expect(params).toContain('ca_test');
      expect(params).toContain('notion');
      expect(params).toContain('EXPIRED');
      expect(params).toContain('Token expired');
      expect(params).toContain('workspace-1');
    });

    it('should handle null fields gracefully', async () => {
      const account = makeAccountInfo({
        statusReason: null,
        accountAlias: null,
      });

      await writeAccountCache([account]);

      // UPSERT call at index 0
      const params = mockExecute.mock.calls[0][1] as unknown[];
      // Should contain null values for optional fields
      const nullCount = params.filter((p: unknown) => p === null).length;
      expect(nullCount).toBeGreaterThanOrEqual(1); // statusReason, accountAlias
    });

    it('should not throw on DB error (logs warning instead)', async () => {
      mockExecute.mockRejectedValueOnce(new Error('constraint violation'));

      await expect(writeAccountCache([makeAccountInfo()])).resolves.not.toThrow();
    });
  });

  // =====================================================================
  // updateCatalogEntry
  // =====================================================================
  describe('updateCatalogEntry', () => {
    it('should update specified fields for a slug', async () => {
      await updateCatalogEntry('gmail', { displayName: 'Google Mail' });

      expect(mockExecute).toHaveBeenCalledOnce();
      const sql = mockExecute.mock.calls[0][0] as string;
      expect(sql).toContain('UPDATE');
      expect(sql).toContain('service_catalog');
      expect(sql).toContain('display_name');
      expect(sql).toContain('updated_at');
    });

    it('should include updatedAt timestamp', async () => {
      await updateCatalogEntry('slack', { isAvailable: 0 });

      const sql = mockExecute.mock.calls[0][0] as string;
      expect(sql).toContain('updated_at');

      const params = mockExecute.mock.calls[0][1] as unknown[];
      // Last two params should be ISO timestamp (updated_at) and slug (WHERE)
      const timestamp = params[params.length - 2];
      expect(typeof timestamp).toBe('string');
      expect((timestamp as string)).toMatch(/\d{4}-\d{2}-\d{2}T/);
    });

    it('should not throw on DB error', async () => {
      mockExecute.mockRejectedValueOnce(new Error('no such table'));

      await expect(
        updateCatalogEntry('gmail', { displayName: 'Gmail' })
      ).resolves.not.toThrow();
    });

    it('should handle multiple field updates', async () => {
      await updateCatalogEntry('github', {
        displayName: 'GitHub',
        category: 'development',
        sortOrder: 5,
      });

      expect(mockExecute).toHaveBeenCalledOnce();
      const sql = mockExecute.mock.calls[0][0] as string;
      expect(sql).toContain('display_name');
      expect(sql).toContain('category');
      expect(sql).toContain('sort_order');
    });

    it('should be a no-op with empty updates', async () => {
      await updateCatalogEntry('gmail', {});

      expect(mockExecute).not.toHaveBeenCalled();
    });
  });

  // =====================================================================
  // upsertCatalog
  // =====================================================================
  describe('upsertCatalog', () => {
    it('should batch all entries into a single INSERT call', async () => {
      const entries = [
        {
          slug: 'gmail',
          displayName: 'Gmail',
          fallbackIcon: 'lucide:mail',
          category: 'communication',
          authType: 'OAUTH2',
        },
        {
          slug: 'slack',
          displayName: 'Slack',
          fallbackIcon: 'lucide:message-square',
          category: 'communication',
          authType: 'OAUTH2',
        },
      ];

      await upsertCatalog(entries);

      // Batched: exactly 1 call for any number of entries
      expect(mockExecute).toHaveBeenCalledTimes(1);
      const sql = mockExecute.mock.calls[0][0] as string;
      expect(sql).toContain('INSERT');
      expect(sql).toContain('service_catalog');
      expect(sql).toContain('ON CONFLICT');
      // 2 entries × 13 params = 26
      const params = mockExecute.mock.calls[0][1] as unknown[];
      expect(params).toHaveLength(26);
    });

    it('should NOT update isAvailable on conflict (preserves admin toggle)', async () => {
      const entries = [{
        slug: 'gmail',
        displayName: 'Gmail',
        fallbackIcon: 'lucide:mail',
        category: 'communication',
        authType: 'OAUTH2',
        isAvailable: 1,
      }];

      await upsertCatalog(entries);

      const sql = mockExecute.mock.calls[0][0] as string;
      // The ON CONFLICT SET clause should NOT include is_available
      const onConflictPart = sql.split('ON CONFLICT')[1];
      expect(onConflictPart).not.toContain('is_available');
    });

    it('should use defaults for optional fields', async () => {
      const entries = [{
        slug: 'custom',
        displayName: 'Custom Service',
        fallbackIcon: 'lucide:plug',
        category: 'other',
        authType: 'API_KEY',
      }];

      await upsertCatalog(entries);

      const params = mockExecute.mock.calls[0][1] as unknown[];
      // Should include default values: isAvailable=1, sortOrder=100, catalogVersion=1
      expect(params).toContain(1);    // isAvailable default
      expect(params).toContain(100);  // sortOrder default
    });

    it('should handle empty entries array (no-op)', async () => {
      await upsertCatalog([]);

      expect(mockExecute).not.toHaveBeenCalled();
    });

    it('should not throw on DB error', async () => {
      mockExecute.mockRejectedValueOnce(new Error('unique constraint'));

      await expect(upsertCatalog([{
        slug: 'x',
        displayName: 'X',
        fallbackIcon: 'lucide:x',
        category: 'other',
        authType: 'OAUTH2',
      }])).resolves.not.toThrow();
    });

    it('should include timestamps for new entries', async () => {
      const entries = [{
        slug: 'test',
        displayName: 'Test',
        fallbackIcon: 'lucide:test',
        category: 'test',
        authType: 'OAUTH2',
      }];

      await upsertCatalog(entries);

      const params = mockExecute.mock.calls[0][1] as unknown[];
      // Should contain 2 ISO timestamps (createdAt + updatedAt)
      const timestamps = (params as string[]).filter(
        (p) => typeof p === 'string' && /\d{4}-\d{2}-\d{2}T/.test(p)
      );
      expect(timestamps.length).toBeGreaterThanOrEqual(2);
    });
  });

  // =====================================================================
  // deleteAccountFromCache
  // =====================================================================
  describe('deleteAccountFromCache', () => {
    it('should delete by account ID', async () => {
      await deleteAccountFromCache('ca_abc123');

      expect(mockExecute).toHaveBeenCalledOnce();
      const sql = mockExecute.mock.calls[0][0] as string;
      expect(sql).toContain('DELETE');
      expect(sql).toContain('account_cache');
      expect(mockExecute.mock.calls[0][1]).toEqual(['ca_abc123']);
    });

    it('should not throw on DB error', async () => {
      mockExecute.mockRejectedValueOnce(new Error('locked'));

      await expect(deleteAccountFromCache('ca_abc123')).resolves.not.toThrow();
    });
  });

  // =====================================================================
  // updateAccountInCache
  // =====================================================================
  describe('updateAccountInCache', () => {
    it('should update isDisabled to 1 when true', async () => {
      await updateAccountInCache('ca_abc123', true);

      expect(mockExecute).toHaveBeenCalledOnce();
      const sql = mockExecute.mock.calls[0][0] as string;
      expect(sql).toContain('UPDATE');
      expect(sql).toContain('account_cache');
      expect(sql).toContain('is_disabled');
      const params = mockExecute.mock.calls[0][1] as unknown[];
      expect(params[0]).toBe(1);        // isDisabled = true -> 1
      expect(params[1]).toBe('ca_abc123');
    });

    it('should update isDisabled to 0 when false', async () => {
      await updateAccountInCache('ca_xyz789', false);

      const params = mockExecute.mock.calls[0][1] as unknown[];
      expect(params[0]).toBe(0);        // isDisabled = false -> 0
      expect(params[1]).toBe('ca_xyz789');
    });

    it('should not throw on DB error', async () => {
      mockExecute.mockRejectedValueOnce(new Error('no such row'));

      await expect(updateAccountInCache('ca_abc123', true)).resolves.not.toThrow();
    });
  });

  // =====================================================================
  // Ordering: UPSERTs before stale cleanup
  // =====================================================================
  describe('Upsert-then-cleanup ordering', () => {
    it('writeConnectionCache should UPSERT before DELETE stale', async () => {
      const connections = [makeToolkitConnection()];

      await writeConnectionCache(connections);

      const calls = mockExecute.mock.calls;
      const insertIndex = calls.findIndex((c: unknown[]) => (c[0] as string).includes('INSERT'));
      const deleteIndex = calls.findIndex((c: unknown[]) => (c[0] as string).includes('DELETE'));

      expect(insertIndex).toBeGreaterThanOrEqual(0);
      expect(deleteIndex).toBeGreaterThan(insertIndex);
    });

    it('writeAccountCache should UPSERT before DELETE stale', async () => {
      const accounts = [makeAccountInfo()];

      await writeAccountCache(accounts);

      const calls = mockExecute.mock.calls;
      const insertIndex = calls.findIndex((c: unknown[]) => (c[0] as string).includes('INSERT'));
      const deleteIndex = calls.findIndex((c: unknown[]) => (c[0] as string).includes('DELETE'));

      expect(insertIndex).toBeGreaterThanOrEqual(0);
      expect(deleteIndex).toBeGreaterThan(insertIndex);
    });
  });
});
