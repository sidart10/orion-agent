/**
 * Register Commands V3 Tests
 * Phase 0: Registry Consolidation -- PARA command renames
 *
 * Tests that register-commands.ts upserts the new short command names
 * (/capture, /triage, /review, /search) instead of /para-* prefixes.
 *
 * Test IDs: RC3-{SEQ}
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}))

// Mock slash-commands IPC — purgeStaleCommands() dynamically imports this
vi.mock('@/lib/ipc/slash-commands', () => ({
  getEnabledCommands: vi.fn().mockResolvedValue([]),
  deleteCommand: vi.fn().mockResolvedValue(undefined),
}))

import { invoke } from '@tauri-apps/api/core'
import { registerSkillCommands, getSkillCommandNames } from '@/lib/para/register-commands'

describe('Register Commands V3: Renamed PARA commands', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  describe('registerSkillCommands', () => {
    it('RC3-001: upserts user-invocable skills, not old /para-* or removed names', async () => {
      vi.mocked(invoke).mockResolvedValue(undefined)

      await registerSkillCommands()

      const call = vi.mocked(invoke).mock.calls[0]
      const commands = (call[1] as any).commands

      const names = commands.map((c: any) => c.name)
      // Current user-invocable skills
      expect(names).toContain('/orion-help')
      expect(names).toContain('/create-resource')
      // blog-post moved to prompts/design-templates/ (no longer a skill command)
      expect(names).not.toContain('/blog-post')

      // Must NOT contain old names or removed commands
      expect(names).not.toContain('/para-capture')
      expect(names).not.toContain('/para-triage')
      expect(names).not.toContain('/para-review')
      expect(names).not.toContain('/para-search')
      // These were removed from registry entirely
      expect(names).not.toContain('/capture')
      expect(names).not.toContain('/triage')
      expect(names).not.toContain('/review')
      expect(names).not.toContain('/search')
    })

    it('RC3-002: preserves each skill dbCategory', async () => {
      vi.mocked(invoke).mockResolvedValue(undefined)

      await registerSkillCommands()

      const call = vi.mocked(invoke).mock.calls[0]
      const commands = (call[1] as any).commands

      expect(commands.find((command: any) => command.name === '/orion-help')).toEqual(
        expect.objectContaining({ category: 'info' })
      )
      expect(commands.find((command: any) => command.name === '/create-resource')).toEqual(
        expect.objectContaining({ category: 'workflow' })
      )
    })

    it('RC3-003: all commands have source "skill"', async () => {
      vi.mocked(invoke).mockResolvedValue(undefined)

      await registerSkillCommands()

      const call = vi.mocked(invoke).mock.calls[0]
      const commands = (call[1] as any).commands

      for (const cmd of commands) {
        expect(cmd.source).toBe('skill')
      }
    })

    it('RC3-004: all commands have descriptions', async () => {
      vi.mocked(invoke).mockResolvedValue(undefined)

      await registerSkillCommands()

      const call = vi.mocked(invoke).mock.calls[0]
      const commands = (call[1] as any).commands

      for (const cmd of commands) {
        expect(cmd.description).toBeDefined()
        expect(cmd.description.length).toBeGreaterThan(10)
      }
    })
  })

  describe('getSkillCommandNames', () => {
    it('RC3-010: returns current user-invocable skill names', () => {
      const names = getSkillCommandNames()

      expect(names).toContain('/orion-help')
      expect(names).toContain('/create-resource')
      // blog-post moved to prompts/design-templates/ (no longer a skill command)
      expect(names).not.toContain('/blog-post')
      expect(names.length).toBeGreaterThan(20)
    })

    it('RC3-011: does NOT return old /para-* names or removed commands', () => {
      const names = getSkillCommandNames()

      expect(names).not.toContain('/para-capture')
      expect(names).not.toContain('/para-triage')
      expect(names).not.toContain('/para-review')
      expect(names).not.toContain('/para-search')
      expect(names).not.toContain('/capture')
      expect(names).not.toContain('/triage')
      expect(names).not.toContain('/review')
      expect(names).not.toContain('/search')
    })
  })
})
