/**
 * Tests for the stdio-safe-env allow-list (Phase 3a stdio hardening).
 *
 * The security contract: a stdio MCP subprocess must NOT inherit Orion's
 * secrets from the sidecar's process.env. Only baseline OS vars + the server's
 * own `env` block reach the child.
 */

import { describe, it, expect } from 'vitest';
import {
  buildSafeStdioEnv,
  isSafeEnvKey,
} from '../../../../src-tauri/sidecar/engine/stdio-safe-env.mjs';

describe('stdio-safe-env', () => {
  describe('isSafeEnvKey', () => {
    it('allows baseline OS vars (case-insensitive)', () => {
      for (const k of ['PATH', 'HOME', 'USER', 'SHELL', 'TMPDIR', 'TERM', 'LANG']) {
        expect(isSafeEnvKey(k)).toBe(true);
      }
      // Windows preserves mixed casing (Path, SystemRoot).
      expect(isSafeEnvKey('Path')).toBe(true);
      expect(isSafeEnvKey('SystemRoot')).toBe(true);
      expect(isSafeEnvKey('APPDATA')).toBe(true);
    });

    it('allows safe key-family prefixes (LC_, XDG_, PROCESSOR_)', () => {
      expect(isSafeEnvKey('LC_CTYPE')).toBe(true);
      expect(isSafeEnvKey('XDG_CONFIG_HOME')).toBe(true);
      expect(isSafeEnvKey('PROCESSOR_ARCHITECTURE')).toBe(true);
    });

    it('denies Orion secrets and credential-bearing vars', () => {
      for (const k of [
        'ANTHROPIC_AUTH_TOKEN',
        'ANTHROPIC_API_KEY',
        'ANTHROPIC_BASE_URL',
        'GEMINI_API_KEY',
        'OPENAI_API_KEY',
        'LANGFUSE_SECRET_KEY',
        'ORION_CONNECTOR_NOTION',
        'ORION_PROXY_URL',
        'FIREBASE_UID',
        'NODE_OPTIONS', // dangerous (code injection vector)
      ]) {
        expect(isSafeEnvKey(k)).toBe(false);
      }
    });
  });

  describe('buildSafeStdioEnv', () => {
    const dirtyEnv = {
      PATH: '/usr/bin:/bin',
      HOME: '/Users/example',
      LC_CTYPE: 'UTF-8',
      ANTHROPIC_AUTH_TOKEN: 'device-secret',
      GEMINI_API_KEY: 'g-secret',
      ORION_CONNECTOR_NOTION: 'notion-key',
      LANGFUSE_SECRET_KEY: 'lf-secret',
      NODE_OPTIONS: '--require /tmp/evil.js',
    };

    it('passes the baseline through and strips every Orion secret', () => {
      const env = buildSafeStdioEnv(undefined, dirtyEnv);
      expect(env.PATH).toBe('/usr/bin:/bin');
      expect(env.HOME).toBe('/Users/example');
      expect(env.LC_CTYPE).toBe('UTF-8');
      // No secret survives.
      expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
      expect(env.GEMINI_API_KEY).toBeUndefined();
      expect(env.ORION_CONNECTOR_NOTION).toBeUndefined();
      expect(env.LANGFUSE_SECRET_KEY).toBeUndefined();
      expect(env.NODE_OPTIONS).toBeUndefined();
    });

    it('merges the server-specified env (its intended key) on top', () => {
      const env = buildSafeStdioEnv({ MY_SERVER_TOKEN: 'abc', PATH: '/custom/bin' }, dirtyEnv);
      // The server's own key is added.
      expect(env.MY_SERVER_TOKEN).toBe('abc');
      // userEnv overrides the baseline on conflict.
      expect(env.PATH).toBe('/custom/bin');
      // ...but still no Orion secret leaks.
      expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    });

    it('coerces userEnv values to strings and skips null/undefined', () => {
      const env = buildSafeStdioEnv(
        { A: 1 as unknown as string, B: null as unknown as string, C: undefined as unknown as string },
        { PATH: '/bin' },
      );
      expect(env.A).toBe('1');
      expect(env.B).toBeUndefined();
      expect(env.C).toBeUndefined();
    });

    it('handles a missing/empty userEnv', () => {
      expect(buildSafeStdioEnv(undefined, { PATH: '/bin' })).toEqual({ PATH: '/bin' });
      expect(buildSafeStdioEnv(null, { PATH: '/bin' })).toEqual({ PATH: '/bin' });
      expect(buildSafeStdioEnv({}, { PATH: '/bin' })).toEqual({ PATH: '/bin' });
    });
  });
});
