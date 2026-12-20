/**
 * Smoke test for the mcp-permissions fixture factory (IMPL-002).
 *
 * Verifies:
 *   - Schema matches production (4 rows expected: 3 seeded + 1 missing)
 *   - Each invocation gets its own temp DB
 *   - cleanup() removes the file and is idempotent
 *   - withPermissionsDb restores prior ORION_DB_PATH even on throw
 *   - PERMISSION_MATRIX has exactly 4 entries (block/allow/ask/null)
 *
 * No Vitest project's `include` in vitest.config.ts matches tests/fixtures/,
 * so this spec does not run (see tests/README.md "Specs no project runs").
 */

import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

import {
  PERMISSION_MATRIX,
  createPermissionsFixture,
  withPermissionsDb,
} from './mcp-permissions';

const _require = createRequire(import.meta.url);

interface PermissionRow {
  server_name: string;
  tool_name: string;
  project_path: string;
  permission: string;
}

interface DatabaseSyncInstance {
  prepare: (sql: string) => {
    get: (...args: unknown[]) => PermissionRow | undefined;
    all: (...args: unknown[]) => PermissionRow[];
  };
  close: () => void;
}

function openDb(path: string): DatabaseSyncInstance {
  const { DatabaseSync } = _require('node:sqlite') as {
    DatabaseSync: new (p: string, opts?: { readOnly?: boolean }) => DatabaseSyncInstance;
  };
  return new DatabaseSync(path, { readOnly: true });
}

describe('mcp-permissions fixture factory', () => {
  describe('PERMISSION_MATRIX', () => {
    it('has exactly 4 entries (block/allow/ask/null)', () => {
      expect(PERMISSION_MATRIX).toHaveLength(4);
    });

    it('covers every permission state exactly once', () => {
      const states = new Set(PERMISSION_MATRIX.map((e) => e.permission));
      expect(states.size).toBe(4);
      expect(states.has('block')).toBe(true);
      expect(states.has('allow')).toBe(true);
      expect(states.has('ask')).toBe(true);
      expect(states.has(null)).toBe(true);
    });

    it('exposes fullName matching mcp__<server>__<tool>', () => {
      for (const entry of PERMISSION_MATRIX) {
        expect(entry.fullName).toBe(`mcp__${entry.serverName}__${entry.toolName}`);
      }
    });
  });

  describe('createPermissionsFixture', () => {
    it('seeds 3 rows (block + allow + ask) and leaves the null tool unseeded', () => {
      const fixture = createPermissionsFixture();
      try {
        const db = openDb(fixture.dbPath);
        try {
          const all = db.prepare('SELECT * FROM mcp_tool_permissions ORDER BY permission').all();
          expect(all).toHaveLength(3);

          const blockRow = db
            .prepare(
              'SELECT permission FROM mcp_tool_permissions WHERE server_name = ? AND tool_name = ? AND project_path = ?'
            )
            .get('test-server-A', 'tool-block', '__global__');
          expect(blockRow?.permission).toBe('block');

          const nullRow = db
            .prepare(
              'SELECT permission FROM mcp_tool_permissions WHERE server_name = ? AND tool_name = ? AND project_path = ?'
            )
            .get('test-server-A', 'tool-null', '__global__');
          expect(nullRow).toBeUndefined();
        } finally {
          db.close();
        }
      } finally {
        fixture.cleanup();
      }
    });

    it('produces a unique dbPath per invocation', () => {
      const a = createPermissionsFixture();
      const b = createPermissionsFixture();
      try {
        expect(a.dbPath).not.toBe(b.dbPath);
        expect(existsSync(a.dbPath)).toBe(true);
        expect(existsSync(b.dbPath)).toBe(true);
      } finally {
        a.cleanup();
        b.cleanup();
      }
    });

    it('cleanup() removes the file and is idempotent', () => {
      const fixture = createPermissionsFixture();
      expect(existsSync(fixture.dbPath)).toBe(true);

      fixture.cleanup();
      expect(existsSync(fixture.dbPath)).toBe(false);

      // Second call must not throw
      expect(() => fixture.cleanup()).not.toThrow();
    });
  });

  describe('withPermissionsDb', () => {
    it('sets ORION_DB_PATH for the scope and restores afterward', async () => {
      const prior = process.env.ORION_DB_PATH;
      delete process.env.ORION_DB_PATH;

      let capturedPath: string | undefined;
      await withPermissionsDb(async (fixture) => {
        expect(process.env.ORION_DB_PATH).toBe(fixture.dbPath);
        capturedPath = fixture.dbPath;
      });

      expect(process.env.ORION_DB_PATH).toBeUndefined();
      expect(capturedPath).toBeDefined();
      expect(existsSync(capturedPath!)).toBe(false);

      if (prior !== undefined) process.env.ORION_DB_PATH = prior;
    });

    it('restores prior ORION_DB_PATH value', async () => {
      const prior = process.env.ORION_DB_PATH;
      process.env.ORION_DB_PATH = '/sentinel/path/before.db';

      await withPermissionsDb(async (fixture) => {
        expect(process.env.ORION_DB_PATH).toBe(fixture.dbPath);
      });

      expect(process.env.ORION_DB_PATH).toBe('/sentinel/path/before.db');

      if (prior !== undefined) {
        process.env.ORION_DB_PATH = prior;
      } else {
        delete process.env.ORION_DB_PATH;
      }
    });

    it('restores env and cleans up even when the callback throws', async () => {
      const prior = process.env.ORION_DB_PATH;
      delete process.env.ORION_DB_PATH;

      let capturedPath: string | undefined;
      await expect(
        withPermissionsDb(async (fixture) => {
          capturedPath = fixture.dbPath;
          throw new Error('boom');
        })
      ).rejects.toThrow('boom');

      expect(process.env.ORION_DB_PATH).toBeUndefined();
      expect(capturedPath).toBeDefined();
      expect(existsSync(capturedPath!)).toBe(false);

      if (prior !== undefined) process.env.ORION_DB_PATH = prior;
    });
  });
});
