/**
 * Unit tests for resolve-file-path utility.
 * Tests path resolution with project context for ClickableCode/ClickableText.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { resolveFilePath } from '@/lib/chat/resolve-file-path'

vi.mock('@/lib/path-service', () => ({
  getHomeDir: vi.fn(() => '/Users/test'),
  getOrionRoot: vi.fn(() => '/Users/test/Orion/vaults/uid123'),
  isPathServiceReady: vi.fn(() => true),
}))

describe('resolveFilePath', () => {
  describe('tilde resolution', () => {
    it('resolves ~/foo.md to absolute', () => {
      expect(resolveFilePath('~/foo.md', null)).toBe('/Users/test/foo.md')
    })

    it('resolves ~/docs/readme.md', () => {
      expect(resolveFilePath('~/docs/readme.md', null)).toBe('/Users/test/docs/readme.md')
    })

    it('tilde resolution ignores projectDir', () => {
      expect(resolveFilePath('~/foo.md', '/project')).toBe('/Users/test/foo.md')
    })
  })

  describe('absolute passthrough', () => {
    it('passes through absolute path unchanged', () => {
      expect(resolveFilePath('/abs/path.ts', null)).toBe('/abs/path.ts')
    })

    it('absolute path ignores projectDir', () => {
      expect(resolveFilePath('/abs/path.ts', '/project')).toBe('/abs/path.ts')
    })
  })

  describe('relative with project dir', () => {
    it('resolves vault-root PARA paths against the vault, not the active project', () => {
      expect(resolveFilePath(
        'Projects/anime-content-creation/moodboard.html',
        '/Users/test/Orion/vaults/uid123/Projects/anime-content-creation',
      )).toBe('/Users/test/Orion/vaults/uid123/Projects/anime-content-creation/moodboard.html')
    })

    it('resolves relative path against projectDir', () => {
      expect(resolveFilePath('src/foo.ts', '/Users/test/Orion/projects/myproj'))
        .toBe('/Users/test/Orion/projects/myproj/src/foo.ts')
    })

    it('strips ./ prefix before joining', () => {
      expect(resolveFilePath('./src/foo.ts', '/project'))
        .toBe('/project/src/foo.ts')
    })

    it('preserves ../ for OS normalization', () => {
      expect(resolveFilePath('../utils/helper.ts', '/project'))
        .toBe('/project/../utils/helper.ts')
    })

    it('handles bare filename', () => {
      expect(resolveFilePath('package.json', '/project'))
        .toBe('/project/package.json')
    })
  })

  describe('relative without project dir (graceful degradation)', () => {
    it('returns raw path when no projectDir', () => {
      expect(resolveFilePath('src/foo.ts', null)).toBe('src/foo.ts')
    })
  })

  describe('whitespace handling', () => {
    it('trims whitespace', () => {
      expect(resolveFilePath('  /abs/path.ts  ', null)).toBe('/abs/path.ts')
    })

    it('trims before tilde check', () => {
      expect(resolveFilePath('  ~/foo.md  ', null)).toBe('/Users/test/foo.md')
    })
  })
})
