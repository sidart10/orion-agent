/**
 * PairingManager Unit Tests
 *
 * Generates and validates 6-character pairing codes for linking
 * bot platform users to the Orion desktop app.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { randomBytes } from 'crypto';

// Mock vault root and fs for persistence — no vault in test env
vi.mock('../../../../src-tauri/sidecar/lib/paths.mjs', () => ({
  requireVaultRoot: vi.fn(() => null),
}));

// Use vi.hoisted() so mocks are available in vi.mock factories (which are hoisted)
const { mockExistsSync, mockReadFileSync, mockWriteFileSync, mockMkdirSync } = vi.hoisted(() => ({
  mockExistsSync: vi.fn(),
  mockReadFileSync: vi.fn(),
  mockWriteFileSync: vi.fn(),
  mockMkdirSync: vi.fn(),
}));

// Mock fs — provide both default.* and named exports (required for .mjs ESM interop)
vi.mock('fs', () => ({
  default: { existsSync: mockExistsSync, readFileSync: mockReadFileSync, writeFileSync: mockWriteFileSync, mkdirSync: mockMkdirSync },
  existsSync: mockExistsSync,
  readFileSync: mockReadFileSync,
  writeFileSync: mockWriteFileSync,
  mkdirSync: mockMkdirSync,
}));

// We do NOT mock crypto — we use real randomBytes for genuine charset validation.
import { PairingManager } from '../../../../src-tauri/sidecar/bot/pairing.mjs';
import { requireVaultRoot } from '../../../../src-tauri/sidecar/lib/paths.mjs';

// The CHARSET used by pairing.mjs — no 0/O, 1/I/l
const VALID_CHARSET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

describe('PairingManager', () => {
  let pm: InstanceType<typeof PairingManager>;

  beforeEach(() => {
    vi.useFakeTimers();
    // Reset fs mocks to default (no vault, no files) before each test
    vi.mocked(requireVaultRoot).mockReturnValue(null);
    mockExistsSync.mockReset().mockReturnValue(false);
    mockReadFileSync.mockReset().mockReturnValue('[]');
    mockWriteFileSync.mockReset();
    mockMkdirSync.mockReset();
    pm = new PairingManager();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // ─── generateCode() ──────────────────────────────────────────

  describe('generateCode()', () => {
    it('returns a 6-character string', () => {
      const code = pm.generateCode('telegram', 'u1', 'alice', 'chat1');
      expect(typeof code).toBe('string');
      expect(code.length).toBe(6);
    });

    it('uses only characters from the unambiguous charset', () => {
      for (let i = 0; i < 20; i++) {
        const code = pm.generateCode('telegram', `u${i}`, `user${i}`, `chat${i}`);
        for (const ch of code) {
          expect(VALID_CHARSET).toContain(ch);
        }
      }
    });

    it('does not contain ambiguous characters (0, O, 1, I, l)', () => {
      const ambiguous = ['0', 'O', '1', 'I', 'l'];
      for (let i = 0; i < 20; i++) {
        const code = pm.generateCode('telegram', `u${i}`, `user${i}`, `chat${i}`);
        for (const ch of ambiguous) {
          expect(code).not.toContain(ch);
        }
      }
    });

    it('produces unique codes across calls', () => {
      const codes = new Set<string>();
      for (let i = 0; i < 50; i++) {
        const code = pm.generateCode('telegram', `u${i}`, `user${i}`, `chat${i}`);
        codes.add(code);
      }
      expect(codes.size).toBe(50);
    });
  });

  // ─── confirmCode() ───────────────────────────────────────────

  describe('confirmCode()', () => {
    it('with valid code returns pairing info', () => {
      const code = pm.generateCode('telegram', 'u1', 'alice', 'chat1');
      const result = pm.confirmCode(code);

      expect(result).not.toBeNull();
      expect(result!.platform).toBe('telegram');
      expect(result!.platformUserId).toBe('u1');
      expect(result!.platformUsername).toBe('alice');
      expect(result!.platformChatId).toBe('chat1');
      expect(result!.id).toMatch(/^bpair_/);
      expect(result!.confirmedAt).toBeTypeOf('number');
      expect(result!.runtimeEpoch).toBe('pi');
    });

    it('with expired code returns null', () => {
      const code = pm.generateCode('telegram', 'u1', 'alice', 'chat1');

      // Advance past the 5-minute expiry
      vi.advanceTimersByTime(5 * 60 * 1000 + 1);

      const result = pm.confirmCode(code);
      expect(result).toBeNull();
    });

    it('with wrong code returns null', () => {
      pm.generateCode('telegram', 'u1', 'alice', 'chat1');
      const result = pm.confirmCode('XXXXXX');
      expect(result).toBeNull();
    });

    it('normalizes to uppercase (lowercase input accepted)', () => {
      const code = pm.generateCode('telegram', 'u1', 'alice', 'chat1');
      const result = pm.confirmCode(code.toLowerCase());

      expect(result).not.toBeNull();
      expect(result!.platformUserId).toBe('u1');
    });

    it('trims whitespace', () => {
      const code = pm.generateCode('telegram', 'u1', 'alice', 'chat1');
      const result = pm.confirmCode(`  ${code}  `);

      expect(result).not.toBeNull();
      expect(result!.platformUserId).toBe('u1');
    });

    it('code can only be confirmed once', () => {
      const code = pm.generateCode('telegram', 'u1', 'alice', 'chat1');
      const first = pm.confirmCode(code);
      const second = pm.confirmCode(code);

      expect(first).not.toBeNull();
      expect(second).toBeNull();
    });

    it('handles null input gracefully', () => {
      expect(pm.confirmCode(null as unknown as string)).toBeNull();
    });

    it('handles empty string', () => {
      expect(pm.confirmCode('')).toBeNull();
    });

    it('stores null for platformUsername when not provided', () => {
      const code = pm.generateCode('telegram', 'u1', '', 'chat1');
      const result = pm.confirmCode(code);
      expect(result).not.toBeNull();
      expect(result!.platformUsername).toBeNull();
    });
  });

  // ─── isAllowed() ──────────────────────────────────────────────

  describe('isAllowed()', () => {
    it('returns false before confirmation', () => {
      pm.generateCode('telegram', 'u1', 'alice', 'chat1');
      expect(pm.isAllowed('telegram', 'u1')).toBe(false);
    });

    it('returns true after confirmation', () => {
      const code = pm.generateCode('telegram', 'u1', 'alice', 'chat1');
      pm.confirmCode(code);
      expect(pm.isAllowed('telegram', 'u1')).toBe(true);
    });

    it('platform-specific: same user ID on different platform is not allowed', () => {
      const code = pm.generateCode('telegram', 'u1', 'alice', 'chat1');
      pm.confirmCode(code);
      expect(pm.isAllowed('telegram', 'u1')).toBe(true);
      expect(pm.isAllowed('discord', 'u1')).toBe(false);
    });
  });

  // ─── getPairing() / runtime provenance ───────────────────────

  describe('getPairing()', () => {
    it('returns the exact active pairing for a platform user', () => {
      const code = pm.generateCode('telegram', 'u1', 'alice', 'chat1');
      const confirmed = pm.confirmCode(code);

      expect(pm.getPairing('telegram', 'u1')).toBe(confirmed);
      expect(pm.getPairing('discord', 'u1')).toBeNull();
      expect(pm.getPairing('telegram', 'missing')).toBeNull();
    });
  });

  // ─── revoke() ─────────────────────────────────────────────────

  describe('revoke()', () => {
    it('removes user from allowlist', () => {
      const code = pm.generateCode('telegram', 'u1', 'alice', 'chat1');
      const pairing = pm.confirmCode(code)!;
      expect(pm.isAllowed('telegram', 'u1')).toBe(true);

      const revoked = pm.revoke(pairing.id);
      expect(revoked).toBe(true);
      expect(pm.isAllowed('telegram', 'u1')).toBe(false);
    });

    it('returns false for non-existent pairing ID', () => {
      expect(pm.revoke('bpair_nonexistent')).toBe(false);
    });
  });

  // ─── getAllPairings() ─────────────────────────────────────────

  describe('getAllPairings()', () => {
    it('returns empty array when no pairings exist', () => {
      expect(pm.getAllPairings()).toEqual([]);
    });

    it('returns only active (confirmed) pairings', () => {
      // Generate a code but don't confirm it
      pm.generateCode('telegram', 'u1', 'alice', 'chat1');

      // Generate and confirm another
      const code2 = pm.generateCode('discord', 'u2', 'bob', 'chan1');
      pm.confirmCode(code2);

      const pairings = pm.getAllPairings();
      expect(pairings.length).toBe(1);
      expect(pairings[0].platformUserId).toBe('u2');
    });

    it('returns multiple confirmed pairings', () => {
      const code1 = pm.generateCode('telegram', 'u1', 'alice', 'chat1');
      const code2 = pm.generateCode('discord', 'u2', 'bob', 'chan1');
      pm.confirmCode(code1);
      pm.confirmCode(code2);

      expect(pm.getAllPairings().length).toBe(2);
    });
  });

  // ─── Expired code cleanup ────────────────────────────────────

  describe('expired code cleanup', () => {
    it('expired codes are cleaned up on next generateCode call', () => {
      const code1 = pm.generateCode('telegram', 'u1', 'alice', 'chat1');

      // Advance past expiry
      vi.advanceTimersByTime(5 * 60 * 1000 + 1);

      // Generate a new code — triggers cleanup
      pm.generateCode('telegram', 'u2', 'bob', 'chat2');

      // The expired code should be gone
      expect(pm.confirmCode(code1)).toBeNull();
    });

    it('expired codes are cleaned up on confirmCode call', () => {
      pm.generateCode('telegram', 'u1', 'alice', 'chat1');

      vi.advanceTimersByTime(5 * 60 * 1000 + 1);

      // Trying to confirm triggers cleanup first
      const result = pm.confirmCode('ABCDEF');
      expect(result).toBeNull();
    });
  });

  // ─── Persistence ─────────────────────────────────────────────

  describe('persistence', () => {
    it('saves pairings to disk on confirmCode', () => {
      vi.mocked(requireVaultRoot).mockReturnValue('/mock/vault');
      mockExistsSync.mockReturnValue(true);

      const code = pm.generateCode('telegram', 'u1', 'alice', 'chat1');
      pm.confirmCode(code);

      expect(mockWriteFileSync).toHaveBeenCalled();
      const [filePath, content] = mockWriteFileSync.mock.calls.at(-1)!;
      expect(filePath).toContain('bot-pairings.json');
      const parsed = JSON.parse(content as string);
      expect(parsed).toHaveLength(1);
      expect(parsed[0].platformUserId).toBe('u1');
    });

    it('saves pairings to disk on revoke', () => {
      vi.mocked(requireVaultRoot).mockReturnValue('/mock/vault');
      mockExistsSync.mockReturnValue(true);

      const code = pm.generateCode('telegram', 'u1', 'alice', 'chat1');
      const pairing = pm.confirmCode(code)!;
      mockWriteFileSync.mockClear();

      pm.revoke(pairing.id);

      expect(mockWriteFileSync).toHaveBeenCalled();
      const [, content] = mockWriteFileSync.mock.calls.at(-1)!;
      const parsed = JSON.parse(content as string);
      expect(parsed).toHaveLength(0);
    });

    it('loads pairings from disk on construction', () => {
      const stored = [
        { id: 'bpair_1', platform: 'telegram', platformUserId: 'u99', platformUsername: 'alice', platformChatId: 'c1', confirmedAt: 1000 },
      ];
      vi.mocked(requireVaultRoot).mockReturnValue('/mock/vault');
      mockExistsSync.mockImplementation((...args: unknown[]) => String(args[0]).includes('bot-pairings.json'));
      mockReadFileSync.mockReturnValue(JSON.stringify(stored));

      // Create a NEW instance (the beforeEach one was created without vault)
      const freshPm = new PairingManager();
      expect(freshPm.isAllowed('telegram', 'u99')).toBe(true);
      expect(freshPm.getAllPairings()).toHaveLength(1);
    });

    it('keeps old loaded pairings legacy-possible while marking only new confirmations Pi-era', () => {
      const stored = [
        { id: 'bpair_old', platform: 'telegram', platformUserId: 'old-user', platformUsername: 'alice', platformChatId: 'old-chat', confirmedAt: 1000 },
      ];
      vi.mocked(requireVaultRoot).mockReturnValue('/mock/vault');
      mockExistsSync.mockImplementation((...args: unknown[]) =>
        String(args[0]).includes('bot-pairings.json'),
      );
      mockReadFileSync.mockReturnValue(JSON.stringify(stored));
      const freshPm = new PairingManager();

      expect(freshPm.getPairing('telegram', 'old-user')).not.toHaveProperty('runtimeEpoch');

      const code = freshPm.generateCode('discord', 'new-user', 'bob', 'new-chat');
      freshPm.confirmCode(code);
      const [, content] = mockWriteFileSync.mock.calls.at(-1)!;
      const persisted = JSON.parse(content as string);
      expect(persisted.find((entry: { id: string }) => entry.id === 'bpair_old')).not.toHaveProperty(
        'runtimeEpoch',
      );
      expect(
        persisted.find((entry: { platformUserId: string }) => entry.platformUserId === 'new-user'),
      ).toHaveProperty('runtimeEpoch', 'pi');
    });

    it('handles corrupted pairings file gracefully', () => {
      vi.mocked(requireVaultRoot).mockReturnValue('/mock/vault');
      mockExistsSync.mockImplementation((...args: unknown[]) => String(args[0]).includes('bot-pairings.json'));
      mockReadFileSync.mockReturnValue('not valid json{{{');

      const freshPm = new PairingManager();
      expect(freshPm.getAllPairings()).toHaveLength(0);
    });

    it('no-ops when vault is absent', () => {
      vi.mocked(requireVaultRoot).mockReturnValue(null);

      const code = pm.generateCode('telegram', 'u1', 'alice', 'chat1');
      pm.confirmCode(code);

      const pairingWrites = mockWriteFileSync.mock.calls.filter(
        (c: unknown[]) => String(c[0]).includes('bot-pairings.json')
      );
      expect(pairingWrites).toHaveLength(0);
    });
  });
});
