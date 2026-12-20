/**
 * Tests for Phase 2: Improved error messages when users pass --type inbox or
 * --type archive to entity commands.
 *
 * Validates that:
 * - para-db.mjs listEntities() gives a hint for inbox/archive types
 * - para-entity.mjs createEntity() gives a hint for inbox/archive types
 * - para/operations.mjs createEntity() gives a hint for inbox/archive types
 *
 * Uses an in-memory SQLite database (node:sqlite DatabaseSync).
 */
import { describe, it, expect, beforeEach, afterEach, beforeAll } from 'vitest';
import { createRequire } from 'module';
import { mkdirSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

const _require = createRequire(import.meta.url);
const { DatabaseSync } = _require('node:sqlite');

// Dynamic imports of .mjs modules
let paraDb: any;
let paraEntity: any;
let operations: any;

beforeAll(async () => {
  paraDb = await import('../../../../src-tauri/sidecar/cli/lib/para-db.mjs');
  paraEntity = await import('../../../../src-tauri/sidecar/cli/lib/para-entity.mjs');
  operations = await import('../../../../src-tauri/sidecar/para/operations.mjs');
});

// ---------------------------------------------------------------------------
// Schema setup (minimal — we only need to trigger errors, not query)
// ---------------------------------------------------------------------------

const CREATE_PARA_PROJECTS = `
  CREATE TABLE IF NOT EXISTS para_projects (
    id TEXT PRIMARY KEY, name TEXT, status TEXT DEFAULT 'active',
    path TEXT, description TEXT, metadata TEXT, created_at TEXT, updated_at TEXT,
    kind TEXT, priority TEXT, deadline TEXT, area_id TEXT, owner TEXT, goal TEXT,
    start_date TEXT, estimated_completion TEXT, progress INTEGER, tags TEXT,
    heartbeat_cadence TEXT
  )
`;

function createTestDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(CREATE_PARA_PROJECTS);
  return db;
}

// ---------------------------------------------------------------------------
// para-db.mjs — listEntities error hints
// ---------------------------------------------------------------------------

describe('para-db.mjs — listEntities error hints', () => {
  let db: any;

  beforeEach(() => {
    db = createTestDb();
  });
  afterEach(() => {
    db.close();
  });

  it('throws with inbox hint when type is "inbox"', () => {
    expect(() => paraDb.listEntities(db, { type: 'inbox' })).toThrow(
      /Invalid entity type.*inbox/
    );
    expect(() => paraDb.listEntities(db, { type: 'inbox' })).toThrow(
      /list-inbox/
    );
  });

  it('throws with archive hint when type is "archive"', () => {
    expect(() => paraDb.listEntities(db, { type: 'archive' })).toThrow(
      /Invalid entity type.*archive/
    );
    expect(() => paraDb.listEntities(db, { type: 'archive' })).toThrow(
      /--status archived/
    );
  });

  it('throws generic error for unknown types (no hint)', () => {
    const call = () => paraDb.listEntities(db, { type: 'banana' });
    expect(call).toThrow(/Invalid entity type.*banana/);
    // Guard: verify the throw actually happened before checking hint absence
    let caught = false;
    try { call(); } catch (e: any) {
      caught = true;
      expect(e.message).not.toContain('Hint');
      expect(e.message).not.toContain('list-inbox');
      expect(e.message).not.toContain('--status archived');
    }
    expect(caught).toBe(true);
  });

  it('still works for valid types (project, area, resource)', () => {
    // project should not throw
    expect(() => paraDb.listEntities(db, { type: 'project' })).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// para-entity.mjs — createEntity error hints
// ---------------------------------------------------------------------------

describe('para-entity.mjs — createEntity error hints', () => {
  let db: any;
  let tmpDir: string;

  beforeEach(() => {
    db = createTestDb();
    tmpDir = join(tmpdir(), `para-error-hints-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
  });
  afterEach(() => {
    db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('throws with inbox hint when type is "inbox"', () => {
    expect(() =>
      paraEntity.createEntity(db, {
        type: 'inbox',
        name: 'Test',
        vaultRoot: tmpDir,
      })
    ).toThrow(/Invalid entity type.*inbox/);
    expect(() =>
      paraEntity.createEntity(db, {
        type: 'inbox',
        name: 'Test',
        vaultRoot: tmpDir,
      })
    ).toThrow(/Hint:.*add-to-inbox/i);
  });

  it('throws with archive hint when type is "archive"', () => {
    expect(() =>
      paraEntity.createEntity(db, {
        type: 'archive',
        name: 'Test',
        vaultRoot: tmpDir,
      })
    ).toThrow(/Invalid entity type.*archive/);
    expect(() =>
      paraEntity.createEntity(db, {
        type: 'archive',
        name: 'Test',
        vaultRoot: tmpDir,
      })
    ).toThrow(/Hint:.*archive-entity/i);
  });

  it('throws generic error for unknown types (no hint)', () => {
    const call = () => paraEntity.createEntity(db, {
      type: 'banana',
      name: 'Test',
      vaultRoot: tmpDir,
    });
    expect(call).toThrow(/Invalid entity type.*banana/);
    let caught = false;
    try { call(); } catch (e: any) {
      caught = true;
      expect(e.message).not.toContain('Hint');
      expect(e.message).not.toContain('add-to-inbox');
      expect(e.message).not.toContain('archive-entity');
    }
    expect(caught).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// para/operations.mjs — createEntity error hints
// ---------------------------------------------------------------------------

describe('para/operations.mjs — createEntity error hints', () => {
  const mockInvoke = async () => ({});
  const mockLog = () => {};

  it('throws with inbox hint when type is "inbox"', async () => {
    await expect(
      operations.createEntity(mockInvoke, mockLog, {
        type: 'inbox',
        name: 'Test',
      })
    ).rejects.toThrow(/Invalid entity type.*inbox/);
    await expect(
      operations.createEntity(mockInvoke, mockLog, {
        type: 'inbox',
        name: 'Test',
      })
    ).rejects.toThrow(/Hint:.*add-to-inbox/i);
  });

  it('throws with archive hint when type is "archive"', async () => {
    await expect(
      operations.createEntity(mockInvoke, mockLog, {
        type: 'archive',
        name: 'Test',
      })
    ).rejects.toThrow(/Invalid entity type.*archive/);
    await expect(
      operations.createEntity(mockInvoke, mockLog, {
        type: 'archive',
        name: 'Test',
      })
    ).rejects.toThrow(/Hint:.*archive-entity/i);
  });

  it('throws generic error for unknown types (no hint)', async () => {
    await expect(
      operations.createEntity(mockInvoke, mockLog, {
        type: 'banana',
        name: 'Test',
      })
    ).rejects.toThrow(/Invalid entity type.*banana/);
    let caught = false;
    try {
      await operations.createEntity(mockInvoke, mockLog, {
        type: 'banana',
        name: 'Test',
      });
    } catch (e: any) {
      caught = true;
      expect(e.message).not.toContain('Hint');
      expect(e.message).not.toContain('add-to-inbox');
      expect(e.message).not.toContain('archive-entity');
    }
    expect(caught).toBe(true);
  });
});
