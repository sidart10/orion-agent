/**
 * CCW Classify Folders Tool Tests
 *
 * Tests for classify-folders.mjs export: classifyFolders
 * Classifies directories as code, navigation, or skip.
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
  tmpDir = join(tmpdir(), `ccw-classify-test-${randomUUID().slice(0, 8)}`);
  mkdirSync(tmpDir, { recursive: true });
  originalCwd = process.cwd();
  process.chdir(tmpDir);
  mod = await import('../../../../src-tauri/sidecar/ccw/tools/classify-folders.mjs');
});

afterEach(() => {
  process.chdir(originalCwd);
  try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ── Single directory classification ────────────────────────────────────

describe('classifyFolders — single path', () => {
  it('classifies a directory with code files as "code"', () => {
    const codeDir = join(tmpDir, 'src');
    mkdirSync(codeDir);
    writeFileSync(join(codeDir, 'index.ts'), 'export default {};');
    writeFileSync(join(codeDir, 'utils.ts'), 'export function foo() {}');

    const result = mod.classifyFolders({ path: 'src' });

    expect(result.error).toBeUndefined();
    expect(result.total).toBe(1);
    expect(result.results[0].type).toBe('code');
    expect(result.results[0].code_files).toBeGreaterThan(0);
  });

  it('classifies a directory with only subdirectories as "navigation"', () => {
    const navDir = join(tmpDir, 'modules');
    mkdirSync(navDir);
    mkdirSync(join(navDir, 'subA'));
    mkdirSync(join(navDir, 'subB'));

    const result = mod.classifyFolders({ path: 'modules' });

    expect(result.error).toBeUndefined();
    expect(result.results[0].type).toBe('navigation');
    expect(result.results[0].subdirs).toBe(2);
  });

  it('classifies an empty directory as "skip"', () => {
    const emptyDir = join(tmpDir, 'empty');
    mkdirSync(emptyDir);

    const result = mod.classifyFolders({ path: 'empty' });

    expect(result.error).toBeUndefined();
    expect(result.results[0].type).toBe('skip');
  });

  it('returns error for non-existent path', () => {
    const result = mod.classifyFolders({ path: 'nonexistent' });
    expect(result.error).toContain('not found');
  });

  it('returns error for a file path (not directory)', () => {
    writeFileSync(join(tmpDir, 'file.txt'), 'content');
    const result = mod.classifyFolders({ path: 'file.txt' });
    expect(result.error).toContain('Not a directory');
  });
});

// ── With piped input ───────────────────────────────────────────────────

describe('classifyFolders — piped input', () => {
  it('processes pipe-delimited module list', () => {
    const srcDir = join(tmpDir, 'src');
    mkdirSync(srcDir);
    writeFileSync(join(srcDir, 'app.ts'), 'export {};');

    const input = 'depth:1|path:./src|files:1|types:[ts]|has_claude:no';

    const result = mod.classifyFolders({ input, path: '.' });

    expect(result.error).toBeUndefined();
    expect(result.total).toBeGreaterThanOrEqual(1);
    const srcResult = result.results.find((r: any) => r.path === './src');
    expect(srcResult).toBeDefined();
    expect(srcResult.type).toBe('code');
  });

  it('processes JSON-wrapped input from tool output', () => {
    const srcDir = join(tmpDir, 'lib');
    mkdirSync(srcDir);
    writeFileSync(join(srcDir, 'core.ts'), 'export {};');

    const input = JSON.stringify({
      result: {
        output: 'depth:1|path:./lib|files:1|types:[ts]|has_claude:no',
      },
    });

    const result = mod.classifyFolders({ input, path: '.' });

    expect(result.error).toBeUndefined();
    const libResult = result.results.find((r: any) => r.path === './lib');
    expect(libResult).toBeDefined();
  });
});

// ── by_type summary ────────────────────────────────────────────────────

describe('classifyFolders — summary', () => {
  it('provides by_type counts in result', () => {
    const codeDir = join(tmpDir, 'code');
    const navDir = join(tmpDir, 'nav');
    mkdirSync(codeDir);
    mkdirSync(navDir);
    mkdirSync(join(navDir, 'sub'));
    writeFileSync(join(codeDir, 'main.ts'), 'main');

    const input = [
      'depth:1|path:./code|files:1|types:[ts]|has_claude:no',
      'depth:1|path:./nav|files:0|types:[]|has_claude:no',
    ].join('\n');

    const result = mod.classifyFolders({ input, path: '.' });

    expect(result.error).toBeUndefined();
    expect(result.by_type).toBeDefined();
    expect(typeof result.by_type.code).toBe('number');
    expect(typeof result.by_type.navigation).toBe('number');
    expect(typeof result.by_type.skip).toBe('number');
  });

  it('returns pipe-delimited output string', () => {
    const srcDir = join(tmpDir, 'pkg');
    mkdirSync(srcDir);
    writeFileSync(join(srcDir, 'index.js'), 'module.exports = {};');

    const result = mod.classifyFolders({ path: 'pkg' });

    expect(result.output).toContain('pkg');
    expect(result.output).toContain('code');
  });
});

// ── Error handling ─────────────────────────────────────────────────────

describe('classifyFolders — errors', () => {
  it('returns error when no input or path provided', () => {
    const result = mod.classifyFolders({});
    expect(result.error).toContain('required');
  });
});
