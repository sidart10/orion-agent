/**
 * Tests for engine/pi-sandbox/env-hardening.mjs
 *
 * Covers: dangerous env var removal, PATH hardening (block writable dirs),
 * Orion-internal token stripping.
 */

import { describe, it, expect } from 'vitest';
import {
  validateHostEnv,
  DANGEROUS_ENV_VARS,
} from '../../../../src-tauri/sidecar/engine/pi-sandbox/env-hardening.mjs';
import { PROVIDER_ENV_MAP } from '../../../../src-tauri/sidecar/engine/pi-providers.mjs';

describe('env-hardening', () => {
  describe('validateHostEnv — dangerous var stripping', () => {
    it('strips LD_PRELOAD', () => {
      const out = validateHostEnv({ LD_PRELOAD: '/tmp/bad.so', SAFE: 'ok' });
      expect(out.LD_PRELOAD).toBeUndefined();
      expect(out.SAFE).toBe('ok');
    });

    it('strips all DYLD_* variants', () => {
      const out = validateHostEnv({
        DYLD_INSERT_LIBRARIES: 'x',
        DYLD_LIBRARY_PATH: 'x',
        DYLD_FALLBACK_LIBRARY_PATH: 'x',
        DYLD_FRAMEWORK_PATH: 'x',
      });
      expect(out.DYLD_INSERT_LIBRARIES).toBeUndefined();
      expect(out.DYLD_LIBRARY_PATH).toBeUndefined();
      expect(out.DYLD_FALLBACK_LIBRARY_PATH).toBeUndefined();
      expect(out.DYLD_FRAMEWORK_PATH).toBeUndefined();
    });

    it('strips NODE_OPTIONS and PYTHONPATH', () => {
      const out = validateHostEnv({ NODE_OPTIONS: '--require bad', PYTHONPATH: '/tmp' });
      expect(out.NODE_OPTIONS).toBeUndefined();
      expect(out.PYTHONPATH).toBeUndefined();
    });

    it('strips Orion-internal auth tokens', () => {
      const out = validateHostEnv({
        ANTHROPIC_BASE_URL: 'https://orion-worker',
        ANTHROPIC_AUTH_TOKEN: 'secret',
        ANTHROPIC_API_KEY: 'sk-x',
        LANGFUSE_PUBLIC_KEY: 'pk-x',
        LANGFUSE_SECRET_KEY: 'sk-x',
        DEVICE_ID: 'uuid',
        FIREBASE_UID: 'uid',
      });
      for (const key of [
        'ANTHROPIC_BASE_URL',
        'ANTHROPIC_AUTH_TOKEN',
        'ANTHROPIC_API_KEY',
        'LANGFUSE_PUBLIC_KEY',
        'LANGFUSE_SECRET_KEY',
        'DEVICE_ID',
        'FIREBASE_UID',
      ]) {
        expect(out[key]).toBeUndefined();
      }
    });

    // Pi's bash tool always hands the sidecar's full process.env to the
    // wrapper as caller_env, so every provider key the sidecar holds (Rust
    // injection at spawn + credentials_apply hot-swap) reaches Bash unless it
    // is on the strip list. Drift guard: every PROVIDER_ENV_MAP key.
    it.each(Object.values(PROVIDER_ENV_MAP))('strips the Pi provider key %s', (key) => {
      const out = validateHostEnv({ [key]: 'secret-value', SAFE: 'ok' });
      expect(out[key]).toBeUndefined();
      expect(out.SAFE).toBe('ok');
    });

    it('strips the Azure endpoint that pairs with the Azure provider key', () => {
      const out = validateHostEnv({ AZURE_OPENAI_BASE_URL: 'https://tenant.openai.azure.com' });
      expect(out.AZURE_OPENAI_BASE_URL).toBeUndefined();
    });

    it('strips ORION_CONNECTOR_* dynamic secrets by prefix', () => {
      const out = validateHostEnv({
        ORION_CONNECTOR_NOTION: 'fake-secret-a',
        ORION_CONNECTOR_MCP_LINEAR: 'fake-secret-b',
        SAFE: 'ok',
      });
      expect(out.ORION_CONNECTOR_NOTION).toBeUndefined();
      expect(out.ORION_CONNECTOR_MCP_LINEAR).toBeUndefined();
      expect(out.SAFE).toBe('ok');
    });

    it('does not mutate input', () => {
      const input = { LD_PRELOAD: '/tmp/bad', HOME: '/Users/example' };
      const snapshot = { ...input };
      validateHostEnv(input);
      expect(input).toEqual(snapshot);
    });

    it('preserves standard benign vars', () => {
      const out = validateHostEnv({
        HOME: '/Users/example',
        USER: 'sid',
        SHELL: '/bin/zsh',
        LANG: 'en_US.UTF-8',
      });
      expect(out.HOME).toBe('/Users/example');
      expect(out.USER).toBe('sid');
      expect(out.SHELL).toBe('/bin/zsh');
      expect(out.LANG).toBe('en_US.UTF-8');
    });
  });

  describe('PATH hardening', () => {
    it('strips /tmp from PATH', () => {
      const out = validateHostEnv({
        PATH: '/usr/local/bin:/tmp/mybin:/usr/bin',
      });
      expect(out.PATH).not.toContain('/tmp/mybin');
      expect(out.PATH).toContain('/usr/local/bin');
      expect(out.PATH).toContain('/usr/bin');
    });

    it('strips Downloads from PATH', () => {
      const out = validateHostEnv({
        PATH: '/usr/bin:/Users/example/Downloads/tools:/usr/local/bin',
      });
      expect(out.PATH).not.toContain('Downloads');
    });

    it('keeps legitimate dev paths', () => {
      const out = validateHostEnv({
        PATH: '/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin',
      });
      expect(out.PATH).toContain('/usr/local/bin');
      expect(out.PATH).toContain('/opt/homebrew/bin');
    });
  });

  describe('DANGEROUS_ENV_VARS export', () => {
    it('is frozen', () => {
      expect(Object.isFrozen(DANGEROUS_ENV_VARS)).toBe(true);
    });
    it('includes key entries', () => {
      expect(DANGEROUS_ENV_VARS).toContain('LD_PRELOAD');
      expect(DANGEROUS_ENV_VARS).toContain('NODE_OPTIONS');
      expect(DANGEROUS_ENV_VARS).toContain('DYLD_INSERT_LIBRARIES');
    });
  });
});
