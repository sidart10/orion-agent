/**
 * CCW Shell & Path Utility Tests
 *
 * Tests for escapeWindowsArg, resolvePath, and validatePath.
 * Ported from CCW shell-escape.ts + path-resolver.ts test suites.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { join } from 'path';
import { mkdirSync, writeFileSync, symlinkSync, rmSync } from 'fs';
import { tmpdir } from 'os';

let shellUtils: any;

beforeEach(async () => {
  vi.resetModules();
  shellUtils = await import('../../../../src-tauri/sidecar/ccw/cli/shell-utils.mjs');
});

// ── escapeWindowsArg ──────────────────────────────────────────────────

describe('escapeWindowsArg', () => {
  it('returns empty-string pair for empty input', () => {
    expect(shellUtils.escapeWindowsArg('')).toBe('""');
  });

  it('passes through simple arguments unchanged', () => {
    expect(shellUtils.escapeWindowsArg('hello')).toBe('hello');
    expect(shellUtils.escapeWindowsArg('foo123')).toBe('foo123');
  });

  it('quotes arguments containing spaces', () => {
    const result = shellUtils.escapeWindowsArg('hello world');
    expect(result).toBe('"hello world"');
  });

  it('quotes arguments containing tabs', () => {
    const result = shellUtils.escapeWindowsArg('hello\tworld');
    expect(result).toBe('"hello\tworld"');
  });

  it('escapes embedded double quotes', () => {
    const result = shellUtils.escapeWindowsArg('say "hi"');
    expect(result).toBe('"say \\"hi\\""');
  });

  it('doubles backslashes before a quote', () => {
    const result = shellUtils.escapeWindowsArg('path\\"end');
    expect(result).toBe('"path\\\\\\"end"');
  });

  it('doubles trailing backslashes when quoting', () => {
    const result = shellUtils.escapeWindowsArg('path with\\');
    expect(result).toBe('"path with\\\\"');
  });

  it('preserves literal backslashes not before a quote', () => {
    const result = shellUtils.escapeWindowsArg('C:\\Users\\test file');
    expect(result).toBe('"C:\\Users\\test file"');
  });

  it('replaces newlines with spaces', () => {
    const result = shellUtils.escapeWindowsArg('line1\nline2');
    expect(result).toBe('"line1 line2"');
  });

  it('replaces CRLF newlines with spaces', () => {
    const result = shellUtils.escapeWindowsArg('line1\r\nline2');
    expect(result).toBe('"line1 line2"');
  });

  it('handles complex mixed case: backslashes, quotes, spaces', () => {
    // arg: a \"b c
    const result = shellUtils.escapeWindowsArg('a \\"b c');
    // Should double the backslash before the quote and also quote the whole thing
    expect(result.startsWith('"')).toBe(true);
    expect(result.endsWith('"')).toBe(true);
  });
});

// ── resolvePath ───────────────────────────────────────────────────────

describe('resolvePath', () => {
  it('returns cwd for empty input', () => {
    expect(shellUtils.resolvePath('')).toBe(process.cwd());
  });

  it('returns cwd for null input', () => {
    expect(shellUtils.resolvePath(null)).toBe(process.cwd());
  });

  it('returns cwd for undefined input', () => {
    expect(shellUtils.resolvePath(undefined)).toBe(process.cwd());
  });

  it('expands tilde to home directory', () => {
    const result = shellUtils.resolvePath('~/Documents');
    const { homedir } = require('os');
    expect(result).toBe(join(homedir(), 'Documents'));
  });

  it('expands bare tilde to home directory', () => {
    const result = shellUtils.resolvePath('~');
    const { homedir } = require('os');
    expect(result).toBe(homedir());
  });

  it('resolves relative paths against cwd', () => {
    const result = shellUtils.resolvePath('foo/bar');
    expect(result).toBe(join(process.cwd(), 'foo', 'bar'));
  });

  it('resolves absolute paths as-is', () => {
    const result = shellUtils.resolvePath('/tmp/test');
    expect(result).toBe('/tmp/test');
  });

  it('normalizes path separators (backslash to forward on non-win)', () => {
    if (process.platform !== 'win32') {
      const result = shellUtils.resolvePath('/tmp\\test\\sub');
      // On non-Windows, backslashes normalized to forward slashes
      expect(result).not.toContain('\\');
    }
  });
});

// ── validatePath ──────────────────────────────────────────────────────

describe('validatePath', () => {
  const testDir = join(tmpdir(), 'shell-utils-test-' + process.pid);
  const subDir = join(testDir, 'sub');
  const testFile = join(subDir, 'file.txt');

  beforeEach(() => {
    mkdirSync(subDir, { recursive: true });
    writeFileSync(testFile, 'test');
  });

  afterEach(() => {
    rmSync(testDir, { recursive: true, force: true });
  });

  it('rejects empty path', () => {
    const result = shellUtils.validatePath('');
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/empty|required/i);
  });

  it('rejects null path', () => {
    const result = shellUtils.validatePath(null);
    expect(result.valid).toBe(false);
  });

  it('rejects paths with null bytes', () => {
    const result = shellUtils.validatePath('/tmp/foo\0bar');
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/control/i);
  });

  it('rejects paths with control characters', () => {
    const result = shellUtils.validatePath('/tmp/foo\x01bar');
    expect(result.valid).toBe(false);
  });

  it('validates a real existing path with mustExist', () => {
    const result = shellUtils.validatePath(testFile, { mustExist: true });
    expect(result.valid).toBe(true);
    expect(result.path).toBe(testFile);
  });

  it('rejects non-existent path when mustExist is true', () => {
    const result = shellUtils.validatePath('/tmp/nonexistent-abc-xyz', { mustExist: true });
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/exist/i);
  });

  it('accepts non-existent path when mustExist is false', () => {
    const result = shellUtils.validatePath('/tmp/nonexistent-abc-xyz', { mustExist: false });
    expect(result.valid).toBe(true);
  });

  it('accepts path within baseDir', () => {
    const result = shellUtils.validatePath(testFile, { baseDir: testDir });
    expect(result.valid).toBe(true);
  });

  it('rejects path traversal outside baseDir', () => {
    const result = shellUtils.validatePath(join(testDir, '..', '..', 'etc', 'passwd'), {
      baseDir: testDir,
    });
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/outside|traversal/i);
  });

  it('rejects symlink that escapes baseDir', () => {
    const linkPath = join(subDir, 'escape-link');
    try {
      symlinkSync('/tmp', linkPath);
    } catch {
      // symlink might fail in some test envs, skip
      return;
    }
    const result = shellUtils.validatePath(linkPath, { baseDir: testDir, mustExist: true });
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/outside|traversal|symlink/i);
  });

  it('allows home-relative paths when allowHome is true', () => {
    const result = shellUtils.validatePath('~/Documents', { allowHome: true });
    expect(result.valid).toBe(true);
    const { homedir } = require('os');
    expect(result.path).toBe(join(homedir(), 'Documents'));
  });

  it('returns resolved path on success', () => {
    const result = shellUtils.validatePath(testFile);
    expect(result.valid).toBe(true);
    expect(result.path).toBeTruthy();
    // Should be an absolute path
    expect(result.path.startsWith('/')).toBe(true);
  });
});
