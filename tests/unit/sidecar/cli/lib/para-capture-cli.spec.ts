/**
 * Tests for cli/lib/para-capture.mjs
 *
 * Validates PARA capture and context CLI operations:
 * - captureDecision (FS-only)
 * - captureContact (FS + DB)
 * - learnPreference (FS + DB)
 * - updateContext (FS-only)
 * - fileToEntity (FS-only, with security checks)
 *
 * Uses real temp directories and in-memory SQLite — NO vi.mock() for .mjs modules
 * (ESM mocking lesson: vi.mock() does NOT reliably intercept `import` in .mjs files).
 */
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import { createRequire } from 'module';
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomBytes } from 'crypto';

const _require = createRequire(import.meta.url);
const { DatabaseSync } = _require('node:sqlite');

// ---------------------------------------------------------------------------
// Module under test — dynamic import of .mjs
// ---------------------------------------------------------------------------

let mod: any;

beforeAll(async () => {
  mod = await import('../../../../../src-tauri/sidecar/cli/lib/para-capture.mjs');
});

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

/** Create a unique temp directory for each test */
function createTempVault(): string {
  const id = randomBytes(8).toString('hex');
  const vaultRoot = join(tmpdir(), `para-capture-test-${id}`);
  mkdirSync(join(vaultRoot, 'Projects', 'my-project'), { recursive: true });
  mkdirSync(join(vaultRoot, 'Areas', 'my-area'), { recursive: true });
  mkdirSync(join(vaultRoot, 'Resources'), { recursive: true });
  return vaultRoot;
}

