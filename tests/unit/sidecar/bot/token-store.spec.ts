/**
 * TokenStore Unit Tests
 *
 * Reads bot platform tokens from the vault's .orion directory.
 * Rust is the sole durable writer.
 * All fs operations are mocked.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Use vi.hoisted() so these are available in vi.mock factories (which are hoisted)
const {
  mockReadFileSync,
  mockExistsSync,
  mockRequireVaultRoot,
} = vi.hoisted(() => ({
  mockReadFileSync: vi.fn(),
  mockExistsSync: vi.fn(),
  mockRequireVaultRoot: vi.fn(),
}));

// Mock fs
vi.mock('fs', () => ({
  default: {
    readFileSync: mockReadFileSync,
    existsSync: mockExistsSync,
  },
  readFileSync: mockReadFileSync,
  existsSync: mockExistsSync,
}));

// Mock requireVaultRoot
vi.mock('../../../../src-tauri/sidecar/lib/paths.mjs', () => ({
  requireVaultRoot: mockRequireVaultRoot,
}));

import { TokenStore } from '../../../../src-tauri/sidecar/bot/token-store.mjs';

describe('TokenStore', () => {
  let store: InstanceType<typeof TokenStore>;

  beforeEach(() => {
    vi.clearAllMocks();
    store = new TokenStore();
  });

  // ─── read() ───────────────────────────────────────────────────

  describe('read()', () => {
    it('returns empty object when no vault root', () => {
      mockRequireVaultRoot.mockReturnValue(null);
      expect(store.read()).toEqual({});
    });

    it('returns empty object when file does not exist', () => {
      mockRequireVaultRoot.mockReturnValue('/mock/vault');
      mockExistsSync.mockReturnValue(false);
      expect(store.read()).toEqual({});
    });

    it('returns parsed JSON when file exists', () => {
      mockRequireVaultRoot.mockReturnValue('/mock/vault');
      mockExistsSync.mockReturnValue(true);
      mockReadFileSync.mockReturnValue(
        JSON.stringify({
          telegram: { token: 'tok123', enabled: true },
        })
      );

      const result = store.read();
      expect(result).toEqual({
        telegram: { token: 'tok123', enabled: true },
      });
    });

    it('returns empty object on corrupted JSON', () => {
      mockRequireVaultRoot.mockReturnValue('/mock/vault');
      mockExistsSync.mockReturnValue(true);
      mockReadFileSync.mockReturnValue('not-valid-json{{{');

      expect(store.read()).toEqual({});
    });

    it('reads from correct file path', () => {
      mockRequireVaultRoot.mockReturnValue('/mock/vault');
      mockExistsSync.mockReturnValue(true);
      mockReadFileSync.mockReturnValue('{}');

      store.read();
      expect(mockReadFileSync).toHaveBeenCalledWith(
        expect.stringContaining('.orion/bot-tokens.json'),
        'utf-8'
      );
    });
  });

  it('has no durable mutation API', () => {
    expect('write' in store).toBe(false);
    expect('remove' in store).toBe(false);
  });

  // ─── hasToken() ───────────────────────────────────────────────

  describe('hasToken()', () => {
    it('returns true when platform has a token', () => {
      mockRequireVaultRoot.mockReturnValue('/mock/vault');
      mockExistsSync.mockReturnValue(true);
      mockReadFileSync.mockReturnValue(
        JSON.stringify({
          telegram: { token: 'tok123', enabled: true },
        })
      );

      expect(store.hasToken('telegram')).toBe(true);
    });

    it('returns false when platform is not configured', () => {
      mockRequireVaultRoot.mockReturnValue('/mock/vault');
      mockExistsSync.mockReturnValue(true);
      mockReadFileSync.mockReturnValue(JSON.stringify({}));

      expect(store.hasToken('telegram')).toBe(false);
    });

    it('returns false when platform has empty token', () => {
      mockRequireVaultRoot.mockReturnValue('/mock/vault');
      mockExistsSync.mockReturnValue(true);
      mockReadFileSync.mockReturnValue(
        JSON.stringify({
          telegram: { token: '', enabled: true },
        })
      );

      expect(store.hasToken('telegram')).toBe(false);
    });

    it('returns false when no vault root', () => {
      mockRequireVaultRoot.mockReturnValue(null);
      expect(store.hasToken('telegram')).toBe(false);
    });
  });
});
