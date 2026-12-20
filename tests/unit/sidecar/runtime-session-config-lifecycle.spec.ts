// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  _resetSessionDirCache,
  cleanupOldRuntimeConfigDirs,
  ensureRuntimeConfigDir,
} from '../../../src-tauri/sidecar/query/session-config.mjs'

const DAY_MS = 24 * 60 * 60 * 1000

let testRoot: string
let appDataDir: string
let orionDir: string
let originalVaultRoot: string | undefined

function symlinkDirectory(target: string, linkPath: string): void {
  symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir')
}

function writeSentinel(root: string): { path: string; bytes: Buffer } {
  const path = join(root, 'external-sentinel.bin')
  const bytes = Buffer.from([0, 17, 128, 255])
  mkdirSync(root, { recursive: true })
  writeFileSync(path, bytes)
  return { path, bytes }
}

beforeEach(() => {
  _resetSessionDirCache()
  originalVaultRoot = process.env.ORION_VAULT_ROOT
  delete process.env.ORION_VAULT_ROOT

  testRoot = join(
    tmpdir(),
    `runtime-session-config-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  )
  appDataDir = join(testRoot, 'app-data')
  orionDir = join(testRoot, 'orion')

  mkdirSync(appDataDir, { recursive: true })
  mkdirSync(join(orionDir, 'prompts', 'skills', 'test-skill'), { recursive: true })
  mkdirSync(join(orionDir, 'prompts', 'agents'), { recursive: true })
  writeFileSync(join(orionDir, 'prompts', 'skills', 'test-skill', 'SKILL.md'), '# Test')
  writeFileSync(join(orionDir, 'prompts', 'settings.json'), '{}')
})

afterEach(() => {
  if (originalVaultRoot === undefined) delete process.env.ORION_VAULT_ROOT
  else process.env.ORION_VAULT_ROOT = originalVaultRoot
  try {
    rmSync(testRoot, { recursive: true, force: true })
  } catch {
    // Best-effort test cleanup.
  }
})

describe('runtime-neutral config lifecycle', () => {
  it('removes stale runtime config and invalidates its cache so setup recreates it', () => {
    const conversationId = 'conv-runtime-stale'
    const runtimeDir = ensureRuntimeConfigDir(appDataDir, conversationId, orionDir)
    const old = new Date(Date.now() - 60 * DAY_MS)
    utimesSync(runtimeDir, old, old)

    cleanupOldRuntimeConfigDirs(appDataDir, 30)

    expect(existsSync(runtimeDir)).toBe(false)

    const recreated = ensureRuntimeConfigDir(appDataDir, conversationId, orionDir)
    expect(recreated).toBe(runtimeDir)
    expect(existsSync(join(recreated, 'skills', 'test-skill', 'SKILL.md'))).toBe(true)
    expect(existsSync(join(recreated, 'settings.json'))).toBe(true)
  })

  it('preserves recent runtime config and never scans the legacy sdk-sessions root', () => {
    const runtimeDir = ensureRuntimeConfigDir(appDataDir, 'conv-runtime-recent', orionDir)
    const legacySentinel = join(appDataDir, 'sdk-sessions', 'legacy-conv', 'receipt.bin')
    const legacyBytes = Buffer.from([9, 8, 7, 0, 255])
    mkdirSync(join(appDataDir, 'sdk-sessions', 'legacy-conv'), { recursive: true })
    writeFileSync(legacySentinel, legacyBytes)
    const old = new Date(Date.now() - 60 * DAY_MS)
    utimesSync(join(appDataDir, 'sdk-sessions', 'legacy-conv'), old, old)

    cleanupOldRuntimeConfigDirs(appDataDir, 30)

    expect(existsSync(runtimeDir)).toBe(true)
    expect(readFileSync(legacySentinel)).toEqual(legacyBytes)
  })

  it('keeps cache ownership distinct for the same conversation in two app-data roots', () => {
    const secondAppDataDir = join(testRoot, 'second-app-data')
    mkdirSync(secondAppDataDir)

    const first = ensureRuntimeConfigDir(appDataDir, 'conv-shared-id', orionDir)
    const second = ensureRuntimeConfigDir(secondAppDataDir, 'conv-shared-id', orionDir)

    expect(first).toBe(join(appDataDir, 'session-config', 'conv-shared-id'))
    expect(second).toBe(join(secondAppDataDir, 'session-config', 'conv-shared-id'))
    expect(existsSync(join(second, 'settings.json'))).toBe(true)
  })
})

describe('runtime-neutral config path ownership', () => {
  it('rejects a symlinked direct parent and preserves external sentinel bytes', () => {
    const externalParent = join(testRoot, 'external-parent')
    const sentinel = writeSentinel(externalParent)
    const parentLink = join(testRoot, 'linked-parent')
    symlinkDirectory(externalParent, parentLink)

    expect(() =>
      ensureRuntimeConfigDir(join(parentLink, 'app-data'), 'conv-parent-link', orionDir),
    ).toThrow(/unsafe runtime config path/i)
    expect(readFileSync(sentinel.path)).toEqual(sentinel.bytes)
    expect(existsSync(join(externalParent, 'app-data'))).toBe(false)
  })

  it('rejects a symlinked runtime root and preserves external sentinel bytes', () => {
    const externalRoot = join(testRoot, 'external-runtime-root')
    const sentinel = writeSentinel(externalRoot)
    symlinkDirectory(externalRoot, join(appDataDir, 'session-config'))

    expect(() =>
      ensureRuntimeConfigDir(appDataDir, 'conv-root-link', orionDir),
    ).toThrow(/unsafe runtime config path/i)
    expect(readFileSync(sentinel.path)).toEqual(sentinel.bytes)
    expect(existsSync(join(externalRoot, 'conv-root-link'))).toBe(false)
  })

  it('rejects a symlinked conversation root and preserves external sentinel bytes', () => {
    const runtimeRoot = join(appDataDir, 'session-config')
    const externalConversation = join(testRoot, 'external-conversation')
    const sentinel = writeSentinel(externalConversation)
    mkdirSync(runtimeRoot)
    symlinkDirectory(externalConversation, join(runtimeRoot, 'conv-session-link'))

    expect(() =>
      ensureRuntimeConfigDir(appDataDir, 'conv-session-link', orionDir),
    ).toThrow(/unsafe runtime config path/i)
    expect(readFileSync(sentinel.path)).toEqual(sentinel.bytes)
  })

  it('skips symlinked conversation entries during GC without touching their targets', () => {
    const runtimeRoot = join(appDataDir, 'session-config')
    const externalConversation = join(testRoot, 'external-gc-conversation')
    const sentinel = writeSentinel(externalConversation)
    mkdirSync(runtimeRoot)
    const conversationLink = join(runtimeRoot, 'conv-gc-link')
    symlinkDirectory(externalConversation, conversationLink)
    const old = new Date(Date.now() - 60 * DAY_MS)
    utimesSync(externalConversation, old, old)

    cleanupOldRuntimeConfigDirs(appDataDir, 30)

    expect(existsSync(conversationLink)).toBe(true)
    expect(readFileSync(sentinel.path)).toEqual(sentinel.bytes)
  })

  it('does not follow a linked agents directory when replacing helper.md', () => {
    const conversationId = 'conv-linked-agents'
    const runtimeConversation = join(appDataDir, 'session-config', conversationId)
    const externalAgents = join(testRoot, 'external-agents')
    const externalHelper = join(externalAgents, 'helper.md')
    const externalBytes = Buffer.from([0, 91, 13, 255, 128])

    mkdirSync(runtimeConversation, { recursive: true })
    mkdirSync(externalAgents)
    writeFileSync(externalHelper, externalBytes)
    writeFileSync(join(orionDir, 'prompts', 'agents', 'helper.md'), '# Built-in helper')
    symlinkDirectory(externalAgents, join(runtimeConversation, 'agents'))

    const result = ensureRuntimeConfigDir(appDataDir, conversationId, orionDir)

    expect(readFileSync(externalHelper)).toEqual(externalBytes)
    expect(lstatSync(join(result, 'agents')).isSymbolicLink()).toBe(false)
    expect(readFileSync(join(result, 'agents', 'helper.md'), 'utf8')).toBe('# Built-in helper')
  })

  it('does not follow a linked skills directory when applying a user override', () => {
    const conversationId = 'conv-linked-skills'
    const runtimeConversation = join(appDataDir, 'session-config', conversationId)
    const externalSkills = join(testRoot, 'external-skills')
    const externalSkill = join(externalSkills, 'test-skill')
    const externalSentinel = join(externalSkill, 'immutable.bin')
    const externalBytes = Buffer.from([255, 0, 64, 128, 7])
    const userSkillsDir = join(testRoot, 'user-skills')

    mkdirSync(runtimeConversation, { recursive: true })
    mkdirSync(externalSkill, { recursive: true })
    writeFileSync(join(externalSkill, 'SKILL.md'), '# External skill')
    writeFileSync(externalSentinel, externalBytes)
    mkdirSync(join(userSkillsDir, 'test-skill'), { recursive: true })
    writeFileSync(join(userSkillsDir, 'test-skill', 'SKILL.md'), '# User skill')
    symlinkDirectory(externalSkills, join(runtimeConversation, 'skills'))

    const result = ensureRuntimeConfigDir(
      appDataDir,
      conversationId,
      orionDir,
      userSkillsDir,
    )

    expect(readFileSync(externalSentinel)).toEqual(externalBytes)
    expect(readFileSync(join(externalSkill, 'SKILL.md'), 'utf8')).toBe('# External skill')
    expect(lstatSync(join(result, 'skills')).isSymbolicLink()).toBe(false)
    expect(readFileSync(join(result, 'skills', 'test-skill', 'SKILL.md'), 'utf8')).toBe('# User skill')
  })

  it('atomically replaces a hard-linked merged settings file without changing the external inode', () => {
    const conversationId = 'conv-hard-linked-settings'
    const runtimeConversation = join(appDataDir, 'session-config', conversationId)
    const externalSettings = join(testRoot, 'external-settings.bin')
    const externalBytes = Buffer.from([0, 255, 19, 128, 77, 1])
    const vaultRoot = join(testRoot, 'settings-vault')
    const userSettings = join(vaultRoot, '.orion', 'settings.json')

    process.env.ORION_VAULT_ROOT = vaultRoot
    mkdirSync(runtimeConversation, { recursive: true })
    mkdirSync(join(vaultRoot, '.orion'), { recursive: true })
    writeFileSync(userSettings, JSON.stringify({ hooks: {} }))
    writeFileSync(join(orionDir, 'prompts', 'settings.json'), JSON.stringify({ source: 'built-in' }))
    writeFileSync(externalSettings, externalBytes)
    linkSync(externalSettings, join(runtimeConversation, 'settings.json'))

    const result = ensureRuntimeConfigDir(appDataDir, conversationId, orionDir)
    const mergedSettings = join(result, 'settings.json')

    expect(readFileSync(externalSettings)).toEqual(externalBytes)
    expect(JSON.parse(readFileSync(mergedSettings, 'utf8'))).toMatchObject({ source: 'built-in' })
    expect(statSync(mergedSettings).ino).not.toBe(statSync(externalSettings).ino)
    if (process.platform !== 'win32') {
      expect(statSync(mergedSettings).mode & 0o777).toBe(0o600)
    }
    expect(readdirSync(result).filter(name => name.startsWith('.settings.json.orion-'))).toEqual([])
  })

  it('removes only its attempt-owned settings temp when atomic replacement fails', () => {
    const conversationId = 'conv-settings-replace-failure'
    const runtimeConversation = join(appDataDir, 'session-config', conversationId)
    const vaultRoot = join(testRoot, 'failure-vault')
    const foreignTempName = '.settings.json.orion-foreign.tmp'
    const foreignTemp = join(runtimeConversation, foreignTempName)
    const foreignBytes = Buffer.from([73, 0, 255, 21])

    process.env.ORION_VAULT_ROOT = vaultRoot
    mkdirSync(join(runtimeConversation, 'settings.json'), { recursive: true })
    mkdirSync(join(vaultRoot, '.orion'), { recursive: true })
    writeFileSync(join(vaultRoot, '.orion', 'settings.json'), JSON.stringify({ hooks: {} }))
    writeFileSync(foreignTemp, foreignBytes)

    const result = ensureRuntimeConfigDir(appDataDir, conversationId, orionDir)

    expect(lstatSync(join(result, 'settings.json')).isDirectory()).toBe(true)
    expect(readFileSync(foreignTemp)).toEqual(foreignBytes)
    expect(
      readdirSync(result).filter(
        name => name.startsWith('.settings.json.orion-') && name !== foreignTempName,
      ),
    ).toEqual([])
  })
})
