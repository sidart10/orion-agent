/**
 * CCW Edit File Tool Tests
 *
 * Tests for edit-file.mjs export: editFile
 * Covers update mode (text replacement) and line mode (line operations),
 * dry-run, error cases, and mode mismatch detection.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync, writeFileSync, readFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';

let mod: any;
let tmpDir: string;

beforeEach(async () => {
  vi.resetModules();
  tmpDir = join(tmpdir(), `ccw-edit-file-test-${randomUUID().slice(0, 8)}`);
  mkdirSync(tmpDir, { recursive: true });
  mod = await import('../../../../src-tauri/sidecar/ccw/tools/edit-file.mjs');
});

afterEach(() => {
  try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ── Update mode ────────────────────────────────────────────────────────

describe('editFile — update mode', () => {
  it('replaces text in an existing file', () => {
    const filePath = join(tmpDir, 'test.ts');
    writeFileSync(filePath, 'const hello = "world";');

    const result = mod.editFile({
      path: filePath,
      oldText: 'world',
      newText: 'universe',
    });

    expect(result.success).toBe(true);
    expect(result.result.modified).toBe(true);
    expect(result.result.replacements).toBe(1);

    const content = readFileSync(filePath, 'utf8');
    expect(content).toContain('universe');
    expect(content).not.toContain('"world"');
  });

  it('does not modify file in dryRun mode', () => {
    const filePath = join(tmpDir, 'dryrun.ts');
    writeFileSync(filePath, 'const a = 1;');

    const result = mod.editFile({
      path: filePath,
      oldText: 'const a = 1',
      newText: 'const a = 2',
      dryRun: true,
    });

    expect(result.success).toBe(true);
    expect(result.result.dryRun).toBe(true);

    const content = readFileSync(filePath, 'utf8');
    expect(content).toBe('const a = 1;');
  });

  it('replaces all occurrences with replaceAll', () => {
    const filePath = join(tmpDir, 'multi.ts');
    writeFileSync(filePath, 'foo bar foo baz foo');

    const result = mod.editFile({
      path: filePath,
      oldText: 'foo',
      newText: 'qux',
      replaceAll: true,
    });

    expect(result.success).toBe(true);
    expect(result.result.replacements).toBe(3);

    const content = readFileSync(filePath, 'utf8');
    expect(content).toBe('qux bar qux baz qux');
  });

  it('reports not found when oldText does not exist', () => {
    const filePath = join(tmpDir, 'nomatch.ts');
    writeFileSync(filePath, 'const x = 1;');

    const result = mod.editFile({
      path: filePath,
      oldText: 'nonexistent text',
      newText: 'replacement',
    });

    expect(result.success).toBe(true);
    expect(result.result.modified).toBe(false);
    expect(result.result.replacements).toBe(0);
  });

  it('supports multi-edit via edits array', () => {
    const filePath = join(tmpDir, 'multiedit.ts');
    writeFileSync(filePath, 'const a = 1;\nconst b = 2;');

    const result = mod.editFile({
      path: filePath,
      edits: [
        { oldText: 'const a = 1', newText: 'const a = 10' },
        { oldText: 'const b = 2', newText: 'const b = 20' },
      ],
    });

    expect(result.success).toBe(true);
    expect(result.result.replacements).toBe(2);

    const content = readFileSync(filePath, 'utf8');
    expect(content).toContain('const a = 10');
    expect(content).toContain('const b = 20');
  });
});

// ── Line mode ──────────────────────────────────────────────────────────

describe('editFile — line mode', () => {
  it('inserts text before a line', () => {
    const filePath = join(tmpDir, 'lines.ts');
    writeFileSync(filePath, 'line1\nline2\nline3');

    const result = mod.editFile({
      path: filePath,
      mode: 'line',
      operation: 'insert_before',
      line: 2,
      text: 'inserted',
    });

    expect(result.success).toBe(true);
    const content = readFileSync(filePath, 'utf8');
    const lines = content.split('\n');
    expect(lines[1]).toBe('inserted');
    expect(lines[2]).toBe('line2');
  });

  it('deletes a line', () => {
    const filePath = join(tmpDir, 'delete.ts');
    writeFileSync(filePath, 'keep\nremove\nkeep2');

    const result = mod.editFile({
      path: filePath,
      mode: 'line',
      operation: 'delete',
      line: 2,
    });

    expect(result.success).toBe(true);
    const content = readFileSync(filePath, 'utf8');
    expect(content).not.toContain('remove');
    expect(content).toContain('keep');
    expect(content).toContain('keep2');
  });

  it('replaces a line', () => {
    const filePath = join(tmpDir, 'replace.ts');
    writeFileSync(filePath, 'old1\nold2\nold3');

    const result = mod.editFile({
      path: filePath,
      mode: 'line',
      operation: 'replace',
      line: 2,
      text: 'new2',
    });

    expect(result.success).toBe(true);
    const content = readFileSync(filePath, 'utf8');
    expect(content.split('\n')[1]).toBe('new2');
  });
});

// ── Error cases ────────────────────────────────────────────────────────

describe('editFile — errors', () => {
  it('returns error for non-existent file', () => {
    const result = mod.editFile({
      path: join(tmpDir, 'nonexistent.ts'),
      oldText: 'x',
      newText: 'y',
    });

    expect(result.success).toBe(false);
    expect(result.error).toBeDefined();
  });

  it('returns error when path is missing', () => {
    const result = mod.editFile({ oldText: 'x', newText: 'y' });
    expect(result.success).toBe(false);
    expect(result.error).toContain('Path is required');
  });

  it('returns error when neither oldText nor edits provided', () => {
    const filePath = join(tmpDir, 'empty-edit.ts');
    writeFileSync(filePath, 'content');

    const result = mod.editFile({ path: filePath });
    expect(result.success).toBe(false);
  });

  it('detects mode mismatch (line params with update mode)', () => {
    const filePath = join(tmpDir, 'mismatch.ts');
    writeFileSync(filePath, 'content');

    const result = mod.editFile({
      path: filePath,
      operation: 'delete',
      line: 1,
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('mismatch');
  });

  it('returns error for out-of-range line in line mode', () => {
    const filePath = join(tmpDir, 'range.ts');
    writeFileSync(filePath, 'only one line');

    const result = mod.editFile({
      path: filePath,
      mode: 'line',
      operation: 'delete',
      line: 999,
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('out of range');
  });
});