/** Create an in-memory SQLite DB with required tables */
function createDb(): any {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE IF NOT EXISTS para_contacts (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'person',
      email TEXT,
      relationship TEXT,
      path TEXT NOT NULL,
      metadata TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      file_mtime INTEGER,
      synced_at TEXT
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS memory_chunks (
      id TEXT PRIMARY KEY,
      entity_id TEXT,
      entity_type TEXT,
      source TEXT NOT NULL DEFAULT 'memory',
      path TEXT,
      start_line INTEGER NOT NULL DEFAULT 0,
      end_line INTEGER NOT NULL DEFAULT 0,
      text TEXT NOT NULL,
      embedding_json TEXT,
      model TEXT NOT NULL DEFAULT 'multilingual-e5-small',
      hash TEXT NOT NULL,
      memory_type TEXT,
      tags TEXT,
      conversation_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);
  return db;
}

// ---------------------------------------------------------------------------
// Shared state
// ---------------------------------------------------------------------------

let vaultRoot: string;
let db: any;

beforeEach(() => {
  vaultRoot = createTempVault();
  db = createDb();
});

afterEach(() => {
  try {
    db.close();
  } catch {
    // already closed
  }
  try {
    rmSync(vaultRoot, { recursive: true, force: true });
  } catch {
    // best effort cleanup
  }
});

// ============================================================================
// captureDecision
// ============================================================================

describe('captureDecision', () => {
  it('creates a decision markdown file in Resources/decisions/', () => {
    const result = mod.captureDecision({
      vaultRoot,
      topic: 'Stack Choice',
      content: 'Using Next.js for the frontend',
      context: 'Evaluating frameworks',
    });

    // Check return value
    expect(result.filename).toMatch(/^\d{4}-\d{2}-\d{2}-stack-choice\.md$/);
    expect(result.path).toContain('/Resources/decisions/');

    // Verify file was actually created
    expect(existsSync(result.path)).toBe(true);
    const content = readFileSync(result.path, 'utf-8');
    expect(content).toContain('# Stack Choice');
    expect(content).toContain('**Date:**');
    expect(content).toContain('**Context:** Evaluating frameworks');
    expect(content).toContain('Using Next.js for the frontend');
  });

  it('creates decision without context when context is omitted', () => {
    const result = mod.captureDecision({
      vaultRoot,
      topic: 'Database Pick',
      content: 'SQLite for local storage',
    });

    expect(existsSync(result.path)).toBe(true);
    const content = readFileSync(result.path, 'utf-8');
    expect(content).toContain('# Database Pick');
    expect(content).toContain('SQLite for local storage');
    expect(content).not.toContain('**Context:**');
  });

  it('throws when vaultRoot is null', () => {
    expect(() =>
      mod.captureDecision({ vaultRoot: null, topic: 'Test', content: 'test' })
    ).toThrow(/no active vault/i);
  });

  it('throws when vaultRoot is undefined', () => {
    expect(() =>
      mod.captureDecision({ vaultRoot: undefined, topic: 'Test', content: 'test' })
    ).toThrow(/no active vault/i);
  });
});

// ============================================================================
// captureContact
// ============================================================================

describe('captureContact', () => {
  it('creates a new contact YAML file and DB row', () => {
    const result = mod.captureContact(db, {
      vaultRoot,
      name: 'John Doe',
      details: { email: 'john@example.com', role: 'CTO', type: 'person' },
    });

    // Return value
    expect(result.slug).toBe('john-doe');
    expect(result.action).toBe('created');
    expect(result.path).toContain('/contacts/john-doe.yaml');

    // Verify YAML file was created
    expect(existsSync(result.path)).toBe(true);
    const content = readFileSync(result.path, 'utf-8');
    // buildContactYaml should have written a YAML file with name
    expect(content).toContain('John Doe');

    // Verify DB row was inserted
    const row = db.prepare('SELECT * FROM para_contacts WHERE name = ?').get('John Doe');
    expect(row).toBeTruthy();
    expect(row.email).toBe('john@example.com');
    expect(row.type).toBe('person');
    expect(row.path).toContain('/contacts/john-doe.yaml');
  });

  it('updates an existing contact', () => {
    // First create a contact
    const firstResult = mod.captureContact(db, {
      vaultRoot,
      name: 'Jane Smith',
      details: { email: 'jane@old.com', type: 'person' },
    });
    expect(firstResult.action).toBe('created');

    // Then update it
    const result = mod.captureContact(db, {
      vaultRoot,
      name: 'Jane Smith',
      details: { email: 'jane@new.com', type: 'person' },
    });

    expect(result.action).toBe('updated');
    expect(result.slug).toBe('jane-smith');
  });

  it('throws when vaultRoot is missing', () => {
    expect(() =>
      mod.captureContact(db, { vaultRoot: null, name: 'Test', details: {} })
    ).toThrow(/no active vault/i);
  });
});

// ============================================================================
// learnPreference
// ============================================================================

describe('learnPreference', () => {
  it('creates preferences.yaml and inserts memory_chunks row', () => {
    const result = mod.learnPreference(db, {
      vaultRoot,
      key: 'editor',
      value: 'vscode',
      context: 'User mentioned during setup',
    });

    // Return value
    expect(result.key).toBe('editor');
    expect(result.value).toBe('vscode');

    // Verify preferences.yaml was created
    const prefsPath = join(vaultRoot, 'Resources', 'preferences.yaml');
    expect(existsSync(prefsPath)).toBe(true);
    const content = readFileSync(prefsPath, 'utf-8');
    expect(content).toContain('editor');
    expect(content).toContain('vscode');

    // Verify memory_chunks row was inserted
    const row = db.prepare(
      "SELECT * FROM memory_chunks WHERE memory_type = 'USER_PREFERENCE'"
    ).get();
    expect(row).toBeTruthy();
    expect(row.text).toContain('editor');
    expect(row.text).toContain('vscode');
    expect(row.text).toContain('User mentioned during setup');
    expect(row.hash).toBeTruthy();
    expect(row.source).toBe('learning');
  });

  it('merges with existing preferences', () => {
    // Write initial preference
    mod.learnPreference(db, {
      vaultRoot,
      key: 'theme',
      value: 'dark',
    });

    // Add another preference
    mod.learnPreference(db, {
      vaultRoot,
      key: 'editor',
      value: 'vscode',
    });

    // Read the file and verify both preferences exist
    const prefsPath = join(vaultRoot, 'Resources', 'preferences.yaml');
    const content = readFileSync(prefsPath, 'utf-8');
    expect(content).toContain('theme');
    expect(content).toContain('dark');
    expect(content).toContain('editor');
    expect(content).toContain('vscode');
  });

  it('defaults context to empty string when omitted', () => {
    mod.learnPreference(db, {
      vaultRoot,
      key: 'lang',
      value: 'typescript',
    });

    const prefsPath = join(vaultRoot, 'Resources', 'preferences.yaml');
    const content = readFileSync(prefsPath, 'utf-8');
    expect(content).toContain('lang');
    expect(content).toContain('typescript');
  });

  it('throws when vaultRoot is missing', () => {
    expect(() =>
      mod.learnPreference(db, { vaultRoot: null, key: 'k', value: 'v' })
    ).toThrow(/no active vault/i);
  });
});

// ============================================================================
// updateContext
// ============================================================================

describe('updateContext', () => {
  it('appends learnings to existing CLAUDE.md', () => {
    // Create an existing CLAUDE.md
    const claudePath = join(vaultRoot, 'Projects', 'my-project', 'CLAUDE.md');
    writeFileSync(claudePath, '# my-project\n\nExisting content.\n', 'utf-8');

    const result = mod.updateContext({
      vaultRoot,
      entitySlug: 'my-project',
      learnings: 'Discovered that X works better than Y.',
    });

    // Return value
    expect(result.entitySlug).toBe('my-project');
    expect(result.path).toContain('CLAUDE.md');

    // Verify content was appended
    const content = readFileSync(result.path, 'utf-8');
    expect(content).toContain('# my-project');
    expect(content).toContain('Existing content.');
    expect(content).toContain('## Session Learnings (');
    expect(content).toContain('Discovered that X works better than Y.');
  });

  it('creates CLAUDE.md if missing', () => {
    // my-project dir exists but no CLAUDE.md
    const result = mod.updateContext({
      vaultRoot,
      entitySlug: 'my-project',
      learnings: 'Initial findings.',
    });

    expect(result.entitySlug).toBe('my-project');
    const content = readFileSync(result.path, 'utf-8');
    expect(content).toContain('# my-project');
    expect(content).toContain('## Session Learnings (');
    expect(content).toContain('Initial findings.');
  });
});

// ============================================================================
// fileToEntity
// ============================================================================

describe('fileToEntity', () => {
  it('writes a file into the entity directory', () => {
    const result = mod.fileToEntity({
      vaultRoot,
      entitySlug: 'my-project',
      filename: 'notes/research.md',
      content: '# Research Notes\n\nSome content.',
    });

    // Return value
    expect(result.path).toContain('/Projects/my-project/notes/research.md');

    // Verify file was actually created
    expect(existsSync(result.path)).toBe(true);
    const content = readFileSync(result.path, 'utf-8');
    expect(content).toBe('# Research Notes\n\nSome content.');
  });

  it('blocks path traversal via ../', () => {
    expect(() =>
      mod.fileToEntity({
        vaultRoot,
        entitySlug: 'my-project',
        filename: '../../../etc/passwd',
        content: 'malicious',
      })
    ).toThrow(/path traversal blocked/i);
  });

  it('blocks absolute paths', () => {
    expect(() =>
      mod.fileToEntity({
        vaultRoot,
        entitySlug: 'my-project',
        filename: '/etc/passwd',
        content: 'malicious',
      })
    ).toThrow(/path traversal blocked/i);
  });

  it('allows simple filenames without subdirectories', () => {
    const result = mod.fileToEntity({
      vaultRoot,
      entitySlug: 'my-project',
      filename: 'README.md',
      content: '# Readme',
    });

    expect(result.path).toContain('README.md');
    expect(existsSync(result.path)).toBe(true);
    expect(readFileSync(result.path, 'utf-8')).toBe('# Readme');
  });
});
