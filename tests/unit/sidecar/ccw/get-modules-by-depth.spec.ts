/**
 * CCW Get Modules By Depth Tool Tests
 *
 * Tests for get-modules-by-depth.mjs export: getModulesByDepth
 * Scans project structure and organizes modules by directory depth.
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
  tmpDir = join(tmpdir(), `ccw-modules-depth-test-${randomUUID().slice(0, 8)}`);
  mkdirSync(tmpDir, { recursive: true });
  originalCwd = process.cwd();
  process.chdir(tmpDir);
  mod = await import('../../../../src-tauri/sidecar/ccw/tools/get-modules-by-depth.mjs');
});

afterEach(() => {
  process.chdir(originalCwd);
  try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ── Basic scanning ─────────────────────────────────────────────────────

describe('getModulesByDepth — basic', () => {
  it('detects modules at root level', () => {
    writeFileSync(join(tmpDir, 'index.ts'), 'export {};');
    writeFileSync(join(tmpDir, 'config.json'), '{}');

    const result = mod.getModulesByDepth({ path: '.' });

    expect(result.error).toBeUndefined();
    expect(result.total_modules).toBeGreaterThanOrEqual(1);
    // Root should be at depth 0
    const rootResult = (typeof result.output === 'string')
      ? result.output
      : JSON.stringify(result.output);
    expect(rootResult).toBeDefined();
  });

  it('detects modules at different depths', () => {
    // Create nested structure with files
    mkdirSync(join(tmpDir, 'src'), { recursive: true });
    mkdirSync(join(tmpDir, 'src', 'components'), { recursive: true });
    writeFileSync(join(tmpDir, 'package.json'), '{}');
    writeFileSync(join(tmpDir, 'src', 'index.ts'), 'export {};');
    writeFileSync(join(tmpDir, 'src', 'components', 'App.tsx'), 'export {};');

    const result = mod.getModulesByDepth({ path: '.' });

    expect(result.error).toBeUndefined();
    expect(result.total_modules).toBeGreaterThanOrEqual(2);
    expect(result.max_depth).toBeGreaterThanOrEqual(1);
  });

  it('excludes system directories (node_modules, .git, etc.)', () => {
    mkdirSync(join(tmpDir, 'src'), { recursive: true });
    mkdirSync(join(tmpDir, 'node_modules', 'dep'), { recursive: true });
    mkdirSync(join(tmpDir, '.git', 'objects'), { recursive: true });
    writeFileSync(join(tmpDir, 'src', 'index.ts'), 'export {};');
    writeFileSync(join(tmpDir, 'node_modules', 'dep', 'index.js'), 'module.exports = {};');

    const result = mod.getModulesByDepth({ path: '.' });

    expect(result.error).toBeUndefined();
    // node_modules and .git should not appear in results
    const output = typeof result.output === 'string' ? result.output : '';
    expect(output).not.toContain('node_modules');
    expect(output).not.toContain('.git');
  });
});

// ── Format options ─────────────────────────────────────────────────────

describe('getModulesByDepth — formats', () => {
  it('returns list format by default', () => {
    writeFileSync(join(tmpDir, 'main.ts'), 'export {};');

    const result = mod.getModulesByDepth({ path: '.' });

    expect(result.format).toBe('list');
    expect(typeof result.output).toBe('string');
  });

  it('returns grouped format when requested', () => {
    mkdirSync(join(tmpDir, 'sub'), { recursive: true });
    writeFileSync(join(tmpDir, 'sub', 'file.ts'), 'export {};');

    const result = mod.getModulesByDepth({ path: '.', format: 'grouped' });

    expect(result.format).toBe('grouped');
    expect(typeof result.output).toBe('string');
    expect(result.output).toContain('Modules by depth');
  });

  it('returns json format when requested', () => {
    mkdirSync(join(tmpDir, 'pkg'), { recursive: true });
    writeFileSync(join(tmpDir, 'pkg', 'file.ts'), 'export {};');

    const result = mod.getModulesByDepth({ path: '.', format: 'json' });

    expect(result.format).toBe('json');
    expect(typeof result.output).toBe('object');
    expect(result.output.max_depth).toBeDefined();
    expect(result.output.modules).toBeDefined();
  });
});

// ── CLAUDE.md detection ────────────────────────────────────────────────

describe('getModulesByDepth — CLAUDE.md', () => {
  it('detects CLAUDE.md presence in modules', () => {
    mkdirSync(join(tmpDir, 'lib'), { recursive: true });
    writeFileSync(join(tmpDir, 'lib', 'main.ts'), 'export {};');
    writeFileSync(join(tmpDir, 'lib', 'CLAUDE.md'), '# Module instructions');

    const result = mod.getModulesByDepth({ path: '.', format: 'list' });

    expect(result.error).toBeUndefined();
    expect(result.output).toContain('has_claude:yes');
  });
});

// ── Error handling ─────────────────────────────────────────────────────

describe('getModulesByDepth — errors', () => {
  it('returns error for non-existent path', () => {
    const result = mod.getModulesByDepth({ path: 'nonexistent' });
    expect(result.error).toContain('not found');
  });

  it('returns error for a file path (not directory)', () => {
    writeFileSync(join(tmpDir, 'file.txt'), 'content');
    const result = mod.getModulesByDepth({ path: 'file.txt' });
    expect(result.error).toContain('Not a directory');
  });

  it('handles empty directory gracefully', () => {
    const emptyDir = join(tmpDir, 'empty');
    mkdirSync(emptyDir);

    const result = mod.getModulesByDepth({ path: 'empty' });

    expect(result.error).toBeUndefined();
    expect(result.total_modules).toBe(0);
  });
});
