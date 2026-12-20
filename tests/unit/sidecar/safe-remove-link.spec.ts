/**
 * Tests for safeRemoveLink helper in session-config.mjs
 *
 * The safeRemoveLink function handles the case where vault path rewriting
 * has replaced a symlink with a real directory. unlinkSync fails with EPERM
 * on directories — safeRemoveLink uses rmSync for directories and unlinkSync
 * for symlinks/files.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  mkdirSync,
  writeFileSync,
  symlinkSync,
  rmSync,
  existsSync,
  lstatSync,
  readdirSync,
} from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import {
  ensureSessionConfigDir,
  _resetSessionDirCache,
} from '../../../src-tauri/sidecar/query/session-config.mjs'

let testRoot: string
let appDataDir: string
let orionDir: string

beforeEach(() => {
  _resetSessionDirCache()
  testRoot = join(tmpdir(), `safe-remove-link-test-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  appDataDir = join(testRoot, 'app-data')
  orionDir = join(testRoot, 'orion')

  mkdirSync(join(appDataDir, 'sdk-sessions'), { recursive: true })
  mkdirSync(join(orionDir, 'prompts', 'skills', 'built-in-skill'), { recursive: true })
  writeFileSync(join(orionDir, 'prompts', 'skills', 'built-in-skill', 'SKILL.md'), '# Built-in')
  writeFileSync(join(orionDir, 'prompts', 'settings.json'), '{}')
})

afterEach(() => {
  try {
    rmSync(testRoot, { recursive: true, force: true })
  } catch { /* cleanup best effort */ }
})

describe('safeRemoveLink via plugin skill re-linking', () => {
  it('re-links plugin skill when existing link is a symlink', () => {
    // Create a plugin with a skill that has the same name as a built-in
    const pluginDir = join(testRoot, 'plugin-a')
    const pluginSkillsDir = join(pluginDir, 'skills', 'shared-skill')
    mkdirSync(pluginSkillsDir, { recursive: true })
    writeFileSync(join(pluginSkillsDir, 'SKILL.md'), '# Plugin version')

    // Write installed_plugins.json registry
    const orionHome = join(testRoot, 'orion-home')
    mkdirSync(join(orionHome, '.orion', 'plugins'), { recursive: true })
    writeFileSync(
      join(orionHome, '.orion', 'plugins', 'installed_plugins.json'),
      JSON.stringify({ plugins: [{ name: 'plugin-a', installPath: pluginDir, enabled: true }] }),
    )

    // Create a pre-existing real directory (simulating vault rewrite)
    // at the link path where the plugin skill will be linked
    const sessionDir = join(appDataDir, 'sdk-sessions', 'conv-eperm')
    const skillsSessionDir = join(sessionDir, 'skills')
    mkdirSync(join(skillsSessionDir, 'shared-skill'), { recursive: true })
    writeFileSync(join(skillsSessionDir, 'shared-skill', 'SKILL.md'), '# Old rewritten')

    // This should NOT throw EPERM — safeRemoveLink handles the directory
    // Mock getOrionHome to return our test path
    const origEnv = process.env.ORION_VAULT_ROOT
    process.env.ORION_VAULT_ROOT = orionHome

    try {
      const result = ensureSessionConfigDir(appDataDir, 'conv-eperm', orionDir)
      expect(result).toBe(sessionDir)
      // The shared-skill should be accessible
      expect(existsSync(join(result, 'skills', 'shared-skill', 'SKILL.md'))).toBe(true)
    } finally {
      process.env.ORION_VAULT_ROOT = origEnv
    }
  })

  it('Claude session config defaults user skills to ORION_VAULT_ROOT/.orion/skills', () => {
    const vaultRoot = join(testRoot, 'vault')
    mkdirSync(join(vaultRoot, '.orion', 'skills', 'canonical-skill'), { recursive: true })
    writeFileSync(join(vaultRoot, '.orion', 'skills', 'canonical-skill', 'SKILL.md'), '# Canonical')
    mkdirSync(join(vaultRoot, 'skills', 'legacy-skill'), { recursive: true })
    writeFileSync(join(vaultRoot, 'skills', 'legacy-skill', 'SKILL.md'), '# Legacy')

    const prevVaultRoot = process.env.ORION_VAULT_ROOT
    process.env.ORION_VAULT_ROOT = vaultRoot

    try {
      const result = ensureSessionConfigDir(appDataDir, 'conv-canonical-user-skills', orionDir)
      expect(existsSync(join(result, 'skills', 'canonical-skill', 'SKILL.md'))).toBe(true)
      expect(existsSync(join(result, 'skills', 'legacy-skill', 'SKILL.md'))).toBe(false)
    } finally {
      if (prevVaultRoot === undefined) delete process.env.ORION_VAULT_ROOT
      else process.env.ORION_VAULT_ROOT = prevVaultRoot
    }
  })

  it('re-links user skill when existing link is a real directory', () => {
    // Create user skills dir with a skill
    const userSkillsDir = join(testRoot, 'user-skills')
    mkdirSync(join(userSkillsDir, 'my-skill'), { recursive: true })
    writeFileSync(join(userSkillsDir, 'my-skill', 'SKILL.md'), '# User skill')

    // Create a pre-existing real directory at the link path
    const sessionDir = join(appDataDir, 'sdk-sessions', 'conv-user-eperm')
    const skillsSessionDir = join(sessionDir, 'skills')
    mkdirSync(join(skillsSessionDir, 'my-skill'), { recursive: true })
    writeFileSync(join(skillsSessionDir, 'my-skill', 'SKILL.md'), '# Old version')

    // This should NOT throw EPERM
    const result = ensureSessionConfigDir(appDataDir, 'conv-user-eperm', orionDir, userSkillsDir)
    expect(result).toBe(sessionDir)

    // The user skill should be linked
    const linkedSkillPath = join(result, 'skills', 'my-skill', 'SKILL.md')
    expect(existsSync(linkedSkillPath)).toBe(true)
  })

  it('handles non-existent link path gracefully (ENOENT)', () => {
    // Create user skills dir with a skill
    const userSkillsDir = join(testRoot, 'user-skills-2')
    mkdirSync(join(userSkillsDir, 'new-skill'), { recursive: true })
    writeFileSync(join(userSkillsDir, 'new-skill', 'SKILL.md'), '# New skill')

    // No pre-existing directory — safeRemoveLink should handle ENOENT
    const result = ensureSessionConfigDir(appDataDir, 'conv-no-exist', orionDir, userSkillsDir)
    expect(result).toBe(join(appDataDir, 'sdk-sessions', 'conv-no-exist'))
    expect(existsSync(join(result, 'skills', 'new-skill', 'SKILL.md'))).toBe(true)
  })
})
