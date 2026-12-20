/**
 * Shared mcp_tool_permissions fixture factory (4×2 matrix: block/allow/ask/null × Pi/Claude)
 *
 * Created for F-001 (WFS-f001-pi-permissions-sandbox-floor) — IMPL-002.
 * Consumed by IMPL-007 (pi-permission-middleware-db.spec.ts + can-use-tool-permissions.spec.ts).
 *
 * Schema MUST match production migration at src-tauri/src/db/mod.rs:173-185:
 *   CREATE TABLE mcp_tool_permissions (
 *     id INTEGER PRIMARY KEY AUTOINCREMENT,
 *     server_name TEXT NOT NULL,
 *     tool_name TEXT NOT NULL,
 *     permission TEXT NOT NULL DEFAULT 'ask' CHECK (permission IN ('allow', 'ask', 'block')),
 *     project_path TEXT NOT NULL DEFAULT '__global__',
 *     created_at TEXT NOT NULL DEFAULT (datetime('now')),
 *     updated_at TEXT NOT NULL DEFAULT (datetime('now')),
 *     UNIQUE(server_name, tool_name, project_path)
 *   )
 *
 * Uses node:sqlite DatabaseSync (same primitive as production lookupToolPermission
 * at src-tauri/sidecar/permissions/canUseTool.mjs:86). This guarantees the fixture
 * exercises the same driver code path as production.
 *
 * Engine-agnostic: lives at tests/fixtures/ (not tests/unit/sidecar/) because
 * both Pi and Claude code paths read from the same DB.
 */

import { existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

const _require = createRequire(import.meta.url);

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type PermissionValue = 'allow' | 'ask' | 'block';

/**
 * One row in the 4-state permission matrix. The `null` case is represented by
 * `permission: null` AND the row NOT being inserted — see seed loop below.
 */
export interface PermissionMatrixEntry {
  /** The permission state under test (null = no row exists). */
  readonly permission: PermissionValue | null;
  /** MCP server name. Same across all matrix rows for isolation. */
  readonly serverName: string;
  /** MCP tool name. Unique per matrix row. */
  readonly toolName: string;
  /** Convenience: the fully-qualified MCP tool name `mcp__<server>__<tool>`. */
  readonly fullName: string;
}

export interface PermissionsFixture {
  /** Absolute path to the temp SQLite DB file. Set as ORION_DB_PATH by withPermissionsDb. */
  readonly dbPath: string;
  /** Remove the temp DB file. Idempotent — safe to call multiple times. */
  readonly cleanup: () => void;
}

// ---------------------------------------------------------------------------
// Matrix definition (4 entries: 3 seeded rows + 1 missing-row case)
// ---------------------------------------------------------------------------

const TEST_SERVER = 'test-server-A';

/**
 * Readonly 4-entry matrix for describe.each consumption. Three rows are seeded
 * into the DB; the `null` entry has NO matching row so production code falls
 * through to the "no row found" path.
 *
 * The Pi/Claude dimension of the 4×2 matrix is supplied by the CONSUMING test
 * via `describe.each([['pi'], ['claude']])` — see IMPL-007. The DB content is
 * identical for both engines.
 */
export const PERMISSION_MATRIX: readonly PermissionMatrixEntry[] = Object.freeze([
  {
    permission: 'block',
    serverName: TEST_SERVER,
    toolName: 'tool-block',
    fullName: `mcp__${TEST_SERVER}__tool-block`,
  },
  {
    permission: 'allow',
    serverName: TEST_SERVER,
    toolName: 'tool-allow',
    fullName: `mcp__${TEST_SERVER}__tool-allow`,
  },
  {
    permission: 'ask',
    serverName: TEST_SERVER,
    toolName: 'tool-ask',
    fullName: `mcp__${TEST_SERVER}__tool-ask`,
  },
  {
    permission: null,
    serverName: TEST_SERVER,
    toolName: 'tool-null',
    fullName: `mcp__${TEST_SERVER}__tool-null`,
  },
]);

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/**
 * Create a fresh temp SQLite DB seeded with the 3 non-null permission rows.
 *
 * Each invocation gets a unique path under os.tmpdir() (crypto.randomUUID),
 * so parallel test runs do not collide. The `tool-null` entry from
 * PERMISSION_MATRIX is intentionally NOT inserted — tests verify the
 * missing-row fallback path via that entry.
 *
 * Does NOT mutate process.env. Use `withPermissionsDb` if you want
 * scoped ORION_DB_PATH plumbing with auto-restore.
 */
export function createPermissionsFixture(): PermissionsFixture {
  const dbPath = join(tmpdir(), `orion-test-mcp-perms-${randomUUID()}.db`);

  const { DatabaseSync } = _require('node:sqlite') as {
    DatabaseSync: new (path: string, opts?: { readOnly?: boolean }) => {
      exec: (sql: string) => void;
      prepare: (sql: string) => { run: (...args: unknown[]) => void };
      close: () => void;
    };
  };

  const db = new DatabaseSync(dbPath);
  try {
    // Schema mirrors production migration at src-tauri/src/db/mod.rs:173-185.
    db.exec(`
      CREATE TABLE IF NOT EXISTS mcp_tool_permissions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        server_name TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        permission TEXT NOT NULL DEFAULT 'ask' CHECK (permission IN ('allow', 'ask', 'block')),
        project_path TEXT NOT NULL DEFAULT '__global__',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(server_name, tool_name, project_path)
      )
    `);

    const insert = db.prepare(
      `INSERT INTO mcp_tool_permissions (server_name, tool_name, project_path, permission)
       VALUES (?, ?, ?, ?)`
    );

    for (const entry of PERMISSION_MATRIX) {
      // The null-permission entry is intentionally NOT inserted — production
      // code reads "no row" as "no user preference set" and falls through.
      if (entry.permission === null) continue;
      insert.run(entry.serverName, entry.toolName, '__global__', entry.permission);
    }
  } finally {
    db.close();
  }

  let removed = false;
  const cleanup = () => {
    if (removed) return;
    removed = true;
    try {
      if (existsSync(dbPath)) {
        rmSync(dbPath, { force: true });
      }
    } catch {
      // Best-effort — leaving a stray temp DB is preferable to crashing a test.
    }
  };

  return { dbPath, cleanup };
}

// ---------------------------------------------------------------------------
// Scoped helper (sets process.env.ORION_DB_PATH for the duration of `fn`)
// ---------------------------------------------------------------------------

/**
 * Run `fn` with a fresh PermissionsFixture and `process.env.ORION_DB_PATH`
 * pointed at it. Restores the prior env var (or unset state) and cleans up
 * the temp DB even if `fn` throws.
 *
 * Usage:
 *   await withPermissionsDb(async (fixture) => {
 *     // fixture.dbPath is set as ORION_DB_PATH for this scope
 *     const result = lookupToolPermission('test-server-A', 'tool-block');
 *     expect(result).toBe('block');
 *   });
 */
export async function withPermissionsDb<T>(
  fn: (fixture: PermissionsFixture) => Promise<T> | T
): Promise<T> {
  const prior = process.env.ORION_DB_PATH;
  const priorWasSet = Object.prototype.hasOwnProperty.call(process.env, 'ORION_DB_PATH');

  const fixture = createPermissionsFixture();
  process.env.ORION_DB_PATH = fixture.dbPath;

  try {
    return await fn(fixture);
  } finally {
    if (priorWasSet) {
      process.env.ORION_DB_PATH = prior;
    } else {
      delete process.env.ORION_DB_PATH;
    }
    fixture.cleanup();
  }
}
