/**
 * OpenRouter BYOK guard — DB read path (VAL-033).
 *
 * `readOpenRouterLockSlugs()` is the thin `node:sqlite` wrapper that pulls the
 * user-chosen provider lock from `user_preferences` (key
 * `openrouter_provider_lock`) against the `ORION_DB_PATH` env var. This file
 * exercises it against a real temp SQLite DB so the integration is genuine,
 * and verifies it FAILS SAFE (returns []) on every error path — the guard's
 * `buildOpenRouterProviderField()` then still ships BOTH params via the
 * default slug.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');

import {
  readOpenRouterLockSlugs,
  OPENROUTER_PROVIDER_LOCK_KEY,
} from '../../../../src-tauri/sidecar/engine/openrouter-guard.mjs';

const tempDirs: string[] = [];

function makeTempDb(seedValue?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'orion-test-openrouter-guard-'));
  tempDirs.push(dir);
  const dbPath = join(dir, 'orion.db');
  const db = new DatabaseSync(dbPath);
  db.exec(
    `CREATE TABLE user_preferences (
       key TEXT PRIMARY KEY,
       value TEXT,
       updated_at TEXT
     )`,
  );
  if (seedValue !== undefined) {
    db.prepare(
      'INSERT INTO user_preferences (key, value, updated_at) VALUES (?, ?, ?)',
    ).run(OPENROUTER_PROVIDER_LOCK_KEY, seedValue, '2026-05-19T00:00:00Z');
  }
  db.close();
  return dbPath;
}

afterEach(() => {
  delete process.env.ORION_DB_PATH;
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  }
});

describe('readOpenRouterLockSlugs — DB read path (VAL-033)', () => {
  it('reads + parses a single stored slug', async () => {
    process.env.ORION_DB_PATH = makeTempDb('anthropic');
    expect(await readOpenRouterLockSlugs()).toEqual(['anthropic']);
  });

  it('reads + parses a comma-separated multi-slug lock', async () => {
    process.env.ORION_DB_PATH = makeTempDb(' Anthropic, OpenAI , google-vertex');
    expect(await readOpenRouterLockSlugs()).toEqual([
      'anthropic',
      'openai',
      'google-vertex',
    ]);
  });

  it('returns [] when the preference row is absent (fail-safe)', async () => {
    process.env.ORION_DB_PATH = makeTempDb(); // table exists, no row
    expect(await readOpenRouterLockSlugs()).toEqual([]);
  });

  it('returns [] when the stored value is blank', async () => {
    process.env.ORION_DB_PATH = makeTempDb('   ');
    expect(await readOpenRouterLockSlugs()).toEqual([]);
  });

  it('returns [] when ORION_DB_PATH is unset (fail-safe)', async () => {
    delete process.env.ORION_DB_PATH;
    expect(await readOpenRouterLockSlugs()).toEqual([]);
  });

  it('returns [] when ORION_DB_PATH points at a non-existent file (fail-safe)', async () => {
    process.env.ORION_DB_PATH = join(tmpdir(), 'orion-test-does-not-exist.db');
    expect(await readOpenRouterLockSlugs()).toEqual([]);
  });
});
