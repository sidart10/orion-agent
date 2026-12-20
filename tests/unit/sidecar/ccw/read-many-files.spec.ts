/**
 * CCW Read Many Files Tool Tests
 *
 * Tests for read-many-files.mjs export: readManyFiles
 * Covers multi-file reading, directory traversal, content filtering,
 * file limits, and error handling.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync, writeFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';

let mod: any;
let tmpDir: string;
let originalCwd: string;

beforeEach(async () => {
  vi.resetModules();
  tmpDir = join(tmpdir(), `ccw-read-many-test-${randomUUID().slice(0, 8)}`);
  mkdirSync(tmpDir, { recursive: true });
  originalCwd = process.cwd();
  process.chdir(tmpDir);
  mod = await import('../../../../src-tauri/sidecar/ccw/tools/read-many-files.mjs');
});

afterEach(() => {
  process.chdir(originalCwd);
  try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ── Basic reading ──────────────────────────────────────────────────────

describe('readManyFiles — basic', () => {
  it('reads multiple files by explicit paths', () => {
    const file1 = join(tmpDir, 'a.ts');
    const file2 = join(tmpDir, 'b.ts');
    writeFileSync(file1, 'export const a = 1;');
    writeFileSync(file2, 'export const b = 2;');

    const result = mod.readManyFiles({ paths: [file1, file2] });

    expect(result.success).toBe(true);
    expect(result.result.files).toHaveLength(2);
    expect(result.result.totalFiles).toBe(2);
    expect(result.result.message).toContain('2 file(s)');
  });

  it('reads files from a directory path', () => {
    writeFileSync(join(tmpDir, 'x.ts'), 'x content');
    writeFileSync(join(tmpDir, 'y.ts'), 'y content');

    const result = mod.readManyFiles({ paths: [tmpDir] });

    expect(result.success).toBe(true);
    expect(result.result.files.length).toBeGreaterThanOrEqual(2);
  });

  it('handles single string path (not array)', () => {
    const filePath = join(tmpDir, 'single.ts');
    writeFileSync(filePath, 'single file content');

    const result = mod.readManyFiles({ paths: filePath });

    expect(result.success).toBe(true);
    expect(result.result.files).toHaveLength(1);
  });

  it('handles JSON-encoded array string (MCP client workaround)', () => {
    const file1 = join(tmpDir, 'f1.ts');
    const file2 = join(tmpDir, 'f2.ts');
    writeFileSync(file1, 'f1');
    writeFileSync(file2, 'f2');

    const result = mod.readManyFiles({ paths: JSON.stringify([file1, file2]) });

    expect(result.success).toBe(true);
    expect(result.result.files).toHaveLength(2);
  });
});

// ── Filtering ──────────────────────────────────────────────────────────

describe('readManyFiles — filtering', () => {
  it('filters files by glob pattern', () => {
    writeFileSync(join(tmpDir, 'code.ts'), 'typescript');
    writeFileSync(join(tmpDir, 'config.json'), '{}');

    const result = mod.readManyFiles({ paths: [tmpDir], pattern: '*.ts' });

    expect(result.success).toBe(true);
    expect(result.result.files).toHaveLength(1);
    expect(result.result.files[0].path).toContain('.ts');
  });

  it('filters by contentPattern regex', () => {
    writeFileSync(join(tmpDir, 'match.ts'), 'export function hello() {}');
    writeFileSync(join(tmpDir, 'nomatch.ts'), 'const x = 1;');

    const result = mod.readManyFiles({
      paths: [tmpDir],
      contentPattern: 'function',
    });

    expect(result.success).toBe(true);
    // Only the file containing "function" should be included
    const matchingFiles = result.result.files.filter(
      (f: any) => f.content && f.content.includes('function')
    );
    expect(matchingFiles.length).toBeGreaterThanOrEqual(1);
  });
});

// ── Limits ─────────────────────────────────────────────────────────────

describe('readManyFiles — limits', () => {
  it('respects maxFiles limit', () => {
    for (let i = 0; i < 10; i++) {
      writeFileSync(join(tmpDir, `file${i}.ts`), `content ${i}`);
    }

    const result = mod.readManyFiles({ paths: [tmpDir], maxFiles: 3 });

    expect(result.success).toBe(true);
    expect(result.result.files).toHaveLength(3);
    expect(result.result.totalFiles).toBe(10);
    expect(result.result.message).toContain('showing 3 of 10');
  });

  it('can disable content with includeContent: false', () => {
    writeFileSync(join(tmpDir, 'noread.ts'), 'some content');

    const result = mod.readManyFiles({
      paths: [tmpDir],
      includeContent: false,
    });

    expect(result.success).toBe(true);
    expect(result.result.files).toHaveLength(1);
    expect(result.result.files[0].content).toBeUndefined();
    expect(result.result.files[0].size).toBeGreaterThan(0);
  });
});

// ── Error handling ─────────────────────────────────────────────────────

describe('readManyFiles — errors', () => {
  it('returns error when paths is missing', () => {
    const result = mod.readManyFiles({});
    expect(result.success).toBe(false);
    expect(result.error).toContain('paths');
  });

  it('skips non-existent paths gracefully', () => {
    const goodPath = join(tmpDir, 'exists.ts');
    writeFileSync(goodPath, 'content');

    const result = mod.readManyFiles({
      paths: [goodPath, join(tmpDir, 'nonexistent.ts')],
    });

    expect(result.success).toBe(true);
    expect(result.result.files).toHaveLength(1);
  });
});

// ── skippedPaths tracking (M9) ────────────────────────────────────────

describe('readManyFiles — skippedPaths', () => {
  it('includes skippedPaths for non-existent files', () => {
    const goodPath = join(tmpDir, 'good.ts');
    const missingPath = join(tmpDir, 'missing.ts');
    writeFileSync(goodPath, 'good content');

    const result = mod.readManyFiles({
      paths: [goodPath, missingPath],
    });

    expect(result.success).toBe(true);
    expect(result.result.files).toHaveLength(1);
    expect(result.result.skippedPaths).toBeDefined();
    expect(result.result.skippedPaths).toHaveLength(1);
    expect(result.result.skippedPaths[0].path).toBe(missingPath);
    expect(result.result.skippedPaths[0].reason).toBeDefined();
  });

  it('does not include skippedPaths when all paths are valid', () => {
    const file1 = join(tmpDir, 'ok1.ts');
    const file2 = join(tmpDir, 'ok2.ts');
    writeFileSync(file1, 'content 1');
    writeFileSync(file2, 'content 2');

    const result = mod.readManyFiles({
      paths: [file1, file2],
    });

    expect(result.success).toBe(true);
    expect(result.result.files).toHaveLength(2);
    expect(result.result.skippedPaths).toBeUndefined();
  });

  it('reports reason for skipped paths', () => {
    const missingPath = join(tmpDir, 'does-not-exist.ts');

    const result = mod.readManyFiles({
      paths: [missingPath],
    });

    expect(result.success).toBe(true);
    expect(result.result.files).toHaveLength(0);
    expect(result.result.skippedPaths).toBeDefined();
    expect(result.result.skippedPaths).toHaveLength(1);
    expect(typeof result.result.skippedPaths[0].reason).toBe('string');
    expect(result.result.skippedPaths[0].reason.length).toBeGreaterThan(0);
  });
});
