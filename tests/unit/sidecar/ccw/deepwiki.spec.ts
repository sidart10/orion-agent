/**
 * CCW DeepWiki Tool Tests
 *
 * Tests for deepwiki.mjs exports: getSymbolsForPaths, findStaleFiles.
 * DeepWiki depends on CodexLens databases which won't exist in test
 * environments, so we test graceful handling of missing databases.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';

let mod: any;
let tmpDir: string;

beforeEach(async () => {
  vi.resetModules();
  tmpDir = join(tmpdir(), `ccw-deepwiki-test-${randomUUID().slice(0, 8)}`);
  mkdirSync(tmpDir, { recursive: true });
  mod = await import('../../../../src-tauri/sidecar/ccw/tools/deepwiki.mjs');
});

afterEach(() => {
  try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ── getSymbolsForPaths ─────────────────────────────────────────────────

describe('getSymbolsForPaths', () => {
  it('returns error when no DeepWiki database is found', () => {
    const result = mod.getSymbolsForPaths(['src/main.ts'], { projectPath: tmpDir });

    expect(result).toBeDefined();
    expect(result.error).toBeDefined();
    expect(result.error).toContain('DeepWiki database not found');
  });

  it('does not throw for arbitrary paths', () => {
    expect(() => {
      mod.getSymbolsForPaths(['/nonexistent/file.ts'], { projectPath: tmpDir });
    }).not.toThrow();
  });

  it('handles empty paths array', () => {
    const result = mod.getSymbolsForPaths([], { projectPath: tmpDir });

    // Returns error because DB not found, or empty symbols
    expect(result).toBeDefined();
    expect(result.error !== undefined || result.symbols !== undefined).toBe(true);
  });

  it('handles null paths gracefully', () => {
    // projectPath doesn't have a DB, so error is expected
    const result = mod.getSymbolsForPaths(null, { projectPath: tmpDir });
    expect(result).toBeDefined();
    expect(result.error).toBeDefined();
  });

  it('handles missing projectPath', () => {
    // Without projectPath, falls back to checking global DB
    const result = mod.getSymbolsForPaths(['file.ts']);
    expect(result).toBeDefined();
    // Either finds a global DB or returns error
    expect(result.error !== undefined || result.symbols !== undefined).toBe(true);
  });
});

// ── findStaleFiles ─────────────────────────────────────────────────────

describe('findStaleFiles', () => {
  it('returns error when no DeepWiki database is found', () => {
    const result = mod.findStaleFiles(tmpDir, { projectPath: tmpDir });

    expect(result).toBeDefined();
    expect(result.error).toBeDefined();
    expect(result.error).toContain('DeepWiki database not found');
  });

  it('does not throw for non-existent target paths', () => {
    expect(() => {
      mod.findStaleFiles('/nonexistent/path', { projectPath: tmpDir });
    }).not.toThrow();
  });

  it('handles missing projectPath', () => {
    const result = mod.findStaleFiles('/some/path');
    expect(result).toBeDefined();
    // Either finds a global DB or returns error
    expect(result.error !== undefined || result.staleFiles !== undefined).toBe(true);
  });

  it('returns an object with expected fields on error', () => {
    const result = mod.findStaleFiles(tmpDir, { projectPath: tmpDir });

    expect(result).toBeDefined();
    // On error, should have error field
    if (result.error) {
      expect(typeof result.error).toBe('string');
    } else {
      // On success, should have these fields
      expect(Array.isArray(result.staleFiles)).toBe(true);
      expect(typeof result.checkedCount).toBe('number');
      expect(typeof result.staleCount).toBe('number');
    }
  });
});
