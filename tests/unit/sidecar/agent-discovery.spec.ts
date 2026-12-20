// @vitest-environment node
// Tests for Agent & Skill Discovery Pipeline (P8)
//
// 4-source agent discovery with priority resolution (G0 fix: registry paths):
//   User (.orion/agents) > Plugin (registry paths) > Skill-internal (skills/NAME/agents) > Built-in (prompts/agents)
//
// Plugin skills/agents use registry paths from installed_plugins.json (not broken top-level scan).
// Settings.json merge and security guards.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  mkdirSync,
  writeFileSync,
  rmSync,
  existsSync,
  readlinkSync,
  readFileSync,
  lstatSync,
  readdirSync,
  symlinkSync,
} from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import {
  ensureSessionConfigDir,
  _resetSessionDirCache,
} from '../../../src-tauri/sidecar/query/handler.mjs'

let testRoot: string
let appDataDir: string
let orionDir: string

beforeEach(() => {
  _resetSessionDirCache()

  testRoot = join(
    tmpdir(),
    `agent-discovery-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  )
  appDataDir = join(testRoot, 'app-data')
  orionDir = join(testRoot, 'orion')

  // Create base directories
  mkdirSync(join(appDataDir, 'sdk-sessions'), { recursive: true })

  // Create a skill so the existing skill logic doesn't error
  mkdirSync(join(orionDir, 'prompts', 'skills', 'test-skill'), { recursive: true })
  writeFileSync(join(orionDir, 'prompts', 'skills', 'test-skill', 'SKILL.md'), '# Test')

  // Create agent files in prompts/agents/
  mkdirSync(join(orionDir, 'prompts', 'agents'), { recursive: true })
  writeFileSync(
    join(orionDir, 'prompts', 'agents', 'researcher.md'),
    '---\nname: researcher\ndescription: Research agent\n---\nYou are a researcher.',
  )
  writeFileSync(
    join(orionDir, 'prompts', 'agents', 'coder.md'),
    '---\nname: coder\ndescription: Coding agent\n---\nYou are a coder.',
  )

  // Create settings.json
  writeFileSync(join(orionDir, 'prompts', 'settings.json'), '{}')
})

afterEach(() => {
  try {
    rmSync(testRoot, { recursive: true, force: true })
  } catch {
    /* cleanup best effort */
  }
})

// ── Agent Discovery: Built-in (Source 1) ──────────────────────────────────

describe('ensureSessionConfigDir - built-in agents', () => {
  it('creates agents/ directory with per-file symlinks (always slow path)', () => {
    const result = ensureSessionConfigDir(appDataDir, 'conv-agents-1', orionDir)

    const agentsDir = join(result, 'agents')
    expect(existsSync(agentsDir)).toBe(true)
    // Always per-file linking now (not a single dir symlink)
    expect(lstatSync(agentsDir).isDirectory()).toBe(true)
    expect(lstatSync(agentsDir).isSymbolicLink()).toBe(false)
  })

  it('agent files are discoverable through per-file symlinks', () => {
    const result = ensureSessionConfigDir(appDataDir, 'conv-agents-2', orionDir)

    const researcherMd = readFileSync(join(result, 'agents', 'researcher.md'), 'utf8')
    expect(researcherMd).toContain('You are a researcher')

    const coderMd = readFileSync(join(result, 'agents', 'coder.md'), 'utf8')
    expect(coderMd).toContain('You are a coder')
  })

  it('idempotent — second call does not break agents dir', () => {
    const result1 = ensureSessionConfigDir(appDataDir, 'conv-agents-idem', orionDir)
    _resetSessionDirCache()
    const result2 = ensureSessionConfigDir(appDataDir, 'conv-agents-idem', orionDir)

    expect(result1).toBe(result2)
    expect(existsSync(join(result2, 'agents', 'researcher.md'))).toBe(true)
  })

  it('handles missing agents/ directory gracefully', () => {
    // Remove agents directory
    rmSync(join(orionDir, 'prompts', 'agents'), { recursive: true })

    // Should not throw — agents are optional
    const result = ensureSessionConfigDir(appDataDir, 'conv-no-agents', orionDir)
    expect(existsSync(result)).toBe(true)
    // skills should still work
    expect(existsSync(join(result, 'skills'))).toBe(true)
  })

  it('only links .md files (ignores non-md files like readme.txt)', () => {
    // Add a non-md file
    writeFileSync(join(orionDir, 'prompts', 'agents', 'readme.txt'), 'ignore me')

    const result = ensureSessionConfigDir(appDataDir, 'conv-agents-filter', orionDir)
    const agentsDir = join(result, 'agents')

    // Per-file linking: only .md files should be linked
    expect(existsSync(join(agentsDir, 'researcher.md'))).toBe(true)
    expect(existsSync(join(agentsDir, 'readme.txt'))).toBe(false)
  })
})

// ── Agent Discovery: Skill-internal (Source 2) ────────────────────────────

describe('ensureSessionConfigDir - skill-internal agents', () => {
  it('discovers agents from skills/*/agents/ directories', () => {
    // Create a skill with internal agents
    const skillAgentsDir = join(orionDir, 'prompts', 'skills', 'test-skill', 'agents')
    mkdirSync(skillAgentsDir, { recursive: true })
    writeFileSync(
      join(skillAgentsDir, 'executor.md'),
      '---\nname: executor\n---\nYou execute tasks.',
    )

    const result = ensureSessionConfigDir(appDataDir, 'skill-agents-1', orionDir)

    const agentsDir = join(result, 'agents')
    // Built-in agents present
    expect(existsSync(join(agentsDir, 'researcher.md'))).toBe(true)
    // Skill-internal agent present
    expect(existsSync(join(agentsDir, 'executor.md'))).toBe(true)
    expect(readFileSync(join(agentsDir, 'executor.md'), 'utf8')).toContain('You execute tasks')
  })

  it('skill-internal agent overrides built-in agent of same name', () => {
    // Create skill-internal agent with same name as built-in
    const skillAgentsDir = join(orionDir, 'prompts', 'skills', 'test-skill', 'agents')
    mkdirSync(skillAgentsDir, { recursive: true })
    writeFileSync(
      join(skillAgentsDir, 'researcher.md'),
      '---\nname: researcher\n---\nSkill-internal researcher override.',
    )

    const result = ensureSessionConfigDir(appDataDir, 'skill-override', orionDir)

    const content = readFileSync(join(result, 'agents', 'researcher.md'), 'utf8')
    expect(content).toContain('Skill-internal researcher override')
    expect(content).not.toContain('You are a researcher')
  })
})

// ── Agent Discovery: User agents (Source 4, highest priority) ─────────────

describe('ensureSessionConfigDir - user agents (.orion/agents/)', () => {
  let vaultRoot: string

  beforeEach(() => {
    // Simulate a vault by pointing getOrionHome() to a vault path.
    // Since we can't easily mock getOrionHome(), we create the .orion/agents
    // structure in the default ~/Orion/ path used by getOrionHome().
    // For testing, we'll just verify the code path reads from .orion/agents/.
    // The existing user skills tests use the injected userSkillsDir parameter.
    //
    // Note: User agent discovery reads from getOrionHome()/.orion/agents/
    // which in test environments resolves to ~/Orion/.orion/agents/.
    // We can't easily test this without mocking getOrionHome().
    // Instead, we test the linkAgentFiles behavior indirectly via
    // the skill-internal path (which uses the same function).
  })

  it('user agent would override built-in (verified via code inspection)', () => {
    // Since user agents read from getOrionHome()/.orion/agents/ and we can't
    // easily inject that path in tests, verify the code path exists
    // (session-config.mjs extracted from handler.mjs in TD-008)
    const sessionConfigSource = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/query/session-config.mjs'),
      'utf8',
    )
    // Source 4 should exist with isUserSource flag
    expect(sessionConfigSource).toContain("join(orionHome, '.orion', 'agents')")
    expect(sessionConfigSource).toContain('isUserSource: true')
  })
})

// ── Plugin Discovery: Registry-based (G0 fix) ──

describe('ensureSessionConfigDir - plugin discovery uses registry paths', () => {
  it('plugin skills use registry paths, not broken top-level scan (G0 fix)', () => {
    // (session-config.mjs extracted from handler.mjs in TD-008)
    const sessionConfigSource = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/query/session-config.mjs'),
      'utf8',
    )
    // Old broken top-level scan should be gone
    expect(sessionConfigSource).not.toContain("join(pluginsDir, pluginEntry.name, 'skills')")
    // New approach: read from installed_plugins.json registry
    expect(sessionConfigSource).toContain('installed_plugins.json')
    expect(sessionConfigSource).toContain('[plugin-skills]')
  })

  it('plugin agents use registry paths, not broken top-level scan (G0 fix)', () => {
    // (session-config.mjs extracted from handler.mjs in TD-008)
    const sessionConfigSource = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/query/session-config.mjs'),
      'utf8',
    )
    // Old broken top-level scan should be gone
    expect(sessionConfigSource).not.toContain("join(pluginsDir, pluginEntry.name, 'agents')")
    // New approach: registry-based linking
    expect(sessionConfigSource).toContain('Source 3: Plugin agents')
  })

  // Spec 9 Task 12: the SDK-options plugin-passthrough assertion went with
  // query/build-claude-sdk-options.mjs. Pi coverage lives in
  // tests/unit/sidecar/plugins/dual-engine-plugin-parity.spec.ts
  // (collectPluginMcpServers -> Pi external MCP defs).
})

// ── Settings.json Merge ───────────────────────────────────────────────────

describe('ensureSessionConfigDir - settings.json merge', () => {
  it('links built-in settings.json when no user settings exist (fast path)', () => {
    const result = ensureSessionConfigDir(appDataDir, 'settings-fast', orionDir)

    const settingsPath = join(result, 'settings.json')
    expect(existsSync(settingsPath)).toBe(true)
    expect(lstatSync(settingsPath).isSymbolicLink()).toBe(true)
  })

  it('settings merge code path exists in session-config.mjs', () => {
    // (session-config.mjs extracted from handler.mjs in TD-008)
    const sessionConfigSource = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/query/session-config.mjs'),
      'utf8',
    )
    expect(sessionConfigSource).toContain("join(orionHome, '.orion', 'settings.json')")
    expect(sessionConfigSource).toContain('mergeSettings(builtIn, user)')
    expect(sessionConfigSource).toContain('Merged built-in + user hooks')
  })
})

// ── mergeSettings function ────────────────────────────────────────────────

describe('mergeSettings behavior (tested via source inspection)', () => {
  it('mergeSettings function exists with hook security filtering', () => {
    // (session-config.mjs extracted from handler.mjs in TD-008)
    const sessionConfigSource = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/query/session-config.mjs'),
      'utf8',
    )
    // Verify merge function exists
    expect(sessionConfigSource).toContain('function mergeSettings(builtIn, user)')
    // Verify safe entries filtering (blocks type: "command" hooks from user)
    expect(sessionConfigSource).toContain("h.type === 'command'")
    expect(sessionConfigSource).toContain('safeEntries')
    // Verify no open-ended key override (removed for security)
    expect(sessionConfigSource).not.toContain('merged[key] = value')
  })
})

// ── Security: linkAgentFiles ──────────────────────────────────────────────

describe('ensureSessionConfigDir - agent security guards', () => {
  it('linkAgentFiles rejects symlinks in user source (TIGER-F)', () => {
    // (session-config.mjs extracted from handler.mjs in TD-008)
    const sessionConfigSource = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/query/session-config.mjs'),
      'utf8',
    )
    // Verify the security guard exists
    expect(sessionConfigSource).toContain('opts.isUserSource && entry.isSymbolicLink()')
    expect(sessionConfigSource).toContain('Skipping symlink')
  })
})

// ── Phase 6: Agent Registry Uses Session Dir ──────────────────────────────

describe('query context - agent registry uses session agents dir', () => {
  // F-007 decomposition: the agent-registry scan + sessionConfigDir hoist
  // moved to query/build-query-context.mjs; the env assembly that consumes
  // CLAUDE_CONFIG_DIR moved to query/build-sandbox-and-env.mjs.
  it('agent registry scans sessionConfigDir/agents/ not prompts/agents/', () => {
    const contextSource = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/query/build-query-context.mjs'),
      'utf8',
    )
    // Should reference sessionAgentsDir (from hoisted sessionConfigDir)
    expect(contextSource).toMatch(/join\(sessionConfigDir,\s*["']agents["']\)/)
    expect(contextSource).toContain('readdirSync(sessionAgentsDir)')
  })

  it('CLAUDE_CONFIG_DIR uses hoisted sessionConfigDir', () => {
    const sandboxEnvSource = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/query/build-sandbox-and-env.mjs'),
      'utf8',
    )
    // Should use hoisted value, not inline call
    expect(sandboxEnvSource).toContain('CLAUDE_CONFIG_DIR: sessionConfigDir,')

    // The hoisted computation should exist (in build-query-context.mjs)
    const contextSource = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/query/build-query-context.mjs'),
      'utf8',
    )
    expect(contextSource).toMatch(
      /const sessionConfigDir =\s*\n?\s*appDataDir && options\.conversationId/,
    )
  })

  it('handler.mjs source does not import loadFilesystemAgents', () => {
    const handlerSource = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/query/handler.mjs'),
      'utf8',
    )
    const importLines = handlerSource.split('\n').filter(
      (line: string) => line.startsWith('import') && line.includes('loadFilesystemAgents'),
    )
    expect(importLines).toHaveLength(0)
  })
})

// ── Agent Memory Symlink (P9) ────────────────────────────────────────

describe('ensureSessionConfigDir - agent memory symlink', () => {
  // (session-config.mjs extracted from handler.mjs in TD-008)
  const readSessionConfig = () => readFileSync(
    join(__dirname, '../../../src-tauri/sidecar/query/session-config.mjs'),
    'utf8',
  )

  it('agent-memory symlink code path exists in session-config.mjs', () => {
    const source = readSessionConfig()
    expect(source).toContain("join(orionHome, '.orion', 'agent-memory')")
    expect(source).toContain("join(sessionDir, 'agent-memory')")
    expect(source).toContain('AGENT MEMORY SYMLINK')
  })

  it('agent-memory symlink is guarded by try/catch', () => {
    const source = readSessionConfig()
    // Find the agent-memory section and verify try/catch wrapping
    const agentMemorySection = source.slice(
      source.indexOf('AGENT MEMORY SYMLINK'),
      source.indexOf('Touch the session dir'),
    )
    expect(agentMemorySection).toContain('try {')
    expect(agentMemorySection).toContain('catch (err)')
    expect(agentMemorySection).toContain('[agent-memory] WARN')
  })

  it('agent-memory symlink uses ensureLink with isDir: true', () => {
    const source = readSessionConfig()
    const agentMemorySection = source.slice(
      source.indexOf('AGENT MEMORY SYMLINK'),
      source.indexOf('Touch the session dir'),
    )
    expect(agentMemorySection).toContain('ensureLink(vaultAgentMemoryDir, sessionAgentMemoryDir, { isDir: true, isWindows })')
  })

  it('agent-memory symlink is idempotent (skips if already exists)', () => {
    const source = readSessionConfig()
    const agentMemorySection = source.slice(
      source.indexOf('AGENT MEMORY SYMLINK'),
      source.indexOf('Touch the session dir'),
    )
    // Guard: only creates if session dir doesn't already have it
    expect(agentMemorySection).toContain('!fsExistsSync(sessionAgentMemoryDir)')
  })

  it('agent-memory appears after settings.json merge in execution order', () => {
    const source = readSessionConfig()
    const settingsMergePos = source.indexOf('SETTINGS.JSON MERGE')
    const agentMemoryPos = source.indexOf('AGENT MEMORY SYMLINK')
    const mtimeTouchPos = source.indexOf('Touch the session dir')

    expect(settingsMergePos).toBeGreaterThan(-1)
    expect(agentMemoryPos).toBeGreaterThan(settingsMergePos)
    expect(mtimeTouchPos).toBeGreaterThan(agentMemoryPos)
  })
})

describe('ensureSessionConfigDir - settings.json scaffold (P9)', () => {
  it('settings merge with empty user settings returns built-in unchanged', () => {
    // When .orion/settings.json exists but is empty {}, the merge
    // should produce identical output to built-in alone (fast path)
    // (session-config.mjs extracted from handler.mjs in TD-008)
    const sessionConfigSource = readFileSync(
      join(__dirname, '../../../src-tauri/sidecar/query/session-config.mjs'),
      'utf8',
    )
    // Verify the fast path exists: no user settings -> link built-in
    expect(sessionConfigSource).toContain('!hasUserSettings')
    expect(sessionConfigSource).toContain('ensureLink(builtInSettings, mergedSettingsPath')
  })

  it('vault.rs scaffolds .orion/settings.json', () => {
    const vaultSource = readFileSync(
      join(__dirname, '../../../src-tauri/src/commands/vault.rs'),
      'utf8',
    )
    expect(vaultSource).toContain('settings_path')
    expect(vaultSource).toContain('settings.json')
    expect(vaultSource).toContain('settings_path.exists()')
    // Scaffold is empty JSON object
    expect(vaultSource).toContain('\"{}\\n\"')
  })
})

describe('ensureSessionConfigDir - empty vault dirs do not break setup', () => {
  it('empty .orion/agents/ and .orion/skills/ do not cause errors', () => {
    // ensureSessionConfigDir should succeed even without any user customization
    // (no user agents, no user skills, no plugins)
    const result = ensureSessionConfigDir(appDataDir, 'conv-empty-vault', orionDir)

    expect(existsSync(result)).toBe(true)
    expect(existsSync(join(result, 'skills'))).toBe(true)
    expect(existsSync(join(result, 'agents'))).toBe(true)
    expect(existsSync(join(result, 'settings.json'))).toBe(true)
  })
})

// ── Helper Functions ──────────────────────────────────────────────────────

describe('helper functions exist in session-config.mjs', () => {
  // (session-config.mjs extracted from handler.mjs in TD-008)
  const readSessionConfig = () => readFileSync(
    join(__dirname, '../../../src-tauri/sidecar/query/session-config.mjs'),
    'utf8',
  )

  it('linkAgentFiles helper function exists', () => {
    expect(readSessionConfig()).toContain('function linkAgentFiles(sourceDir, targetDir, isWindows')
  })

  it('rewriteVaultPaths helper function exists', () => {
    expect(readSessionConfig()).toContain('function rewriteVaultPaths(sessionSubDir, entityType, writeBoundary)')
  })

  it('mergeSettings helper function exists', () => {
    expect(readSessionConfig()).toContain('function mergeSettings(builtIn, user)')
  })

  it('ensureLink has Windows file copy fallback', () => {
    const source = readSessionConfig()
    expect(source).toContain('isWindows && !isDir')
    expect(source).toContain('copyFileSync(target, linkPath)')
  })
})

// ── Discovery Priority ───────────────────────────────────────────────────

describe('4-source agent discovery priority (G0 fix: registry paths)', () => {
  // (session-config.mjs extracted from handler.mjs in TD-008)
  const readSessionConfig = () => readFileSync(
    join(__dirname, '../../../src-tauri/sidecar/query/session-config.mjs'),
    'utf8',
  )

  it('sources are processed in correct order (built-in, skill-internal, plugin, user)', () => {
    const source = readSessionConfig()

    // G0 fix: plugin agents restored using registry paths (not broken top-level scan)
    const source1 = source.indexOf('Source 1: Built-in agents')
    const source2 = source.indexOf('Source 2: Skill-internal agents')
    const source3 = source.indexOf('Source 3: Plugin agents')
    const source4 = source.indexOf('Source 4: User agents')

    expect(source1).toBeGreaterThan(-1)
    expect(source2).toBeGreaterThan(source1)
    expect(source3).toBeGreaterThan(source2)
    expect(source4).toBeGreaterThan(source3)
  })

  it('skill discovery has correct 3-step priority (built-in, plugin, user)', () => {
    const source = readSessionConfig()

    const step1 = source.indexOf('1. Link built-in skills')
    const step2 = source.indexOf('2. Link plugin skills')
    const step3 = source.indexOf('3. Link user skills')

    expect(step1).toBeGreaterThan(-1)
    expect(step2).toBeGreaterThan(step1)
    expect(step3).toBeGreaterThan(step2)
  })

  it('user skills path points to .orion/skills (not top-level skills/)', () => {
    const source = readSessionConfig()
    expect(source).toContain('userSkillsDirFor(getOrionHome())')
    // Should NOT have the old path
    expect(source).not.toMatch(/join\(getOrionHome\(\),\s*'skills'\)/)
  })
})
