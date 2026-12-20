/**
 * CCW Context Packer Tool Tests
 *
 * Tests for context-packer.mjs exports: extractKeywords, parsePatterns,
 * packFiles, parseAndPack.
 * Covers keyword extraction, @pattern parsing, file packing, and
 * error handling.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync, writeFileSync, readFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';

let mod: any;
let tmpDir: string;
let originalCwd: string;

beforeEach(async () => {
  vi.resetModules();
  tmpDir = join(tmpdir(), `ccw-context-packer-test-${randomUUID().slice(0, 8)}`);
  mkdirSync(tmpDir, { recursive: true });
  originalCwd = process.cwd();
  process.chdir(tmpDir);
  mod = await import('../../../../src-tauri/sidecar/ccw/tools/context-packer.mjs');
});

afterEach(() => {
  process.chdir(originalCwd);
  try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ── extractKeywords ────────────────────────────────────────────────────

describe('extractKeywords', () => {
  it('extracts keywords from a natural language prompt', () => {
    const keywords = mod.extractKeywords('implement database authentication system');
    expect(Array.isArray(keywords)).toBe(true);
    expect(keywords.length).toBeGreaterThan(0);
  });

  it('removes common stop words', () => {
    const keywords = mod.extractKeywords('the quick brown fox jumps over the lazy dog');
    // Stop words like "the" should be filtered (3-char min + in STOPWORDS)
    expect(keywords).not.toContain('the');
    // "over" is only 4 chars and not in this module's STOPWORDS, so we check
    // that actual stop words like "all", "very", "just" are excluded
    const withStops = mod.extractKeywords('just very only the quick brown');
    expect(withStops).not.toContain('just');
    expect(withStops).not.toContain('very');
  });

  it('extracts camelCase terms', () => {
    const keywords = mod.extractKeywords('fix the getUserProfile function');
    // Should extract "getuserprofile" (lowercased camelCase)
    const hasMatch = keywords.some((k: string) => k.includes('getuserprofile'));
    expect(hasMatch).toBe(true);
  });

  it('extracts file path patterns', () => {
    const keywords = mod.extractKeywords('check the handler.mjs file');
    const hasPath = keywords.some((k: string) => k.includes('handler.mjs'));
    expect(hasPath).toBe(true);
  });

  it('returns empty array for null/empty input', () => {
    expect(mod.extractKeywords(null)).toEqual([]);
    expect(mod.extractKeywords('')).toEqual([]);
    expect(mod.extractKeywords(undefined)).toEqual([]);
  });

  it('limits output to top 5 keywords', () => {
    const longPrompt = 'implement database authentication migration validation serialization compression encryption';
    const keywords = mod.extractKeywords(longPrompt);
    expect(keywords.length).toBeLessThanOrEqual(5);
  });

  it('prioritizes longer (more specific) terms', () => {
    const keywords = mod.extractKeywords('authentication system config');
    if (keywords.length > 1) {
      // Longer terms should come first
      expect(keywords[0].length).toBeGreaterThanOrEqual(keywords[keywords.length - 1].length);
    }
  });
});

// ── parsePatterns ──────────────────────────────────────────────────────

describe('parsePatterns', () => {
  it('resolves exact file paths', () => {
    const filePath = join(tmpDir, 'test.ts');
    writeFileSync(filePath, 'export {};');

    const result = mod.parsePatterns(['test.ts'], { cwd: tmpDir });

    expect(result.files.length).toBe(1);
    expect(result.files[0]).toContain('test.ts');
    expect(result.stats.matched_patterns).toBe(1);
  });

  it('resolves glob patterns', () => {
    writeFileSync(join(tmpDir, 'a.ts'), 'a');
    writeFileSync(join(tmpDir, 'b.ts'), 'b');
    writeFileSync(join(tmpDir, 'c.js'), 'c');

    const result = mod.parsePatterns(['*.ts'], { cwd: tmpDir });

    expect(result.files.length).toBe(2);
    expect(result.stats.matched_patterns).toBe(1);
  });

  it('handles brace expansion in patterns', () => {
    writeFileSync(join(tmpDir, 'x.ts'), 'x');
    writeFileSync(join(tmpDir, 'y.md'), 'y');
    writeFileSync(join(tmpDir, 'z.json'), 'z');

    const result = mod.parsePatterns(['*.{ts,md}'], { cwd: tmpDir });

    expect(result.files.length).toBe(2);
  });

  it('strips leading @ from patterns', () => {
    writeFileSync(join(tmpDir, 'target.ts'), 'content');

    const result = mod.parsePatterns(['@target.ts'], { cwd: tmpDir });

    expect(result.files.length).toBe(1);
  });

  it('reports errors for non-existent files', () => {
    const result = mod.parsePatterns(['nonexistent.ts'], { cwd: tmpDir });

    expect(result.files).toHaveLength(0);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it('reports error for empty pattern', () => {
    const result = mod.parsePatterns([''], { cwd: tmpDir });

    expect(result.errors.length).toBeGreaterThan(0);
  });

  it('returns stats object', () => {
    writeFileSync(join(tmpDir, 'stats.ts'), 'content');

    const result = mod.parsePatterns(['stats.ts'], { cwd: tmpDir });

    expect(result.stats).toBeDefined();
    expect(typeof result.stats.total_files).toBe('number');
    expect(typeof result.stats.total_patterns).toBe('number');
    expect(typeof result.stats.matched_patterns).toBe('number');
  });

  it('respects maxFiles limit', () => {
    for (let i = 0; i < 10; i++) {
      writeFileSync(join(tmpDir, `file${i}.ts`), `content ${i}`);
    }

    const result = mod.parsePatterns(['*.ts'], { cwd: tmpDir, maxFiles: 3 });

    expect(result.files.length).toBeLessThanOrEqual(3);
  });
});

// ── packFiles ──────────────────────────────────────────────────────────

describe('packFiles', () => {
  it('packs multiple files into a single content string', () => {
    const f1 = join(tmpDir, 'pack1.ts');
    const f2 = join(tmpDir, 'pack2.ts');
    writeFileSync(f1, 'export const a = 1;');
    writeFileSync(f2, 'export const b = 2;');

    const result = mod.packFiles([f1, f2]);

    expect(result.content.length).toBeGreaterThan(0);
    expect(result.packedFiles).toHaveLength(2);
    expect(result.skippedFiles).toHaveLength(0);
    expect(result.totalBytes).toBeGreaterThan(0);
  });

  it('includes file metadata headers by default', () => {
    const filePath = join(tmpDir, 'meta.ts');
    writeFileSync(filePath, 'export {};');

    const result = mod.packFiles([filePath]);

    expect(result.content).toContain('=== FILE:');
    expect(result.content).toContain('Size:');
    expect(result.content).toContain('Modified:');
  });

  it('excludes metadata when includeMetadata is false', () => {
    const filePath = join(tmpDir, 'nometa.ts');
    writeFileSync(filePath, 'export {};');

    const result = mod.packFiles([filePath], { includeMetadata: false });

    expect(result.content).not.toContain('=== FILE:');
  });

  it('skips binary files', () => {
    const textFile = join(tmpDir, 'code.ts');
    const binFile = join(tmpDir, 'image.png');
    writeFileSync(textFile, 'export {};');
    writeFileSync(binFile, 'fake binary data');

    const result = mod.packFiles([textFile, binFile]);

    expect(result.packedFiles).toHaveLength(1);
    expect(result.skippedFiles).toHaveLength(1);
  });

  it('skips files exceeding maxFileSize', () => {
    const bigFile = join(tmpDir, 'big.ts');
    writeFileSync(bigFile, 'x'.repeat(100));

    const result = mod.packFiles([bigFile], { maxFileSize: 50 });

    expect(result.packedFiles).toHaveLength(0);
    expect(result.skippedFiles).toHaveLength(1);
  });

  it('returns empty content for empty file list', () => {
    const result = mod.packFiles([]);

    expect(result.content).toBe('');
    expect(result.packedFiles).toHaveLength(0);
    expect(result.totalBytes).toBe(0);
  });
});

// ── findFilesByKeywords (M4: division by zero guard) ─────────────────

describe('findFilesByKeywords via generateSmartContext', () => {
  it('does not crash when keywords array is empty (all stopwords input)', () => {
    // Input that produces zero keywords after stopword filtering
    const result = mod.generateSmartContext('the a an is are was', { cwd: tmpDir });
    // Should return gracefully, not throw division-by-zero
    expect(result).toBeDefined();
    expect(result.files).toEqual([]);
    expect(result.keywords).toEqual([]);
  });

  it('returns files when valid keywords exist', () => {
    writeFileSync(join(tmpDir, 'auth.ts'), 'export function authenticate() {}');
    const result = mod.generateSmartContext('authentication system', { cwd: tmpDir });
    expect(result).toBeDefined();
    expect(result.keywords.length).toBeGreaterThan(0);
  });
});

// ── Security: execFileSync (M2: shell injection prevention) ──────────

describe('findFilesByKeywords security (execFileSync)', () => {
  it('uses execFileSync not execSync (no shell injection)', () => {
    // Read the source file and verify it imports execFileSync, not execSync
    const source = readFileSync(
      join(__dirname, '../../../../src-tauri/sidecar/ccw/tools/context-packer.mjs'),
      'utf-8'
    );
    expect(source).toContain("import { execFileSync }");
    expect(source).not.toMatch(/import\s*\{[^}]*\bexecSync\b[^}]*\}\s*from\s*['"]node:child_process['"]/);
  });

  it('does not shell-escape keywords (execFileSync passes args directly)', () => {
    // The old code had: keyword.replace(/['"\\$`!]/g, '\\$&')
    // With execFileSync, no shell escaping is needed
    const source = readFileSync(
      join(__dirname, '../../../../src-tauri/sidecar/ccw/tools/context-packer.mjs'),
      'utf-8'
    );
    // Should NOT contain shell escape pattern in findFilesByKeywords
    const fnBody = source.slice(source.indexOf('function findFilesByKeywords'));
    expect(fnBody).not.toContain("replace(/['\"\\\\$`!]/g");
  });

  it('handles keywords with shell metacharacters without crashing', () => {
    // Keywords with characters that would break shell execution
    writeFileSync(join(tmpDir, 'safe.ts'), 'export const val = "$HOME";');
    const result = mod.generateSmartContext('$HOME `whoami` $(pwd)', { cwd: tmpDir });
    // Should complete without error (no shell to exploit)
    expect(result).toBeDefined();
    expect(Array.isArray(result.files)).toBe(true);
  });

  it('handles keywords with quotes without crashing', () => {
    writeFileSync(join(tmpDir, 'quoted.ts'), "const msg = \"it's working\";");
    const result = mod.generateSmartContext("it's \"working\" fine", { cwd: tmpDir });
    expect(result).toBeDefined();
    expect(Array.isArray(result.files)).toBe(true);
  });

  it('limits results per keyword via JS slicing (not shell head)', () => {
    // The old code used `| head -N` in shell; now should slice in JS
    const source = readFileSync(
      join(__dirname, '../../../../src-tauri/sidecar/ccw/tools/context-packer.mjs'),
      'utf-8'
    );
    const fnBody = source.slice(source.indexOf('function findFilesByKeywords'));
    // Should NOT pipe to head in a shell command
    expect(fnBody).not.toContain('| head');
    // Should NOT use 2>/dev/null (shell redirect)
    expect(fnBody).not.toContain('2>/dev/null');
  });
});

// ── parseAndPack ───────────────────────────────────────────────────────

describe('parseAndPack', () => {
  it('combines pattern parsing and file packing', () => {
    writeFileSync(join(tmpDir, 'combo.ts'), 'combined content');

    const result = mod.parseAndPack(['combo.ts'], { cwd: tmpDir });

    expect(result.content.length).toBeGreaterThan(0);
    expect(result.parseResult).toBeDefined();
    expect(result.packedFiles).toHaveLength(1);
    expect(result.totalBytes).toBeGreaterThan(0);
  });
});
