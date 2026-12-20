/**
 * CCW Write File Tool Tests
 *
 * Tests for write-file.mjs export: writeFile
 * Covers creating new files, overwriting, backup, directory creation,
 * verification, and error cases.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync, chmodSync } from 'fs';
import { join, dirname } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';

let mod: any;
let tmpDir: string;

beforeEach(async () => {
  vi.resetModules();
  tmpDir = join(tmpdir(), `ccw-write-file-test-${randomUUID().slice(0, 8)}`);
  mkdirSync(tmpDir, { recursive: true });
  mod = await import('../../../../src-tauri/sidecar/ccw/tools/write-file.mjs');
});

afterEach(() => {
  try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ── Creating new files ─────────────────────────────────────────────────

describe('writeFile — create', () => {
  it('creates a new file with content', () => {
    const filePath = join(tmpDir, 'new-file.ts');

    const result = mod.writeFile({
      path: filePath,
      content: 'export const x = 1;',
    });

    expect(result.success).toBe(true);
    expect(result.result.path).toBe(filePath);
    expect(result.result.bytes).toBeGreaterThan(0);
    expect(result.result.message).toContain('Created');

    const content = readFileSync(filePath, 'utf8');
    expect(content).toBe('export const x = 1;');
  });

  it('creates parent directories when needed', () => {
    const filePath = join(tmpDir, 'deep', 'nested', 'dir', 'file.ts');

    const result = mod.writeFile({
      path: filePath,
      content: 'deep content',
    });

    expect(result.success).toBe(true);
    expect(existsSync(filePath)).toBe(true);
    expect(readFileSync(filePath, 'utf8')).toBe('deep content');
  });

  it('fails when createDirectories is false and parent does not exist', () => {
    const filePath = join(tmpDir, 'missing', 'dir', 'file.ts');

    const result = mod.writeFile({
      path: filePath,
      content: 'content',
      createDirectories: false,
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('Parent directory');
  });
});

// ── Overwriting ────────────────────────────────────────────────────────

describe('writeFile — overwrite', () => {
  it('overwrites an existing file', () => {
    const filePath = join(tmpDir, 'existing.ts');
    writeFileSync(filePath, 'old content');

    const result = mod.writeFile({
      path: filePath,
      content: 'new content',
    });

    expect(result.success).toBe(true);
    expect(result.result.message).toContain('Overwrote');
    expect(readFileSync(filePath, 'utf8')).toBe('new content');
  });
});

// ── Backup ─────────────────────────────────────────────────────────────

describe('writeFile — backup', () => {
  it('creates a .bak backup when backup option is true and file exists', () => {
    const filePath = join(tmpDir, 'backup-me.ts');
    writeFileSync(filePath, 'original content');

    const result = mod.writeFile({
      path: filePath,
      content: 'new content',
      backup: true,
    });

    expect(result.success).toBe(true);
    expect(result.result.message).toContain('backup');

    // Verify backup file exists in same directory
    const dirContents = readdirSync(tmpDir);
    const backupFiles = dirContents.filter((f: string) => f.endsWith('.bak'));
    expect(backupFiles.length).toBeGreaterThanOrEqual(1);

    // Verify backup has original content
    const backupPath = join(tmpDir, backupFiles[0]);
    expect(readFileSync(backupPath, 'utf8')).toBe('original content');
  });

  it('does not create backup when file does not exist', () => {
    const filePath = join(tmpDir, 'no-backup.ts');

    const result = mod.writeFile({
      path: filePath,
      content: 'content',
      backup: true,
    });

    expect(result.success).toBe(true);

    const dirContents = readdirSync(tmpDir);
    const backupFiles = dirContents.filter((f: string) => f.endsWith('.bak'));
    expect(backupFiles).toHaveLength(0);
  });
});

// ── Validation ─────────────────────────────────────────────────────────

describe('writeFile — validation', () => {
  it('returns error when path is missing', () => {
    const result = mod.writeFile({ content: 'data' });
    expect(result.success).toBe(false);
    expect(result.error).toContain('Path is required');
  });

  it('returns error when content is not a string', () => {
    const result = mod.writeFile({ path: join(tmpDir, 'file.ts'), content: 123 });
    expect(result.success).toBe(false);
    expect(result.error).toContain('content');
  });

  it('returns error for invalid encoding', () => {
    const result = mod.writeFile({
      path: join(tmpDir, 'file.ts'),
      content: 'data',
      encoding: 'invalid-encoding',
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain('encoding');
  });
});

// ── Verification ───────────────────────────────────────────────────────

describe('writeFile — verification', () => {
  it('reports bytes written in result', () => {
    const filePath = join(tmpDir, 'verify.ts');
    const content = 'hello world';

    const result = mod.writeFile({ path: filePath, content });

    expect(result.success).toBe(true);
    expect(result.result.bytes).toBe(Buffer.byteLength(content, 'utf8'));
  });

  it('message includes verified indicator', () => {
    const filePath = join(tmpDir, 'verified.ts');

    const result = mod.writeFile({ path: filePath, content: 'test' });

    expect(result.success).toBe(true);
    expect(result.result.message).toContain('verified');
  });
});

// ── createBackup error handling (M8) ──────────────────────────────────

describe('writeFile — backup error handling', () => {
  it('returns failure with "Backup failed" when backup write fails', () => {
    // Create a subdirectory with a file, then make the dir read-only
    // so the backup writeFileSync fails
    const subDir = join(tmpDir, 'readonly-dir');
    mkdirSync(subDir, { recursive: true });
    const filePath = join(subDir, 'target.ts');
    writeFileSync(filePath, 'original content');

    // Make the directory read-only so backup .bak file cannot be created
    chmodSync(subDir, 0o555);

    const result = mod.writeFile({
      path: filePath,
      content: 'new content',
      backup: true,
    });

    // Restore permissions for cleanup
    chmodSync(subDir, 0o755);

    expect(result.success).toBe(false);
    expect(result.error).toContain('Backup failed');
  });
});
