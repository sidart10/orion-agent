/**
 * Tests for engine/pi-sandbox/path-policy.mjs
 *
 * Covers: tilde expansion, pattern matching (basename + glob + directory
 * scope), path traversal detection, symlink escape detection, session grants,
 * hard-block semantics (denyWrite always wins).
 */

import { describe, it, expect } from 'vitest';
import {
  expandTilde,
  assertSandboxPath,
  matchesPattern,
  isAllowedRead,
  checkAllowedRead,
  isAllowedWrite,
  SandboxViolationError,
} from '../../../../src-tauri/sidecar/engine/pi-sandbox/path-policy.mjs';
import { homedir } from 'os';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync } from 'fs';
import { join } from 'path';

describe('path-policy', () => {
  describe('expandTilde', () => {
    it('expands ~', () => {
      expect(expandTilde('~')).toBe(homedir());
    });
    it('expands ~/path', () => {
      expect(expandTilde('~/foo')).toBe(`${homedir()}/foo`);
    });
    it('leaves other paths alone', () => {
      expect(expandTilde('/tmp/foo')).toBe('/tmp/foo');
    });
    it('handles null/undefined safely', () => {
      expect(expandTilde(null)).toBe(null);
      expect(expandTilde(undefined)).toBe(undefined);
    });
  });

  describe('matchesPattern', () => {
    describe('basename patterns (no path separators)', () => {
      it('.env matches at any depth', () => {
        expect(matchesPattern('/anywhere/.env', ['.env'])).toBe(true);
        expect(matchesPattern('/deep/nested/dir/.env', ['.env'])).toBe(true);
      });
      it('non-matching basename returns false', () => {
        expect(matchesPattern('/x/notes.md', ['.env'])).toBe(false);
      });
    });

    describe('glob patterns', () => {
      it('.env.* matches .env.local', () => {
        expect(matchesPattern('/x/.env.local', ['.env.*'])).toBe(true);
      });
      it('*.pem matches server.pem', () => {
        expect(matchesPattern('/x/server.pem', ['*.pem'])).toBe(true);
      });
      it('**/id_rsa matches nested path', () => {
        expect(matchesPattern('/home/u/.ssh/id_rsa', ['**/id_rsa'])).toBe(true);
      });
    });

    describe('directory-scope (wildcard-free path-shaped)', () => {
      it('/tmp covers /tmp/foo/bar', () => {
        expect(matchesPattern('/tmp/foo/bar.txt', ['/tmp'])).toBe(true);
      });
      it('/tmp does NOT cover /etc/passwd', () => {
        expect(matchesPattern('/etc/passwd', ['/tmp'])).toBe(false);
      });
    });

    describe('empty/missing pattern list', () => {
      it('empty list returns false', () => {
        expect(matchesPattern('/x/.env', [])).toBe(false);
      });
      it('null list returns false', () => {
        expect(matchesPattern('/x/.env', null)).toBe(false);
      });
    });
  });

  describe('assertSandboxPath', () => {
    it('allows path inside root', () => {
      const resolved = assertSandboxPath('/tmp/newfile.txt', '/tmp');
      expect(resolved).toContain('tmp/newfile');
    });

    it('throws on parent-dir traversal', () => {
      // Anchored to the root: a bare relative path resolves against process.cwd(),
      // so it only escapes /tmp when the checkout itself lives outside /tmp.
      expect(() => assertSandboxPath('/tmp/../etc/passwd', '/tmp'))
        .toThrow(SandboxViolationError);
    });

    it('throws on absolute path outside root', () => {
      expect(() => assertSandboxPath('/etc/passwd', '/tmp'))
        .toThrow(SandboxViolationError);
    });

    it('throws on empty/invalid input', () => {
      expect(() => assertSandboxPath('', '/tmp')).toThrow(SandboxViolationError);
      expect(() => assertSandboxPath(null, '/tmp')).toThrow(SandboxViolationError);
    });

    it('rejects sibling-prefix and symlink escapes with real filesystem paths', () => {
      const root = mkdtempSync(join('/tmp', 'orion-path-root-'));
      const sibling = `${root}-sibling`;
      const outside = mkdtempSync(join('/tmp', 'orion-path-outside-'));
      mkdirSync(sibling);
      symlinkSync(outside, join(root, 'escape'));
      try {
        expect(() => assertSandboxPath(join(sibling, 'file.txt'), root))
          .toThrow(SandboxViolationError);
        expect(() => assertSandboxPath(join(root, 'escape', 'file.txt'), root))
          .toThrow(SandboxViolationError);
        expect(realpathSync(root)).not.toBe(realpathSync(outside));
      } finally {
        rmSync(root, { recursive: true, force: true });
        rmSync(sibling, { recursive: true, force: true });
        rmSync(outside, { recursive: true, force: true });
      }
    });

    it('allows a descendant segment whose name begins with two dots', () => {
      const root = mkdtempSync(join('/tmp', 'orion-path-root-'));
      const unusualChild = join(root, '..safe');
      mkdirSync(unusualChild);
      try {
        expect(assertSandboxPath(join(unusualChild, 'file.txt'), root))
          .toBe(join(realpathSync(unusualChild), 'file.txt'));
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  });

  describe('isAllowedWrite — denyWrite hard-block', () => {
    it('denyWrite entry is ALWAYS blocked, even under allowWrite', () => {
      const result = isAllowedWrite('/tmp/.env', {
        allowWrite: ['/tmp'],
        denyWrite: ['.env', '*.pem'],
      });
      expect(result.allowed).toBe(false);
      expect(result.hardBlocked).toBe(true);
    });

    it('allowWrite grants access to non-denied paths', () => {
      const result = isAllowedWrite('/tmp/notes.md', {
        allowWrite: ['/tmp'],
        denyWrite: ['.env'],
      });
      expect(result.allowed).toBe(true);
      expect(result.hardBlocked).toBe(false);
    });

    it('paths outside allowWrite are denied (no hard-block)', () => {
      const result = isAllowedWrite('/etc/foo', {
        allowWrite: ['/tmp'],
        denyWrite: [],
      });
      expect(result.allowed).toBe(false);
      expect(result.hardBlocked).toBe(false);
    });

    it('ssh keys are hard-blocked via **/id_rsa pattern', () => {
      const result = isAllowedWrite('/home/user/.ssh/id_rsa', {
        allowWrite: ['/home/user'],
        denyWrite: ['**/id_rsa', '**/id_ed25519'],
      });
      expect(result.hardBlocked).toBe(true);
    });
  });

  describe('isAllowedRead', () => {
    it('hardDenyRead wins over allowRead', () => {
      const policy = {
        allowRead: ['/work'],
        denyRead: [],
        hardDenyRead: ['.env', '**/.ssh/**'],
      };
      expect(checkAllowedRead('/work/.env', policy)).toMatchObject({
        allowed: false,
        hardBlocked: true,
      });
      expect(isAllowedRead('/work/.env', policy)).toBe(false);
    });

    it('path in allowRead is permitted', () => {
      const ok = isAllowedRead('/tmp/foo.txt', {
        allowRead: ['/tmp'],
        denyRead: [],
      });
      expect(ok).toBe(true);
    });

    it('path not in allowRead returns false (prompt needed)', () => {
      const ok = isAllowedRead('/etc/passwd', {
        allowRead: ['/tmp'],
        denyRead: [],
      });
      expect(ok).toBe(false);
    });

  });
});
