/**
 * MCP Loader Extraction Tests - TD-009
 *
 * Tests verify the extracted mcp-loader.mjs module works
 * identically to the inline functions in sdk-runner.mjs.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import {
  expandEnvVars,
  serverHasRequiredEnvVars,
} from '../../../src-tauri/sidecar/config/mcp-loader.mjs';

describe('mcp-loader (extracted)', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  describe('expandEnvVars()', () => {
    it('expands ${VAR} syntax', () => {
      process.env.TEST_VAR = 'hello';
      expect(expandEnvVars('${TEST_VAR}')).toBe('hello');
    });

    it('expands $VAR syntax for paths', () => {
      process.env.HOME = '/home/user';
      expect(expandEnvVars('$HOME/.config')).toBe('/home/user/.config');
    });

    it('handles nested objects', () => {
      process.env.API_KEY = 'sk-123';
      const result = expandEnvVars({ key: '${API_KEY}', nested: { val: '${API_KEY}' } });
      expect(result.key).toBe('sk-123');
      expect(result.nested.val).toBe('sk-123');
    });

    it('handles arrays', () => {
      process.env.TEST_VAR = 'val';
      const result = expandEnvVars(['${TEST_VAR}', 'static']);
      expect(result).toEqual(['val', 'static']);
    });

    it('returns non-string primitives unchanged', () => {
      expect(expandEnvVars(42)).toBe(42);
      expect(expandEnvVars(true)).toBe(true);
      expect(expandEnvVars(null)).toBe(null);
    });

    it('replaces missing vars with empty string', () => {
      delete process.env.NONEXISTENT;
      expect(expandEnvVars('${NONEXISTENT}')).toBe('');
    });
  });

  describe('serverHasRequiredEnvVars()', () => {
    it('returns true when all vars exist', () => {
      process.env.MY_API_KEY = 'test';
      const config = { apiKey: '${MY_API_KEY}' };
      expect(serverHasRequiredEnvVars(config)).toBe(true);
    });

    it('returns false when a var is missing', () => {
      delete process.env.MISSING_VAR;
      const config = { apiKey: '${MISSING_VAR}' };
      expect(serverHasRequiredEnvVars(config)).toBe(false);
    });

    it('returns true for configs without env vars', () => {
      const config = { command: 'npx', args: ['server'] };
      expect(serverHasRequiredEnvVars(config)).toBe(true);
    });
  });

});
