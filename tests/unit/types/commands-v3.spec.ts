/**
 * Command Types V3 Tests
 * Phase 0: Registry Consolidation
 *
 * Tests that types/commands.ts has the new CommandSection type
 * for UI grouping while keeping CommandCategory for DB compat.
 *
 * Test IDs: TCV3-{SEQ}
 */

import { describe, it, expect } from 'vitest'

import type { CommandSection } from '@/types/commands'
import {
  COMMAND_CATEGORIES,
  COMMAND_SOURCES_DB,
} from '@/types/commands'

describe('Command Types V3', () => {
  describe('CommandSection type', () => {
    it('TCV3-001: CommandSection accepts "command"', () => {
      const section: CommandSection = 'command'
      expect(section).toBe('command')
    })

    it('TCV3-002: CommandSection accepts "skill"', () => {
      const section: CommandSection = 'skill'
      expect(section).toBe('skill')
    })
  })

  describe('CommandCategory (unchanged for DB compat)', () => {
    it('TCV3-010: still includes all existing categories', () => {
      // These must remain for DB CHECK constraint compatibility
      expect(COMMAND_CATEGORIES).toContain('conversation')
      expect(COMMAND_CATEGORIES).toContain('capture')
      expect(COMMAND_CATEGORIES).toContain('triage')
      expect(COMMAND_CATEGORIES).toContain('review')
      expect(COMMAND_CATEGORIES).toContain('search')
      expect(COMMAND_CATEGORIES).toContain('custom')
    })
  })

  describe('CommandSourceDB (unchanged)', () => {
    it('TCV3-020: still includes all source types', () => {
      expect(COMMAND_SOURCES_DB).toContain('builtin')
      expect(COMMAND_SOURCES_DB).toContain('sdk')
      expect(COMMAND_SOURCES_DB).toContain('skill')
      expect(COMMAND_SOURCES_DB).toContain('custom')
    })
  })
})
