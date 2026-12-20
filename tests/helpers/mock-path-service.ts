/**
 * Shared mock for @/lib/path-service
 *
 * Usage in test files:
 *   vi.mock('@/lib/path-service', () => mockPathService())
 *   // or with custom home:
 *   vi.mock('@/lib/path-service', () => mockPathService('/Users/custom'))
 */

import { vi } from 'vitest'

export function mockPathService(home = '/Users/test') {
  return {
    getHomeDir: vi.fn(() => home),
    getOrionRoot: vi.fn(() => `${home}/Orion`),
    getProjectsDir: vi.fn(() => `${home}/Orion/Projects`),
    getAreasDir: vi.fn(() => `${home}/Orion/Areas`),
    getResourcesDir: vi.fn(() => `${home}/Orion/Resources`),
    getArchiveDir: vi.fn(() => `${home}/Orion/Archive`),
    getInboxDir: vi.fn(() => `${home}/Orion/Inbox`),
    resolve: vi.fn((...segs: string[]) => `${home}/Orion/${segs.join('/')}`),
    resolveTilde: vi.fn((p: string) => p.startsWith('~/') ? `${home}/${p.slice(2)}` : p),
    isAbsolutePath: vi.fn((p: string) => {
      if (!p) return false
      if (p.startsWith('/')) return true
      return /^[A-Za-z]:[\\/]/.test(p)
    }),
    resolveVaultPath: vi.fn((p: string) => {
      if (!p) return p
      if (p.startsWith('/')) return p
      if (/^[A-Za-z]:[\\/]/.test(p)) return p
      return `${home}/Orion/${p}`
    }),
    setVaultRoot: vi.fn(),
    isVaultActive: vi.fn(() => true),
    clearVaultRoot: vi.fn(),
    isPathServiceReady: vi.fn(() => true),
    initPathService: vi.fn().mockResolvedValue(undefined),
    _resetPathService: vi.fn(),
    _setHomeDir: vi.fn(),
    META_YAML: '_meta.yaml',
    CLAUDE_MD: 'CLAUDE.md',
    CONFIG_YAML: 'config.yaml',
    ORION_ROOT: 'Orion',
    PROJECTS_DIR: 'Projects',
    AREAS_DIR: 'Areas',
    RESOURCES_DIR: 'Resources',
    ARCHIVE_DIR: 'Archive',
    INBOX_DIR: 'Inbox',
    ORION_SYSTEM_DIR: '.orion',
    buildOrionPath: vi.fn((...segs: string[]) => `Orion/${segs.join('/')}`),
  }
}
