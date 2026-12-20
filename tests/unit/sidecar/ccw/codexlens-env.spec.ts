/**
 * CodexLens Env Key Denylist Tests
 *
 * Tests that security-sensitive env keys (PATH, LD_PRELOAD, NODE_OPTIONS, etc.)
 * are rejected when saving codexlens env config, and that legitimate keys
 * (OPENAI_API_KEY, CODEXLENS_EMBED_API_MODEL, etc.) are accepted.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync, existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';

let mod: any;
let tmpDir: string;
let originalHome: string | undefined;

beforeEach(async () => {
  vi.resetModules();
  tmpDir = join(tmpdir(), `ccw-codexlens-env-test-${randomUUID().slice(0, 8)}`);
  mkdirSync(tmpDir, { recursive: true });

  // Redirect HOME so the env file writes to our tmp dir
  originalHome = process.env.HOME;
  process.env.HOME = tmpDir;

  mod = await import('../../../../src-tauri/sidecar/ccw/tools/codexlens-cli.mjs');
});

afterEach(() => {
  if (originalHome !== undefined) {
    process.env.HOME = originalHome;
  }
  try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ── Legitimate keys should succeed ──────────────────────────────────────

describe('codexlens env — allowed keys', () => {
  it('accepts OPENAI_API_KEY', async () => {
    const result = await mod.cmdIndex(['env', '--save', JSON.stringify({
      OPENAI_API_KEY: 'sk-test-12345',
    })]);

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    expect(result.saved).toBe(1);
  });

  it('accepts CODEXLENS_EMBED_API_MODEL', async () => {
    const result = await mod.cmdIndex(['env', '--save', JSON.stringify({
      CODEXLENS_EMBED_API_MODEL: 'text-embedding-3-large',
    })]);

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    expect(result.saved).toBe(1);
  });

  it('accepts multiple legitimate keys at once', async () => {
    const result = await mod.cmdIndex(['env', '--save', JSON.stringify({
      OPENAI_API_KEY: 'sk-test',
      CODEXLENS_EMBED_DIM: '1024',
      CODEXLENS_RERANKER_TOP_K: '10',
    })]);

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    expect(result.saved).toBe(3);
  });
});

// ── Denied keys should return error ─────────────────────────────────────

describe('codexlens env — denied keys', () => {
  it('rejects PATH', async () => {
    const result = await mod.cmdIndex(['env', '--save', JSON.stringify({
      PATH: '/usr/local/bin:/usr/bin',
    })]);

    expect(result.error).toContain('PATH');
    expect(result.error).toContain('not allowed');
  });

  it('rejects LD_PRELOAD', async () => {
    const result = await mod.cmdIndex(['env', '--save', JSON.stringify({
      LD_PRELOAD: '/tmp/evil.so',
    })]);

    expect(result.error).toContain('LD_PRELOAD');
    expect(result.error).toContain('not allowed');
  });

  it('rejects NODE_OPTIONS', async () => {
    const result = await mod.cmdIndex(['env', '--save', JSON.stringify({
      NODE_OPTIONS: '--require /tmp/inject.js',
    })]);

    expect(result.error).toContain('NODE_OPTIONS');
    expect(result.error).toContain('not allowed');
  });

  it('rejects DYLD_INSERT_LIBRARIES', async () => {
    const result = await mod.cmdIndex(['env', '--save', JSON.stringify({
      DYLD_INSERT_LIBRARIES: '/tmp/evil.dylib',
    })]);

    expect(result.error).toContain('DYLD_INSERT_LIBRARIES');
    expect(result.error).toContain('not allowed');
  });

  it('rejects PYTHONPATH', async () => {
    const result = await mod.cmdIndex(['env', '--save', JSON.stringify({
      PYTHONPATH: '/tmp/evil',
    })]);

    expect(result.error).toContain('PYTHONPATH');
    expect(result.error).toContain('not allowed');
  });

  it('rejects HOME', async () => {
    const result = await mod.cmdIndex(['env', '--save', JSON.stringify({
      HOME: '/tmp/fakehome',
    })]);

    expect(result.error).toContain('HOME');
    expect(result.error).toContain('not allowed');
  });

  it('rejects SHELL', async () => {
    const result = await mod.cmdIndex(['env', '--save', JSON.stringify({
      SHELL: '/bin/evil',
    })]);

    expect(result.error).toContain('SHELL');
    expect(result.error).toContain('not allowed');
  });

  it('rejects denied key even when mixed with legitimate keys', async () => {
    const result = await mod.cmdIndex(['env', '--save', JSON.stringify({
      OPENAI_API_KEY: 'sk-test',
      NODE_OPTIONS: '--require /tmp/inject.js',
    })]);

    expect(result.error).toContain('NODE_OPTIONS');
    expect(result.error).toContain('not allowed');
  });
});
