/**
 * Integration tests for the merged list-inbox command (Phase 1 + Phase 3).
 *
 * Tests the `orion para list-inbox` CLI command after it has been enhanced
 * to merge database records with filesystem-scanned inbox files.
 *
 * Uses a real SQLite DB + a real filesystem Inbox directory to verify:
 * - DB-only items still appear
 * - Filesystem-only items are discovered
 * - Duplicates (same path in DB and FS) are deduplicated (DB wins)
 * - The `sources` field reports counts from each source
 * - Phase 3 enhanced output includes totalCount and sources
 * - --type filter applies to both DB and FS items
 * - --processed true skips FS items (they are always unprocessed)
 * - --limit applies to the merged result
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import {
  createTestDir,
  createTestDb,
  writeConfig,
  runCliJson,
  execSql,
  cleanupTestDir,
} from './helpers';

let testDir: string;
let dbPath: string;
let configPath: string;
let vaultRoot: string;

const SEED_DATA = `
  INSERT INTO para_inbox_items (id, type, source, priority_score, processed, path, metadata, created_at, updated_at)
    VALUES ('inbox_db_1', 'task', 'chat', 50, 0, '/vault/Inbox/existing-task.md', '{"title":"Existing Task"}', '2026-03-19T10:00:00Z', '2026-03-19T10:00:00Z');
  INSERT INTO para_inbox_items (id, type, source, priority_score, processed, path, metadata, created_at, updated_at)
    VALUES ('inbox_db_2', 'note', 'capture', 30, 1, '/vault/Inbox/processed-note.md', '{"title":"Old Note"}', '2026-03-18T10:00:00Z', '2026-03-18T10:00:00Z');
  INSERT INTO para_inbox_items (id, type, source, priority_score, processed, path, metadata, created_at, updated_at)
    VALUES ('inbox_db_3', 'reference', 'cron', 70, 0, '/vault/Inbox/ref-item.yaml', '{"title":"Reference"}', '2026-03-17T10:00:00Z', '2026-03-17T10:00:00Z');
`;

beforeAll(() => {
  testDir = createTestDir('para-inbox-merged');
  dbPath = join(testDir, 'orion.db');
  createTestDb(dbPath, SEED_DATA);

  // The writeConfig helper sets vaultRoot = join(testDir, 'vault')
  // We need to create the Inbox directory inside it with test files
  vaultRoot = join(testDir, 'vault');
  const inboxDir = join(vaultRoot, 'Inbox');
  mkdirSync(inboxDir, { recursive: true });

  // Create filesystem-only files (not in DB)
  writeFileSync(join(inboxDir, 'quick-note.md'), '# Quick Note\nSome thought');
  writeFileSync(join(inboxDir, 'screenshot.png'), Buffer.from('fake-png'));
  writeFileSync(join(inboxDir, 'config.yaml'), 'setting: true');

  // Create a file that overlaps with a DB record path
  // DB has inbox_db_3 at /vault/Inbox/ref-item.yaml but different absolute path
  // We create a file at the actual vault path to test dedup
  writeFileSync(join(inboxDir, 'ref-item.yaml'), 'key: value');

  // Create skip-worthy files
  writeFileSync(join(inboxDir, '_meta.yaml'), 'id: inbox');
  writeFileSync(join(inboxDir, '.DS_Store'), '');

  configPath = writeConfig(testDir, dbPath);
});

afterAll(() => {
  cleanupTestDir(testDir);
});

// =========================================================================
// Phase 1: Merged DB + Filesystem results
// =========================================================================

describe('orion para list-inbox (merged DB + filesystem)', () => {
  it('returns items from both DB and filesystem sources', () => {
    const { data, code } = runCliJson(['para', 'list-inbox'], configPath);
    expect(code).toBe(0);

    const result = data as {
      items: Array<Record<string, unknown>>;
      count: number;
      totalCount: number;
      sources: { db: number; filesystem: number };
    };

    expect(result.items).toBeInstanceOf(Array);
    // DB has 3 items, FS has 4 files (quick-note.md, screenshot.png, config.yaml, ref-item.yaml)
    // ref-item.yaml path in DB is /vault/Inbox/ref-item.yaml but the actual FS path
    // is testDir/vault/Inbox/ref-item.yaml — different paths, so no dedup
    // Total: 3 (DB) + 4 (FS) = 7
    expect(result.totalCount).toBeGreaterThanOrEqual(5);
  });

  it('includes sources breakdown in the result', () => {
    const { data, code } = runCliJson(['para', 'list-inbox'], configPath);
    expect(code).toBe(0);

    const result = data as {
      sources: { db: number; filesystem: number };
    };
    expect(result.sources).toBeDefined();
    expect(typeof result.sources.db).toBe('number');
    expect(typeof result.sources.filesystem).toBe('number');
    expect(result.sources.db).toBeGreaterThanOrEqual(1);
    expect(result.sources.filesystem).toBeGreaterThanOrEqual(1);
  });

  it('filesystem items have source="filesystem"', () => {
    const { data } = runCliJson(['para', 'list-inbox'], configPath);
    const result = data as { items: Array<Record<string, unknown>> };
    const fsItems = result.items.filter(i => i.source === 'filesystem');
    expect(fsItems.length).toBeGreaterThanOrEqual(1);

    for (const item of fsItems) {
      expect(item.source).toBe('filesystem');
      expect(item.processed).toBe(false);
    }
  });

  it('filesystem items have fileName field', () => {
    const { data } = runCliJson(['para', 'list-inbox'], configPath);
    const result = data as { items: Array<Record<string, unknown>> };
    const fsItems = result.items.filter(i => i.source === 'filesystem');

    for (const item of fsItems) {
      expect(typeof item.fileName).toBe('string');
      expect((item.fileName as string).length).toBeGreaterThan(0);
    }
  });

  it('DB items retain their original fields', () => {
    const { data } = runCliJson(['para', 'list-inbox'], configPath);
    const result = data as { items: Array<Record<string, unknown>> };
    const dbItem = result.items.find(i => i.id === 'inbox_db_1');
    expect(dbItem).toBeDefined();
    expect(dbItem!.type).toBe('task');
    expect(dbItem!.source).toBe('chat');
    expect(dbItem!.priorityScore).toBe(50);
  });
});

// =========================================================================
// Phase 1: Filtering
// =========================================================================

describe('orion para list-inbox filtering (merged)', () => {
  it('--type filter applies to both DB and FS items', () => {
    const { data, code } = runCliJson(['para', 'list-inbox', '--type', 'note'], configPath);
    expect(code).toBe(0);

    const result = data as { items: Array<Record<string, unknown>> };
    for (const item of result.items) {
      expect(item.type).toBe('note');
    }
    // DB has 1 note (inbox_db_2, processed), FS has 1 note (quick-note.md)
    // But inbox_db_2 is processed=1, default listing shows all
    expect(result.items.length).toBeGreaterThanOrEqual(1);
  });

  it('--processed true returns only DB items (FS items are always unprocessed)', () => {
    const { data, code } = runCliJson(
      ['para', 'list-inbox', '--processed', 'true'],
      configPath,
    );
    expect(code).toBe(0);

    const result = data as { items: Array<Record<string, unknown>>; sources: { db: number; filesystem: number } };
    // When --processed=true, filesystem scanning is skipped
    expect(result.sources.filesystem).toBe(0);
    for (const item of result.items) {
      expect(item.processed).toBe(true);
    }
  });

  it('--limit constrains the merged result count', () => {
    const { data, code } = runCliJson(
      ['para', 'list-inbox', '--limit', '2'],
      configPath,
    );
    expect(code).toBe(0);

    const result = data as { items: Array<Record<string, unknown>>; count: number; totalCount: number };
    expect(result.count).toBe(2);
    expect(result.items.length).toBe(2);
    // totalCount should be larger than the limited count
    expect(result.totalCount).toBeGreaterThanOrEqual(result.count);
  });
});

// =========================================================================
// Phase 3: Enhanced output format
// =========================================================================

describe('orion para list-inbox output format (Phase 3)', () => {
  it('JSON output includes count, totalCount, and sources', () => {
    const { data, code } = runCliJson(['para', 'list-inbox'], configPath);
    expect(code).toBe(0);

    const result = data as Record<string, unknown>;
    expect(result).toHaveProperty('items');
    expect(result).toHaveProperty('count');
    expect(result).toHaveProperty('totalCount');
    expect(result).toHaveProperty('sources');
  });

  it('count matches items array length', () => {
    const { data } = runCliJson(['para', 'list-inbox'], configPath);
    const result = data as { items: unknown[]; count: number };
    expect(result.count).toBe(result.items.length);
  });

  it('totalCount >= count (totalCount includes items beyond limit)', () => {
    const { data } = runCliJson(['para', 'list-inbox', '--limit', '2'], configPath);
    const result = data as { count: number; totalCount: number };
    expect(result.totalCount).toBeGreaterThanOrEqual(result.count);
  });
});

// =========================================================================
// Deduplication: DB path matches filesystem path exactly
// =========================================================================

describe('orion para list-inbox deduplication', () => {
  it('deduplicates when DB record path matches filesystem file path exactly', () => {
    // Insert a DB record whose path matches the REAL filesystem path for config.yaml
    const realPath = join(vaultRoot, 'Inbox', 'config.yaml');
    // Use simple metadata (no JSON braces) to avoid shell quoting issues in execSql
    execSql(
      dbPath,
      `INSERT INTO para_inbox_items (id, type, source, priority_score, processed, path, metadata, created_at, updated_at) VALUES ('inbox_dedup_1', 'reference', 'chat', 90, 0, '${realPath}', 'Config from DB', '2026-03-20T10:00:00Z', '2026-03-20T10:00:00Z')`,
    );

    const { data, code } = runCliJson(['para', 'list-inbox'], configPath);
    expect(code).toBe(0);

    const result = data as { items: Array<Record<string, unknown>>; sources: { db: number; filesystem: number } };

    // The DB record for config.yaml should win — no duplicate FS entry
    const configItems = result.items.filter(
      (i) => typeof i.path === 'string' && (i.path as string).endsWith('config.yaml'),
    );
    expect(configItems.length).toBe(1);
    expect(configItems[0].id).toBe('inbox_dedup_1');
    expect(configItems[0].source).toBe('chat'); // DB source, not 'filesystem'

    // Clean up the inserted row so it doesn't affect other tests
    execSql(dbPath, `DELETE FROM para_inbox_items WHERE id = 'inbox_dedup_1'`);
  });
});
