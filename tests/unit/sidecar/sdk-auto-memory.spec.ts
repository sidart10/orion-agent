/**
 * Tests for Phase 0: Enable SDK auto-memory
 *
 * Verifies that:
 * 1. the sidecar no longer disables auto-memory via env var
 * 2. the settings builder sets autoMemoryEnabled: true
 * 3. the settings builder sets autoMemoryDirectory to .orion/memory path
 * 4. prompts/settings.json does not disable auto-memory
 * 5. vault.rs creates .orion/memory subdirectory
 *
 * The settings object originally lived in handler.mjs and moved to
 * query/build-sandbox-and-env.mjs in the F-007 decomposition.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const PROJECT_ROOT = join(__dirname, '../../..')

const handlerSource = readFileSync(
  join(PROJECT_ROOT, 'src-tauri/sidecar/query/handler.mjs'),
  'utf8',
)

const sandboxEnvSource = readFileSync(
  join(PROJECT_ROOT, 'src-tauri/sidecar/query/build-sandbox-and-env.mjs'),
  'utf8',
)

const settingsJson = readFileSync(
  join(PROJECT_ROOT, 'prompts/settings.json'),
  'utf8',
)

const vaultRsSource = readFileSync(
  join(PROJECT_ROOT, 'src-tauri/src/commands/vault.rs'),
  'utf8',
)

describe('SDK auto-memory enablement (Phase 0)', () => {
  describe('handler.mjs env vars', () => {
    it('does NOT set CLAUDE_CODE_DISABLE_AUTO_MEMORY env var', () => {
      expect(handlerSource).not.toContain('CLAUDE_CODE_DISABLE_AUTO_MEMORY')
    })
  })

  describe('build-sandbox-and-env.mjs settings object', () => {
    it('sets autoMemoryEnabled: true in the settings object', () => {
      expect(sandboxEnvSource).toContain('autoMemoryEnabled: true')
    })

    it('sets autoMemoryDirectory to .orion/memory path', () => {
      expect(sandboxEnvSource).toContain('autoMemoryDirectory')
      expect(sandboxEnvSource).toMatch(/\.orion["'],\s*["']memory["']/)
    })

    it('uses userProjectDir when available, falls back to orionHome', () => {
      // The ternary should reference userProjectDir and orionHome
      expect(sandboxEnvSource).toContain('userProjectDir')
      expect(sandboxEnvSource).toContain('orionHome')
    })
  })

  describe('prompts/settings.json', () => {
    it('does NOT contain autoMemoryEnabled: false', () => {
      const parsed = JSON.parse(settingsJson)
      expect(parsed).not.toHaveProperty('autoMemoryEnabled')
    })

    it('is valid JSON after the change', () => {
      expect(() => JSON.parse(settingsJson)).not.toThrow()
    })
  })

  describe('vault.rs .orion subdirectories', () => {
    it('includes "memory" in the orion_subdirs array', () => {
      // The orion_subdirs array should contain "memory"
      const match = vaultRsSource.match(/let\s+orion_subdirs\s*=\s*\[([^\]]+)\]/)
      expect(match).not.toBeNull()
      const subdirs = match![1]
      expect(subdirs).toContain('"memory"')
    })
  })
})
