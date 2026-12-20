import { describe, it, expect, beforeEach, vi } from 'vitest'

// Unmock path-service so we test the REAL module (global setup.tsx mocks it)
vi.unmock('@/lib/path-service')

// Mock Tauri's homeDir before importing path-service
vi.mock('@tauri-apps/api/path', () => ({
  homeDir: vi.fn().mockResolvedValue('/Users/test/'),
}))

import {
  initPathService,
  isPathServiceReady,
  getHomeDir,
  getOrionRoot,
  getProjectsDir,
  getAreasDir,
  getResourcesDir,
  getArchiveDir,
  getInboxDir,
  resolve,
  resolveTilde,
  META_YAML,
  CLAUDE_MD,
  CONFIG_YAML,
  ORION_ROOT,
  PROJECTS_DIR,
  AREAS_DIR,
  buildOrionPath,
  _resetPathService,
  _setHomeDir,
} from '@/lib/path-service'

describe('path-service', () => {
  beforeEach(() => {
    _resetPathService()
  })

  describe('initPathService', () => {
    it('resolves and caches home directory', async () => {
      expect(isPathServiceReady()).toBe(false)
      await initPathService()
      expect(isPathServiceReady()).toBe(true)
    })

    it('strips trailing slash from homeDir', async () => {
      await initPathService()
      expect(getHomeDir()).toBe('/Users/test')
    })

    it('is idempotent — double-init is a no-op', async () => {
      await initPathService()
      const first = getHomeDir()
      await initPathService()
      expect(getHomeDir()).toBe(first)
    })
  })

  describe('sync accessors (after init)', () => {
    beforeEach(async () => {
      _setHomeDir('/Users/example')
    })

    it('getHomeDir returns cached home', () => {
      expect(getHomeDir()).toBe('/Users/example')
    })

    it('getOrionRoot returns absolute Orion root', () => {
      expect(getOrionRoot()).toBe('/Users/example/Orion')
    })

    it('getProjectsDir returns absolute Projects path', () => {
      expect(getProjectsDir()).toBe('/Users/example/Orion/Projects')
    })

    it('getAreasDir returns absolute Areas path', () => {
      expect(getAreasDir()).toBe('/Users/example/Orion/Areas')
    })

    it('getResourcesDir returns absolute Resources path', () => {
      expect(getResourcesDir()).toBe('/Users/example/Orion/Resources')
    })

    it('getArchiveDir returns absolute Archive path', () => {
      expect(getArchiveDir()).toBe('/Users/example/Orion/Archive')
    })

    it('getInboxDir returns absolute Inbox path', () => {
      expect(getInboxDir()).toBe('/Users/example/Orion/Inbox')
    })
  })

  describe('resolve', () => {
    beforeEach(() => {
      _setHomeDir('/Users/example')
    })

    it('resolves segments under ~/Orion/', () => {
      expect(resolve('Projects', 'my-proj')).toBe('/Users/example/Orion/Projects/my-proj')
    })

    it('resolves single segment', () => {
      expect(resolve('Inbox')).toBe('/Users/example/Orion/Inbox')
    })

    it('resolves deeply nested path', () => {
      expect(resolve('Resources', 'contacts', 'john.yaml'))
        .toBe('/Users/example/Orion/Resources/contacts/john.yaml')
    })
  })

  describe('resolveTilde', () => {
    beforeEach(() => {
      _setHomeDir('/Users/example')
    })

    it('resolves ~/... to absolute path', () => {
      expect(resolveTilde('~/Documents/file.txt')).toBe('/Users/example/Documents/file.txt')
    })

    it('passes through absolute paths unchanged', () => {
      expect(resolveTilde('/absolute/path')).toBe('/absolute/path')
    })

    it('passes through relative paths unchanged', () => {
      expect(resolveTilde('relative/path')).toBe('relative/path')
    })
  })

  describe('throws before init', () => {
    it('getHomeDir throws if not initialized', () => {
      expect(() => getHomeDir()).toThrow('[PathService] Not initialized')
    })

    it('resolve throws if not initialized', () => {
      expect(() => resolve('Projects')).toThrow('[PathService] Not initialized')
    })
  })

  describe('well-known file constants', () => {
    it('META_YAML equals _meta.yaml', () => {
      expect(META_YAML).toBe('_meta.yaml')
    })

    it('CLAUDE_MD equals CLAUDE.md', () => {
      expect(CLAUDE_MD).toBe('CLAUDE.md')
    })

    it('CONFIG_YAML equals config.yaml', () => {
      expect(CONFIG_YAML).toBe('config.yaml')
    })
  })

  describe('re-exported constants', () => {
    it('ORION_ROOT equals Orion', () => {
      expect(ORION_ROOT).toBe('Orion')
    })

    it('PROJECTS_DIR equals Projects', () => {
      expect(PROJECTS_DIR).toBe('Projects')
    })

    it('AREAS_DIR equals Areas', () => {
      expect(AREAS_DIR).toBe('Areas')
    })

    it('buildOrionPath joins segments under vault root', () => {
      _setHomeDir('/Users/test')
      expect(buildOrionPath('Projects', 'my-proj')).toBe('/Users/test/Orion/Projects/my-proj')
    })
  })

  describe('_setHomeDir (test utility)', () => {
    it('sets home dir for testing', () => {
      _setHomeDir('/custom/home')
      expect(getHomeDir()).toBe('/custom/home')
    })

    it('strips trailing slash', () => {
      _setHomeDir('/custom/home/')
      expect(getHomeDir()).toBe('/custom/home')
    })
  })
})
