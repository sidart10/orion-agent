/**
 * user-identity-section.mjs — Settings → Account display_name → "## User"
 * system-prompt section (dual-engine shared module).
 *
 * Covers:
 *   - sanitizeDisplayName: trim/collapse/control-strip/cap contract
 *   - resolveDisplayName: fake-db read (preferences.spec.ts makeDb pattern)
 *   - readDisplayNameLive: real temp SQLite file (para-direct.spec.ts pattern)
 *     + null on missing env/db/table (never throws)
 *   - buildUserIdentitySection: '' gate + section body
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

// Vite cannot bundle node:sqlite — load it at runtime like para-direct.spec.ts.
const require_ = createRequire(import.meta.url);
const { DatabaseSync } = require_('node:sqlite');

// @ts-expect-error - .mjs sidecar module
import {
  sanitizeDisplayName,
  resolveDisplayName,
  readDisplayNameLive,
  buildUserIdentitySection,
  DISPLAY_NAME_MAX_CHARS,
} from '../../../../src-tauri/sidecar/lib/user-identity-section.mjs';

// ---------------------------------------------------------------------------
// sanitizeDisplayName
// ---------------------------------------------------------------------------
describe('sanitizeDisplayName', () => {
  it('trims and returns a plain name unchanged', () => {
    expect(sanitizeDisplayName('  Sid  ')).toBe('Sid');
  });

  it('collapses internal whitespace and newlines to single spaces', () => {
    expect(sanitizeDisplayName('Sid\n\nDani\t Jr')).toBe('Sid Dani Jr');
  });

  it('strips control characters', () => {
    expect(sanitizeDisplayName('Si' + String.fromCharCode(7) + 'd')).toBe(
      'Si d',
    );
  });

  it('caps at DISPLAY_NAME_MAX_CHARS', () => {
    const long = 'A'.repeat(DISPLAY_NAME_MAX_CHARS + 40);
    const out = sanitizeDisplayName(long);
    expect(out).toHaveLength(DISPLAY_NAME_MAX_CHARS);
  });

  it('returns null for empty / whitespace-only / non-string input', () => {
    expect(sanitizeDisplayName('')).toBeNull();
    expect(sanitizeDisplayName('   \n ')).toBeNull();
    expect(sanitizeDisplayName(undefined)).toBeNull();
    expect(sanitizeDisplayName(null)).toBeNull();
    expect(sanitizeDisplayName(42)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// resolveDisplayName (fake db — preferences.spec.ts makeDb pattern)
// ---------------------------------------------------------------------------
function makeDb(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  return {
    prepare: (sql: string) => {
      if (/^\s*SELECT\s+value\s+FROM\s+user_preferences\s+WHERE\s+key\s*=\s*\?/i.test(sql)) {
        return {
          get: (key: string) => {
            if (!store.has(key)) return undefined;
            return { value: store.get(key) };
          },
        };
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    },
  };
}

describe('resolveDisplayName', () => {
  it('reads and sanitizes the display_name row', () => {
    const db = makeDb({ display_name: '  Sid ' });
    expect(resolveDisplayName(db)).toBe('Sid');
  });

  it('returns null when the row is missing', () => {
    expect(resolveDisplayName(makeDb({}))).toBeNull();
  });

  it('returns null when db is null/invalid (never throws)', () => {
    expect(resolveDisplayName(null)).toBeNull();
    expect(resolveDisplayName({})).toBeNull();
  });

  it('returns null and logs when the read throws', () => {
    const logs: string[] = [];
    const db = {
      prepare: () => {
        throw new Error('no such table: user_preferences');
      },
    };
    expect(resolveDisplayName(db, { log: (m: string) => logs.push(m) })).toBeNull();
    expect(logs.join(' ')).toContain('DB read failed');
  });
});

// ---------------------------------------------------------------------------
// readDisplayNameLive (real temp SQLite — para-direct.spec.ts pattern)
// ---------------------------------------------------------------------------
describe('readDisplayNameLive', () => {
  let tmpDir: string;
  let dbPath: string;
  let savedDbPath: string | undefined;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'orion-test-user-identity-'));
    dbPath = join(tmpDir, 'orion.db');
    savedDbPath = process.env.ORION_DB_PATH;
    delete process.env.ORION_DB_PATH;
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
    if (savedDbPath === undefined) delete process.env.ORION_DB_PATH;
    else process.env.ORION_DB_PATH = savedDbPath;
  });

  function seedDb(path: string, value?: string) {
    const db = new DatabaseSync(path);
    db.exec(
      `CREATE TABLE user_preferences (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         key TEXT NOT NULL UNIQUE,
         value TEXT NOT NULL
       );`,
    );
    if (value !== undefined) {
      db.prepare('INSERT INTO user_preferences (key, value) VALUES (?, ?)').run(
        'display_name',
        value,
      );
    }
    db.close();
  }

  it('reads the display_name from a real DB via explicit dbPath', () => {
    seedDb(dbPath, 'Sid');
    expect(readDisplayNameLive({ dbPath })).toBe('Sid');
  });

  it('falls back to ORION_DB_PATH when no dbPath option given', () => {
    seedDb(dbPath, 'Sid');
    process.env.ORION_DB_PATH = dbPath;
    expect(readDisplayNameLive()).toBe('Sid');
  });

  it('returns null when the pref row is absent', () => {
    seedDb(dbPath);
    expect(readDisplayNameLive({ dbPath })).toBeNull();
  });

  it('returns null when ORION_DB_PATH is unset and no dbPath given', () => {
    expect(readDisplayNameLive()).toBeNull();
  });

  it('returns null (never throws) when the DB file does not exist or lacks the table', () => {
    expect(readDisplayNameLive({ dbPath: join(tmpDir, 'missing-dir', 'nope.db') })).toBeNull();
    // Existing file, no user_preferences table:
    const bare = new DatabaseSync(dbPath);
    bare.exec('CREATE TABLE other (id INTEGER);');
    bare.close();
    expect(readDisplayNameLive({ dbPath, log: () => {} })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// buildUserIdentitySection
// ---------------------------------------------------------------------------
describe('buildUserIdentitySection', () => {
  it("emits the '## User' section with the name", () => {
    const section = buildUserIdentitySection('Sid');
    expect(section).toContain('## User');
    expect(section).toContain("The user's name is Sid.");
    expect(section).toContain('Address them as Sid naturally in conversation.');
  });

  it('sanitizes before rendering (newline cannot break out of the section)', () => {
    const section = buildUserIdentitySection('Sid\n## Injected');
    expect(section).not.toContain('\n## Injected');
    expect(section).toContain("The user's name is Sid ## Injected");
  });

  it("returns '' when no usable name", () => {
    expect(buildUserIdentitySection(null)).toBe('');
    expect(buildUserIdentitySection('')).toBe('');
    expect(buildUserIdentitySection('   ')).toBe('');
    expect(buildUserIdentitySection(undefined)).toBe('');
  });
});
