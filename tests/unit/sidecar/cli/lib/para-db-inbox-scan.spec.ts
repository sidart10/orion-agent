/**
 * Unit tests for scanInboxFilesystem() in para-db.mjs
 *
 * Tests the filesystem scanning logic that discovers inbox files
 * not tracked in the database. Uses real filesystem operations
 * in a temp directory.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
// scanInboxFilesystem is a pure function — test via dynamic import of the .mjs module.

const PROJECT_ROOT = join(__dirname, '..', '..', '..', '..', '..');
const PARA_DB_PATH = join(PROJECT_ROOT, 'src-tauri', 'sidecar', 'cli', 'lib', 'para-db.mjs');

let testVaultRoot: string;

// Dynamic import of the ESM module
let scanInboxFilesystem: (vaultRoot: string) => Array<Record<string, unknown>>;

beforeAll(async () => {
  // Create a temp vault root with an Inbox directory
  testVaultRoot = join(tmpdir(), `orion-inbox-scan-test-${process.pid}-${Date.now()}`);
  const inboxDir = join(testVaultRoot, 'Inbox');
  mkdirSync(inboxDir, { recursive: true });

  // Create test files in the Inbox
  writeFileSync(join(inboxDir, 'meeting-notes.md'), '# Meeting Notes\nDiscussion about Q2 goals');
  writeFileSync(join(inboxDir, 'screenshot.png'), Buffer.from('fake-png-data'));
  writeFileSync(join(inboxDir, 'config.yaml'), 'key: value');
  writeFileSync(join(inboxDir, 'todo.txt'), 'Buy groceries');
  writeFileSync(join(inboxDir, 'data.json'), '{"items": [1, 2, 3]}');

  // Files that should be skipped
  writeFileSync(join(inboxDir, '_meta.yaml'), 'id: inbox');
  writeFileSync(join(inboxDir, '_queue.yaml'), 'queue: []');
  writeFileSync(join(inboxDir, 'tasks.yaml'), 'tasks: []');
  writeFileSync(join(inboxDir, '.DS_Store'), '');
  writeFileSync(join(inboxDir, '.hidden-file'), 'secret');

  // Create a subdirectory (should be skipped)
  mkdirSync(join(inboxDir, 'subdir'), { recursive: true });
  writeFileSync(join(inboxDir, 'subdir', 'nested.txt'), 'nested file');

  // Dynamic import
  const mod = await import(PARA_DB_PATH);
  scanInboxFilesystem = mod.scanInboxFilesystem;
});

afterAll(() => {
  if (testVaultRoot && existsSync(testVaultRoot)) {
    rmSync(testVaultRoot, { recursive: true, force: true });
  }
});

describe('scanInboxFilesystem', () => {
  it('is exported as a function', () => {
    expect(typeof scanInboxFilesystem).toBe('function');
  });

  it('returns an array of inbox item records', () => {
    const items = scanInboxFilesystem(testVaultRoot);
    expect(Array.isArray(items)).toBe(true);
    expect(items.length).toBeGreaterThan(0);
  });

  it('discovers files in the Inbox directory', () => {
    const items = scanInboxFilesystem(testVaultRoot);
    const fileNames = items.map((i: Record<string, unknown>) => i.fileName);
    expect(fileNames).toContain('meeting-notes.md');
    expect(fileNames).toContain('screenshot.png');
    expect(fileNames).toContain('config.yaml');
    expect(fileNames).toContain('todo.txt');
    expect(fileNames).toContain('data.json');
  });

  it('skips _meta.yaml, _queue.yaml, tasks.yaml, .DS_Store', () => {
    const items = scanInboxFilesystem(testVaultRoot);
    const fileNames = items.map((i: Record<string, unknown>) => i.fileName);
    expect(fileNames).not.toContain('_meta.yaml');
    expect(fileNames).not.toContain('_queue.yaml');
    expect(fileNames).not.toContain('tasks.yaml');
    expect(fileNames).not.toContain('.DS_Store');
  });

  it('skips hidden files (dot-prefixed)', () => {
    const items = scanInboxFilesystem(testVaultRoot);
    const fileNames = items.map((i: Record<string, unknown>) => i.fileName);
    expect(fileNames).not.toContain('.hidden-file');
  });

  it('skips subdirectories', () => {
    const items = scanInboxFilesystem(testVaultRoot);
    const fileNames = items.map((i: Record<string, unknown>) => i.fileName);
    expect(fileNames).not.toContain('subdir');
    expect(fileNames).not.toContain('nested.txt');
  });

  it('assigns correct type based on file extension', () => {
    const items = scanInboxFilesystem(testVaultRoot);
    const byName = Object.fromEntries(items.map((i: Record<string, unknown>) => [i.fileName, i]));

    // .md and .txt -> 'note'
    expect(byName['meeting-notes.md'].type).toBe('note');
    expect(byName['todo.txt'].type).toBe('note');

    // .yaml and .json -> 'reference'
    expect(byName['config.yaml'].type).toBe('reference');
    expect(byName['data.json'].type).toBe('reference');

    // .png -> 'capture' (default)
    expect(byName['screenshot.png'].type).toBe('capture');
  });

  it('sets source to "filesystem" for all items', () => {
    const items = scanInboxFilesystem(testVaultRoot);
    for (const item of items) {
      expect(item.source).toBe('filesystem');
    }
  });

  it('sets processed to false for all items', () => {
    const items = scanInboxFilesystem(testVaultRoot);
    for (const item of items) {
      expect(item.processed).toBe(false);
    }
  });

  it('generates id with inbox_fs_ prefix', () => {
    const items = scanInboxFilesystem(testVaultRoot);
    for (const item of items) {
      expect(typeof item.id).toBe('string');
      expect((item.id as string).startsWith('inbox_fs_')).toBe(true);
    }
  });

  it('includes path as absolute file path', () => {
    const items = scanInboxFilesystem(testVaultRoot);
    const mdItem = items.find((i: Record<string, unknown>) => i.fileName === 'meeting-notes.md');
    expect(mdItem).toBeDefined();
    expect(mdItem!.path).toBe(join(testVaultRoot, 'Inbox', 'meeting-notes.md'));
  });

  it('includes fileSize as a number', () => {
    const items = scanInboxFilesystem(testVaultRoot);
    for (const item of items) {
      expect(typeof item.fileSize).toBe('number');
      expect((item.fileSize as number)).toBeGreaterThan(0);
    }
  });

  it('includes metadata as JSON string with title and size', () => {
    const items = scanInboxFilesystem(testVaultRoot);
    const mdItem = items.find((i: Record<string, unknown>) => i.fileName === 'meeting-notes.md');
    expect(mdItem).toBeDefined();
    const meta = JSON.parse(mdItem!.metadata as string);
    expect(meta.title).toBe('meeting-notes.md');
    expect(typeof meta.size).toBe('number');
  });

  it('includes createdAt and updatedAt as ISO strings', () => {
    const items = scanInboxFilesystem(testVaultRoot);
    for (const item of items) {
      expect(typeof item.createdAt).toBe('string');
      expect(typeof item.updatedAt).toBe('string');
      // Should be parseable as dates
      expect(new Date(item.createdAt as string).getTime()).not.toBeNaN();
      expect(new Date(item.updatedAt as string).getTime()).not.toBeNaN();
    }
  });

  it('returns empty array when vaultRoot is null/undefined', () => {
    expect(scanInboxFilesystem(null as unknown as string)).toEqual([]);
    expect(scanInboxFilesystem(undefined as unknown as string)).toEqual([]);
    expect(scanInboxFilesystem('')).toEqual([]);
  });

  it('returns empty array when Inbox directory does not exist', () => {
    const nonexistent = join(tmpdir(), 'nonexistent-vault-' + Date.now());
    const items = scanInboxFilesystem(nonexistent);
    expect(items).toEqual([]);
  });

  it('returns 5 items for the test fixture (md, png, yaml, txt, json)', () => {
    const items = scanInboxFilesystem(testVaultRoot);
    expect(items.length).toBe(5);
  });
});
