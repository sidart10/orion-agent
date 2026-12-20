// @vitest-environment node
/**
 * Tests for session-config.mjs module extraction from handler.mjs.
 *
 * Verifies:
 * 1. All functions are importable from the new module path
 * 2. Re-exports from handler.mjs still work (backward compatibility)
 * 3. Functional correctness is preserved after extraction
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdirSync, writeFileSync, rmSync, existsSync, lstatSync, readlinkSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

// ── Import from NEW module path (session-config.mjs) ──
import {
  ensureSessionConfigDir,
  ensureLink,
  cleanupOldSessionDirs,
  _resetSessionDirCache,
} from '../../../src-tauri/sidecar/query/session-config.mjs'

// ── Import from ORIGINAL module path (handler.mjs re-exports) ──
import {
  ensureSessionConfigDir as handlerEnsureSessionConfigDir,
  ensureLink as handlerEnsureLink,
  cleanupOldSessionDirs as handlerCleanupOldSessionDirs,
  _resetSessionDirCache as handlerResetSessionDirCache,
} from '../../../src-tauri/sidecar/query/handler.mjs'

let testRoot: string
let appDataDir: string
let orionDir: string

beforeEach(() => {
  _resetSessionDirCache()

  testRoot = join(tmpdir(), `session-config-extraction-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  appDataDir = join(testRoot, 'app-data')
  orionDir = join(testRoot, 'orion')

  mkdirSync(join(appDataDir, 'sdk-sessions'), { recursive: true })
  mkdirSync(join(orionDir, 'prompts', 'skills', 'test-skill'), { recursive: true })
  mkdirSync(join(orionDir, 'prompts', 'agents'), { recursive: true })
  writeFileSync(join(orionDir, 'prompts', 'skills', 'test-skill', 'SKILL.md'), '# Test Skill')
  writeFileSync(join(orionDir, 'prompts', 'settings.json'), '{}')
})

afterEach(() => {
  try {
    rmSync(testRoot, { recursive: true, force: true })
  } catch { /* cleanup best effort */ }
})

// ── 1. Direct imports from session-config.mjs ──

describe('session-config.mjs direct imports', () => {
  it('exports ensureSessionConfigDir', () => {
    expect(typeof ensureSessionConfigDir).toBe('function')
  })

  it('exports ensureLink', () => {
    expect(typeof ensureLink).toBe('function')
  })

  it('exports cleanupOldSessionDirs', () => {
    expect(typeof cleanupOldSessionDirs).toBe('function')
  })

  it('exports _resetSessionDirCache', () => {
    expect(typeof _resetSessionDirCache).toBe('function')
  })
})

// ── 2. handler.mjs re-exports are the SAME references ──

describe('handler.mjs re-exports', () => {
  it('ensureSessionConfigDir is the same function', () => {
    expect(handlerEnsureSessionConfigDir).toBe(ensureSessionConfigDir)
  })

  it('ensureLink is the same function', () => {
    expect(handlerEnsureLink).toBe(ensureLink)
  })

  it('cleanupOldSessionDirs is the same function', () => {
    expect(handlerCleanupOldSessionDirs).toBe(cleanupOldSessionDirs)
  })

  it('_resetSessionDirCache is the same function', () => {
    expect(handlerResetSessionDirCache).toBe(_resetSessionDirCache)
  })
})

// ── 3. Functional correctness after extraction ──

describe('functional correctness', () => {
  it('ensureSessionConfigDir creates session dir with skills and settings', () => {
    const result = ensureSessionConfigDir(appDataDir, 'conv-extract-test', orionDir)

    expect(result).toBe(join(appDataDir, 'sdk-sessions', 'conv-extract-test'))
    expect(existsSync(result)).toBe(true)

    // skills/ should exist (symlink or real dir depending on plugin/vault state)
    const skillsLink = join(result, 'skills')
    expect(existsSync(skillsLink)).toBe(true)
    // test-skill should be accessible through the skills path
    expect(existsSync(join(skillsLink, 'test-skill', 'SKILL.md'))).toBe(true)

    // settings.json should exist
    const settingsLink = join(result, 'settings.json')
    expect(existsSync(settingsLink)).toBe(true)
  })

  it('ensureSessionConfigDir is idempotent (cache hit)', () => {
    const first = ensureSessionConfigDir(appDataDir, 'conv-cache-test', orionDir)
    const second = ensureSessionConfigDir(appDataDir, 'conv-cache-test', orionDir)
    expect(first).toBe(second)
  })

  it('_resetSessionDirCache clears the cache', () => {
    const first = ensureSessionConfigDir(appDataDir, 'conv-cache-clear', orionDir)
    _resetSessionDirCache()
    // Second call should recreate (not just return cached path)
    const second = ensureSessionConfigDir(appDataDir, 'conv-cache-clear', orionDir)
    expect(second).toBe(first) // Same path
    // But the function should have run the filesystem setup again (no way to verify directly,
    // but we verify it doesn't crash on re-creation)
  })

  it('ensureSessionConfigDir rejects invalid conversationId', () => {
    const result = ensureSessionConfigDir(appDataDir, '../../../etc', orionDir)
    expect(result).toBe(join(orionDir, 'prompts'))
  })

  it('ensureLink creates a symlink', () => {
    const target = join(testRoot, 'link-target')
    const linkPath = join(testRoot, 'link-path')
    mkdirSync(target, { recursive: true })

    ensureLink(target, linkPath, { isDir: true, isWindows: false })

    expect(existsSync(linkPath)).toBe(true)
    expect(lstatSync(linkPath).isSymbolicLink()).toBe(true)
    expect(readlinkSync(linkPath)).toBe(target)
  })

  it('ensureLink is idempotent', () => {
    const target = join(testRoot, 'link-target-idem')
    const linkPath = join(testRoot, 'link-path-idem')
    mkdirSync(target, { recursive: true })

    ensureLink(target, linkPath, { isDir: true, isWindows: false })
    // Should not throw on second call
    ensureLink(target, linkPath, { isDir: true, isWindows: false })

    expect(lstatSync(linkPath).isSymbolicLink()).toBe(true)
  })

  // Only cron_ dirs age out (default 7 days); interactive dirs are kept
  // unconditionally as forensic evidence (session-config.mjs cleanupOldSessionDirs).
  it('cleanupOldSessionDirs removes old cron dirs but keeps old interactive dirs', () => {
    const { utimesSync } = require('fs')
    const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000)
    const oldCronDir = join(appDataDir, 'sdk-sessions', 'cron_old-job')
    const oldInteractiveDir = join(appDataDir, 'sdk-sessions', 'old-session')
    for (const dir of [oldCronDir, oldInteractiveDir]) {
      mkdirSync(dir, { recursive: true })
      utimesSync(dir, tenDaysAgo, tenDaysAgo)
    }

    cleanupOldSessionDirs(appDataDir, 30)

    expect(existsSync(oldCronDir)).toBe(false)
    expect(existsSync(oldInteractiveDir)).toBe(true)
  })

  it('cleanupOldSessionDirs preserves recent dirs', () => {
    const recentDir = join(appDataDir, 'sdk-sessions', 'recent-session')
    mkdirSync(recentDir, { recursive: true })
    // mtime is "now" by default — should be preserved

    cleanupOldSessionDirs(appDataDir, 30)

    expect(existsSync(recentDir)).toBe(true)
  })
})
