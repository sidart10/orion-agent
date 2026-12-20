/**
 * CCW File Reader Utility Tests
 *
 * Tests for file-reader.mjs exports: isBinaryFile, constants,
 * globToRegex, matchesPattern, collectFiles, readFileContent, findMatches.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync, writeFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';

let mod: any;
let tmpDir: string;

beforeEach(async () => {
  vi.resetModules();
  tmpDir = join(tmpdir(), `ccw-file-reader-test-${randomUUID().slice(0, 8)}`);
  mkdirSync(tmpDir, { recursive: true });
  mod = await import('../../../../src-tauri/sidecar/ccw/tools/file-reader.mjs');
});

afterEach(() => {
  try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ── Constants ──────────────────────────────────────────────────────────

describe('constants', () => {
  it('MAX_CONTENT_LENGTH is a positive number', () => {
    expect(mod.MAX_CONTENT_LENGTH).toBeGreaterThan(0);
    expect(typeof mod.MAX_CONTENT_LENGTH).toBe('number');
  });

  it('MAX_FILES is a positive number', () => {
    expect(mod.MAX_FILES).toBeGreaterThan(0);
    expect(typeof mod.MAX_FILES).toBe('number');
  });

  it('MAX_TOTAL_CONTENT is a positive number', () => {
    expect(mod.MAX_TOTAL_CONTENT).toBeGreaterThan(0);
  });

  it('BINARY_EXTENSIONS is a Set with expected entries', () => {
    expect(mod.BINARY_EXTENSIONS).toBeInstanceOf(Set);
    expect(mod.BINARY_EXTENSIONS.has('.png')).toBe(true);
    expect(mod.BINARY_EXTENSIONS.has('.jpg')).toBe(true);
    expect(mod.BINARY_EXTENSIONS.has('.exe')).toBe(true);
    expect(mod.BINARY_EXTENSIONS.has('.pdf')).toBe(true);
    expect(mod.BINARY_EXTENSIONS.has('.zip')).toBe(true);
  });

  it('BINARY_EXTENSIONS does not include text file extensions', () => {
    expect(mod.BINARY_EXTENSIONS.has('.ts')).toBe(false);
    expect(mod.BINARY_EXTENSIONS.has('.js')).toBe(false);
    expect(mod.BINARY_EXTENSIONS.has('.md')).toBe(false);
    expect(mod.BINARY_EXTENSIONS.has('.json')).toBe(false);
  });
});

// ── isBinaryFile ───────────────────────────────────────────────────────

describe('isBinaryFile', () => {
  it('returns true for image extensions', () => {
    expect(mod.isBinaryFile('photo.png')).toBe(true);
    expect(mod.isBinaryFile('image.jpg')).toBe(true);
    expect(mod.isBinaryFile('icon.ico')).toBe(true);
    expect(mod.isBinaryFile('anim.gif')).toBe(true);
  });

  it('returns true for executable/library extensions', () => {
    expect(mod.isBinaryFile('app.exe')).toBe(true);
    expect(mod.isBinaryFile('lib.dll')).toBe(true);
    expect(mod.isBinaryFile('shared.so')).toBe(true);
    expect(mod.isBinaryFile('lib.dylib')).toBe(true);
  });

  it('returns true for archive extensions', () => {
    expect(mod.isBinaryFile('bundle.zip')).toBe(true);
    expect(mod.isBinaryFile('data.tar')).toBe(true);
    expect(mod.isBinaryFile('file.gz')).toBe(true);
  });

  it('returns false for text file extensions', () => {
    expect(mod.isBinaryFile('code.ts')).toBe(false);
    expect(mod.isBinaryFile('script.js')).toBe(false);
    expect(mod.isBinaryFile('readme.md')).toBe(false);
    expect(mod.isBinaryFile('config.json')).toBe(false);
    expect(mod.isBinaryFile('style.css')).toBe(false);
  });

  it('handles case-insensitive extensions', () => {
    expect(mod.isBinaryFile('IMAGE.PNG')).toBe(true);
    expect(mod.isBinaryFile('Photo.JPG')).toBe(true);
  });

  it('handles paths with directories', () => {
    expect(mod.isBinaryFile('/path/to/image.png')).toBe(true);
    expect(mod.isBinaryFile('/path/to/code.ts')).toBe(false);
  });
});

// ── globToRegex ────────────────────────────────────────────────────────

describe('globToRegex', () => {
  it('converts * wildcard to match any chars', () => {
    const regex = mod.globToRegex('*.ts');
    expect(regex.test('file.ts')).toBe(true);
    expect(regex.test('component.ts')).toBe(true);
    expect(regex.test('file.js')).toBe(false);
  });

  it('converts ? wildcard to match single char', () => {
    const regex = mod.globToRegex('file?.ts');
    expect(regex.test('file1.ts')).toBe(true);
    expect(regex.test('fileA.ts')).toBe(true);
    expect(regex.test('file.ts')).toBe(false);
  });

  it('handles brace expansion', () => {
    const regex = mod.globToRegex('*.{md,json,ts}');
    expect(regex.test('readme.md')).toBe(true);
    expect(regex.test('config.json')).toBe(true);
    expect(regex.test('index.ts')).toBe(true);
    expect(regex.test('style.css')).toBe(false);
  });

  it('escapes regex special characters in pattern', () => {
    const regex = mod.globToRegex('file.test.ts');
    expect(regex.test('file.test.ts')).toBe(true);
    expect(regex.test('filextest.ts')).toBe(false);
  });
});

// ── matchesPattern ─────────────────────────────────────────────────────

describe('matchesPattern', () => {
  it('matches filename against glob', () => {
    expect(mod.matchesPattern('index.ts', '*.ts')).toBe(true);
    expect(mod.matchesPattern('index.js', '*.ts')).toBe(false);
  });

  it('is case insensitive', () => {
    expect(mod.matchesPattern('INDEX.TS', '*.ts')).toBe(true);
  });
});

// ── collectFiles ───────────────────────────────────────────────────────

describe('collectFiles', () => {
  it('collects files from directory', () => {
    writeFileSync(join(tmpDir, 'a.ts'), 'export const a = 1;');
    writeFileSync(join(tmpDir, 'b.ts'), 'export const b = 2;');

    const files = mod.collectFiles(tmpDir, undefined, 3);
    expect(files).toHaveLength(2);
    expect(files.some((f: string) => f.endsWith('a.ts'))).toBe(true);
    expect(files.some((f: string) => f.endsWith('b.ts'))).toBe(true);
  });

  it('filters by glob pattern', () => {
    writeFileSync(join(tmpDir, 'a.ts'), 'ts file');
    writeFileSync(join(tmpDir, 'b.js'), 'js file');

    const files = mod.collectFiles(tmpDir, '*.ts', 3);
    expect(files).toHaveLength(1);
    expect(files[0]).toContain('a.ts');
  });

  it('skips hidden files and node_modules', () => {
    writeFileSync(join(tmpDir, 'visible.ts'), 'visible');
    mkdirSync(join(tmpDir, '.hidden'), { recursive: true });
    writeFileSync(join(tmpDir, '.hidden', 'secret.ts'), 'hidden');
    mkdirSync(join(tmpDir, 'node_modules'), { recursive: true });
    writeFileSync(join(tmpDir, 'node_modules', 'dep.js'), 'dep');

    const files = mod.collectFiles(tmpDir, undefined, 3);
    expect(files).toHaveLength(1);
    expect(files[0]).toContain('visible.ts');
  });

  it('respects maxDepth', () => {
    mkdirSync(join(tmpDir, 'deep', 'nested'), { recursive: true });
    writeFileSync(join(tmpDir, 'deep', 'nested', 'file.ts'), 'deep');
    writeFileSync(join(tmpDir, 'shallow.ts'), 'shallow');

    const shallow = mod.collectFiles(tmpDir, undefined, 0);
    expect(shallow).toHaveLength(1);
    expect(shallow[0]).toContain('shallow.ts');
  });

  it('returns empty array for non-existent directory', () => {
    const files = mod.collectFiles(join(tmpDir, 'nonexistent'), undefined, 3);
    expect(files).toEqual([]);
  });
});

// ── readFileContent ────────────────────────────────────────────────────

describe('readFileContent', () => {
  it('reads file content', () => {
    const filePath = join(tmpDir, 'sample.ts');
    writeFileSync(filePath, 'const x = 1;\nconst y = 2;');

    const result = mod.readFileContent(filePath, { maxLength: 5000 });
    expect(result.content).toContain('const x = 1;');
    expect(result.truncated).toBe(false);
    expect(result.totalLines).toBe(2);
  });

  it('truncates content exceeding maxLength', () => {
    const filePath = join(tmpDir, 'big.ts');
    const content = 'x'.repeat(200);
    writeFileSync(filePath, content);

    const result = mod.readFileContent(filePath, { maxLength: 50 });
    expect(result.truncated).toBe(true);
    expect(result.content.length).toBeLessThan(200);
  });

  it('returns binary indicator for binary files', () => {
    const filePath = join(tmpDir, 'image.png');
    writeFileSync(filePath, 'fakepngdata');

    const result = mod.readFileContent(filePath, { maxLength: 5000 });
    expect(result.content).toBe('[Binary file]');
    expect(result.truncated).toBe(false);
  });

  it('supports line-based pagination with offset and limit', () => {
    const filePath = join(tmpDir, 'lines.ts');
    writeFileSync(filePath, 'line0\nline1\nline2\nline3\nline4');

    const result = mod.readFileContent(filePath, { maxLength: 5000, offset: 1, limit: 2 });
    expect(result.content).toContain('line1');
    expect(result.content).toContain('line2');
    expect(result.lineRange).toEqual({ start: 1, end: 2 });
    expect(result.totalLines).toBe(5);
  });

  it('returns error message for non-existent file', () => {
    const result = mod.readFileContent(join(tmpDir, 'missing.ts'), { maxLength: 5000 });
    expect(result.content).toContain('[Error:');
  });
});

// ── findMatches ────────────────────────────────────────────────────────

describe('findMatches', () => {
  it('returns null for empty pattern (match all)', () => {
    expect(mod.findMatches('some content', '')).toBeNull();
    expect(mod.findMatches('some content', null)).toBeNull();
  });

  it('finds matching lines with regex pattern', () => {
    const content = 'function foo() {}\nconst bar = 1;\nfunction baz() {}';
    const matches = mod.findMatches(content, 'function');
    expect(matches).toBeInstanceOf(Array);
    expect(matches.length).toBeGreaterThan(0);
    expect(matches.some((m: string) => m.includes('function foo'))).toBe(true);
  });

  it('returns empty array for no matches', () => {
    const matches = mod.findMatches('hello world', 'zzzznotfound');
    expect(matches).toEqual([]);
  });

  it('returns null for patterns that are too long', () => {
    const longPattern = 'x'.repeat(1001);
    expect(mod.findMatches('content', longPattern)).toBeNull();
  });

  it('returns null for invalid regex patterns', () => {
    expect(mod.findMatches('content', '[invalid')).toBeNull();
  });

  it('caps results at MAX_MATCHES (10) even when more lines match', () => {
    // Create content with 20 unique matching lines
    const lines = Array.from({ length: 20 }, (_, i) => `function handler_${i}() { return ${i}; }`);
    const content = lines.join('\n');

    const matches = mod.findMatches(content, 'function handler_');
    expect(matches).toBeInstanceOf(Array);
    // Must cap at 10 (MAX_MATCHES), not return all 20
    expect(matches.length).toBe(10);
  });
});
