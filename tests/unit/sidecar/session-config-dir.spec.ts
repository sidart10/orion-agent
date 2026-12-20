// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdirSync, writeFileSync, symlinkSync, rmSync, existsSync, readlinkSync, readFileSync, readdirSync, statSync, lstatSync, utimesSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import {
  ensureSessionConfigDir,
  ensureLink,
  cleanupOldSessionDirs,
  cleanupDeadWeight,
  _resetSessionDirCache,
} from '../../../src-tauri/sidecar/query/handler.mjs'

// Create isolated temp dirs for each test
let testRoot: string
let appDataDir: string
let orionDir: string

beforeEach(() => {
  // Reset the module-level session dir cache to prevent test state leaking
  _resetSessionDirCache()

  testRoot = join(tmpdir(), `session-config-test-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  appDataDir = join(testRoot, 'app-data')
  orionDir = join(testRoot, 'orion')

  // Create the base directories
  mkdirSync(join(appDataDir, 'sdk-sessions'), { recursive: true })
  mkdirSync(join(orionDir, 'prompts', 'skills', 'test-skill'), { recursive: true })
  writeFileSync(join(orionDir, 'prompts', 'skills', 'test-skill', 'SKILL.md'), '# Test')
  writeFileSync(join(orionDir, 'prompts', 'settings.json'), '{}')
})

afterEach(() => {
  try {
    rmSync(testRoot, { recursive: true, force: true })
  } catch { /* cleanup best effort */ }
})

// ── ensureSessionConfigDir ──────────────────────────────────────────────────

describe('ensureSessionConfigDir', () => {
  it('creates per-session dir with skills and settings symlink', () => {
    const result = ensureSessionConfigDir(appDataDir, 'conv-123', orionDir)

    expect(result).toBe(join(appDataDir, 'sdk-sessions', 'conv-123'))
    expect(existsSync(result)).toBe(true)

    // skills/ should exist and contain the built-in skills (via symlink or per-skill links)
    const skillsLink = join(result, 'skills')
    expect(existsSync(skillsLink)).toBe(true)
    // Built-in skills should be accessible
    expect(existsSync(join(skillsLink, 'test-skill', 'SKILL.md'))).toBe(true)

    // settings.json should be a symlink to prompts/settings.json
    const settingsLink = join(result, 'settings.json')
    expect(existsSync(settingsLink)).toBe(true)
    expect(lstatSync(settingsLink).isSymbolicLink()).toBe(true)
  })

  it('is idempotent — calling twice returns same path', () => {
    const first = ensureSessionConfigDir(appDataDir, 'conv-idem', orionDir)
    const second = ensureSessionConfigDir(appDataDir, 'conv-idem', orionDir)
    expect(first).toBe(second)
    // Skills symlink should still work
    expect(existsSync(join(first, 'skills', 'test-skill', 'SKILL.md'))).toBe(true)
  })

  it('rejects path-unsafe conversationId (path traversal)', () => {
    const result = ensureSessionConfigDir(appDataDir, '../../../etc', orionDir)
    // Should fallback to prompts/
    expect(result).toBe(join(orionDir, 'prompts'))
  })

  it('rejects conversationId with dots', () => {
    const result = ensureSessionConfigDir(appDataDir, 'foo..bar', orionDir)
    expect(result).toBe(join(orionDir, 'prompts'))
  })

  it('rejects conversationId with slashes', () => {
    const result = ensureSessionConfigDir(appDataDir, 'foo/bar', orionDir)
    expect(result).toBe(join(orionDir, 'prompts'))
  })

  it('rejects conversationId exceeding length limit', () => {
    const longId = 'a'.repeat(201)
    const result = ensureSessionConfigDir(appDataDir, longId, orionDir)
    expect(result).toBe(join(orionDir, 'prompts'))
  })

  it('accepts valid conversationId patterns', () => {
    const valid = ['conv-123', 'abc_def', 'cron_job-5', 'UPPER-case-42']
    for (const id of valid) {
      const result = ensureSessionConfigDir(appDataDir, id, orionDir)
      expect(result).toBe(join(appDataDir, 'sdk-sessions', id))
    }
  })

  it('handles missing settings.json gracefully', () => {
    // Remove settings.json
    rmSync(join(orionDir, 'prompts', 'settings.json'))

    const result = ensureSessionConfigDir(appDataDir, 'no-settings', orionDir)
    expect(existsSync(result)).toBe(true)
    // Skills symlink should still exist
    expect(existsSync(join(result, 'skills'))).toBe(true)
    // settings.json should NOT exist (no target to link to)
    expect(existsSync(join(result, 'settings.json'))).toBe(false)
  })

  it('skills are discoverable through the symlink', () => {
    const result = ensureSessionConfigDir(appDataDir, 'skill-test', orionDir)
    const skillMd = readFileSync(join(result, 'skills', 'test-skill', 'SKILL.md'), 'utf8')
    expect(skillMd).toBe('# Test')
  })
})

// ── ensureLink ──────────────────────────────────────────────────────────────

describe('ensureLink', () => {
  it('creates a symlink when path does not exist', () => {
    const target = join(orionDir, 'prompts', 'skills')
    const linkPath = join(testRoot, 'new-link')

    ensureLink(target, linkPath, { isDir: true, isWindows: false })

    expect(lstatSync(linkPath).isSymbolicLink()).toBe(true)
    expect(readlinkSync(linkPath)).toBe(target)
  })

  it('is a no-op when healthy symlink exists', () => {
    const target = join(orionDir, 'prompts', 'skills')
    const linkPath = join(testRoot, 'existing-link')

    symlinkSync(target, linkPath)
    const mtimeBefore = lstatSync(linkPath).mtimeMs

    // Small delay to ensure different mtime if recreated
    ensureLink(target, linkPath, { isDir: true, isWindows: false })

    // Symlink should not have been recreated
    expect(lstatSync(linkPath).isSymbolicLink()).toBe(true)
  })

  it('repairs a dangling symlink', () => {
    const target = join(testRoot, 'gone-target')
    const linkPath = join(testRoot, 'dangling-link')

    // Create target, symlink to it, then delete target
    mkdirSync(target)
    symlinkSync(target, linkPath)
    rmSync(target, { recursive: true })

    // Symlink is now dangling
    expect(existsSync(linkPath)).toBe(false) // follows symlink — target gone
    expect(lstatSync(linkPath).isSymbolicLink()).toBe(true) // but link itself exists

    // Now repair it with a new target
    const newTarget = join(orionDir, 'prompts', 'skills')
    ensureLink(newTarget, linkPath, { isDir: true, isWindows: false })

    expect(existsSync(linkPath)).toBe(true)
    expect(readlinkSync(linkPath)).toBe(newTarget)
  })

  it('leaves non-symlink files alone', () => {
    const linkPath = join(testRoot, 'real-file')
    writeFileSync(linkPath, 'real content')

    const target = join(orionDir, 'prompts', 'skills')
    ensureLink(target, linkPath, { isDir: true, isWindows: false })

    // Should NOT have been replaced — real file preserved
    expect(lstatSync(linkPath).isSymbolicLink()).toBe(false)
    expect(readFileSync(linkPath, 'utf8')).toBe('real content')
  })

  it('leaves non-symlink directories alone', () => {
    const linkPath = join(testRoot, 'real-dir')
    mkdirSync(linkPath)
    writeFileSync(join(linkPath, 'marker.txt'), 'keep')

    const target = join(orionDir, 'prompts', 'skills')
    ensureLink(target, linkPath, { isDir: true, isWindows: false })

    // Should NOT have been replaced — real dir preserved
    expect(lstatSync(linkPath).isSymbolicLink()).toBe(false)
    expect(existsSync(join(linkPath, 'marker.txt'))).toBe(true)
  })

  it('handles EEXIST race condition gracefully', () => {
    const target = join(orionDir, 'prompts', 'skills')
    const linkPath = join(testRoot, 'race-link')

    // Pre-create the symlink to simulate race
    symlinkSync(target, linkPath)

    // Remove it to trick lstatSync, then re-create before symlinkSync runs
    // (We can't truly simulate a race, but we test that EEXIST is caught)
    rmSync(linkPath)

    // This should succeed even if another process created it between check and create
    ensureLink(target, linkPath, { isDir: true, isWindows: false })
    expect(existsSync(linkPath)).toBe(true)
  })
})

// ── cleanupOldSessionDirs ───────────────────────────────────────────────────

describe('cleanupOldSessionDirs', () => {
  it('RETAINS interactive session dirs no matter how old (Spec 9 Task 16)', () => {
    // This asserted the opposite until Spec 9 Task 16. The interactive tier's
    // safety rested on ensureSessionConfigDir() touching each dir's mtime on
    // use; Spec 9 removed that call's last production caller (9460d3416) when
    // interactive queries moved to Pi. With no refresher, mtime stops meaning
    // "unused" and EVERY legacy dir crosses the cutoff — so an age GC running
    // at module load on every sidecar start would silently delete the Claude
    // JSONL that migration 0061 and sessions/legacy-session-bridge.mjs both
    // promise to preserve ("probe/forensic input only ... NEVER deleted").
    const sessionsRoot = join(appDataDir, 'sdk-sessions')
    const ancient = join(sessionsRoot, 'conv_ancient')
    mkdirSync(ancient, { recursive: true })
    writeFileSync(join(ancient, 'test.txt'), 'legacy transcript')
    const recent = join(sessionsRoot, 'conv_recent')
    mkdirSync(recent, { recursive: true })
    writeFileSync(join(recent, 'test.txt'), 'new')

    const sixtyDaysAgo = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000)
    utimesSync(ancient, sixtyDaysAgo, sixtyDaysAgo)

    cleanupOldSessionDirs(appDataDir, 30)

    expect(existsSync(ancient), 'legacy evidence must survive the age GC').toBe(true)
    expect(existsSync(recent)).toBe(true)
  })

  it('still ages out disposable cron_* dirs at cronMaxAgeDays', () => {
    // The cron tier is genuinely disposable and keeps its GC — the fix above
    // must not turn this function into a no-op.
    const sessionsRoot = join(appDataDir, 'sdk-sessions')
    const oldCron = join(sessionsRoot, 'cron_old')
    mkdirSync(oldCron, { recursive: true })
    writeFileSync(join(oldCron, 'test.txt'), 'disposable')
    const freshCron = join(sessionsRoot, 'cron_fresh')
    mkdirSync(freshCron, { recursive: true })

    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
    utimesSync(oldCron, thirtyDaysAgo, thirtyDaysAgo)

    cleanupOldSessionDirs(appDataDir, 30, 7)

    expect(existsSync(oldCron)).toBe(false)
    expect(existsSync(freshCron)).toBe(true)
  })

  it('does nothing when sdk-sessions/ does not exist', () => {
    const emptyAppData = join(testRoot, 'empty-app-data')
    mkdirSync(emptyAppData)
    // Should not throw
    cleanupOldSessionDirs(emptyAppData, 30)
  })

  it('does nothing when appDataDir is falsy', () => {
    // Should not throw
    cleanupOldSessionDirs('', 30)
    cleanupOldSessionDirs(undefined as any, 30)
  })

  it('keeps dirs newer than maxAgeDays', () => {
    const sessionsRoot = join(appDataDir, 'sdk-sessions')
    const recentDir = join(sessionsRoot, 'recent-session')
    mkdirSync(recentDir, { recursive: true })

    cleanupOldSessionDirs(appDataDir, 30)

    expect(existsSync(recentDir)).toBe(true)
  })

  it('handles individual dir removal failures gracefully', () => {
    const sessionsRoot = join(appDataDir, 'sdk-sessions')
    const dir1 = join(sessionsRoot, 'dir1')
    mkdirSync(dir1, { recursive: true })

    // Should not throw even if individual removal fails
    // (We can't easily simulate this, but verify no-throw behavior)
    cleanupOldSessionDirs(appDataDir, 30)
  })
})

// ── cleanupDeadWeight (Phase 0) ─────────────────────────────────────────────

describe('cleanupDeadWeight', () => {
  it('removes real plugins dirs but preserves symlinks', () => {
    const sessionsRoot = join(appDataDir, 'sdk-sessions')
    const realSession = join(sessionsRoot, 'conv_adhoc-real')
    const symlinkSession = join(sessionsRoot, 'conv_adhoc-sym')
    const sharedPlugins = join(appDataDir, 'shared-plugins')

    mkdirSync(join(realSession, 'plugins', 'marketplaces'), { recursive: true })
    mkdirSync(sharedPlugins, { recursive: true })
    mkdirSync(symlinkSession, { recursive: true })
    symlinkSync(sharedPlugins, join(symlinkSession, 'plugins'))

    cleanupDeadWeight(appDataDir)

    // Real dir removed
    expect(existsSync(join(realSession, 'plugins'))).toBe(false)
    // Symlink preserved
    expect(lstatSync(join(symlinkSession, 'plugins')).isSymbolicLink()).toBe(true)
    // Marker written
    expect(existsSync(join(appDataDir, '.cleanup-v1-done'))).toBe(true)
  })

  it('skips if marker already exists', () => {
    const sessionsRoot = join(appDataDir, 'sdk-sessions')
    const realSession = join(sessionsRoot, 'conv_adhoc-marker-test')
    mkdirSync(join(realSession, 'plugins', 'marketplaces'), { recursive: true })

    // Pre-create marker
    writeFileSync(join(appDataDir, '.cleanup-v1-done'), '{}')

    cleanupDeadWeight(appDataDir)

    // Real dir should NOT be removed (marker existed)
    expect(existsSync(join(realSession, 'plugins'))).toBe(true)
  })
})

// ── Tiered GC (Phase 3) ────────────────────────────────────────────────────

describe('cleanupOldSessionDirs (tiered)', () => {
  it('uses shorter cutoff for cron sessions', () => {
    const sessionsRoot = join(appDataDir, 'sdk-sessions')
    const cronDir = join(sessionsRoot, 'cron_extraction_abc')
    const interactiveDir = join(sessionsRoot, 'conv_adhoc-xyz')
    mkdirSync(cronDir, { recursive: true })
    mkdirSync(interactiveDir, { recursive: true })

    // Set both to 10 days old
    const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000)
    utimesSync(cronDir, tenDaysAgo, tenDaysAgo)
    utimesSync(interactiveDir, tenDaysAgo, tenDaysAgo)

    // GC with: interactive=30d, cron=7d
    cleanupOldSessionDirs(appDataDir, 30, 7)

    // Cron (10d > 7d cutoff) → removed
    expect(existsSync(cronDir)).toBe(false)
    // Interactive (10d < 30d cutoff) → preserved
    expect(existsSync(interactiveDir)).toBe(true)
  })

  it('preserves recent cron sessions within cutoff', () => {
    const sessionsRoot = join(appDataDir, 'sdk-sessions')
    const recentCron = join(sessionsRoot, 'cron_heartbeat_new')
    mkdirSync(recentCron, { recursive: true })

    // Set to 3 days old (within 7d cron cutoff)
    const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000)
    utimesSync(recentCron, threeDaysAgo, threeDaysAgo)

    cleanupOldSessionDirs(appDataDir, 30, 7)

    expect(existsSync(recentCron)).toBe(true)
  })
})

// ── Cron mtime skip (Phase 3) ──────────────────────────────────────────────

describe('ensureSessionConfigDir cron mtime behavior', () => {
  it('does not touch mtime for cron sessions', () => {
    const cronId = 'cron_extraction_test'
    const sessionDir = ensureSessionConfigDir(appDataDir, cronId, orionDir)
    _resetSessionDirCache()

    // Set mtime to 5 days ago
    const fiveDaysAgo = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000)
    utimesSync(sessionDir, fiveDaysAgo, fiveDaysAgo)

    // Re-run setup (cache miss, but all symlinks healthy)
    ensureSessionConfigDir(appDataDir, cronId, orionDir)

    // mtime should NOT be updated (still ~5 days ago)
    const stat = statSync(sessionDir)
    expect(stat.mtimeMs).toBeLessThan(Date.now() - 4 * 24 * 60 * 60 * 1000)
  })

  it('does touch mtime for interactive sessions', () => {
    const convId = 'conv_adhoc-mtime-test'
    const sessionDir = ensureSessionConfigDir(appDataDir, convId, orionDir)
    _resetSessionDirCache()

    // Set mtime to 5 days ago
    const fiveDaysAgo = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000)
    utimesSync(sessionDir, fiveDaysAgo, fiveDaysAgo)

    // Re-run setup (cache miss)
    ensureSessionConfigDir(appDataDir, convId, orionDir)

    // mtime SHOULD be updated (touched to now)
    const stat = statSync(sessionDir)
    expect(stat.mtimeMs).toBeGreaterThan(Date.now() - 60 * 1000)
  })
})
