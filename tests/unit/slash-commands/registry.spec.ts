/**
 * Slash Command Registry Tests
 * Epic A5: Slash Commands - Phase 2 (updated for V3 consolidation)
 *
 * Tests for command categorization and registry.
 *
 * Test IDs: CR-5 through CR-8 (CR-1..CR-4 removed with the deprecated
 * FRONTEND_HANDLED / SDK_PASSTHROUGH / ALL_BUILTINS constants)
 */

import { describe, it, expect } from 'vitest'

import {
  isFrontendHandled,
  isBuiltin,
} from '@/lib/slash-commands/registry'

describe('Command Registry (Phase 2)', () => {
  describe('Classification Helpers', () => {
    it('CR-5: isFrontendHandled returns true for /clear', () => {
      expect(isFrontendHandled('/clear')).toBe(true)
    })

    it('CR-6: isFrontendHandled returns false for /compact', () => {
      expect(isFrontendHandled('/compact')).toBe(false)
    })

    it('CR-7: isBuiltin returns true for built-in command', () => {
      expect(isBuiltin('/clear')).toBe(true)
      expect(isBuiltin('/compact')).toBe(true)
      // V4: auto-discovered skills and commands are also in the registry.
      expect(isBuiltin('/orion-help')).toBe(true)
      expect(isBuiltin('/create-automation')).toBe(true)
      // Removed commands should return false
      expect(isBuiltin('/help')).toBe(false)
      expect(isBuiltin('/plan')).toBe(false)
      expect(isBuiltin('/capture')).toBe(false)
      expect(isBuiltin('/search')).toBe(false)
      expect(isBuiltin('/recall')).toBe(false)
      expect(isBuiltin('/tour')).toBe(false)
      expect(isBuiltin('/handoff')).toBe(false)
    })

    it('CR-8: isBuiltin returns false for custom command', () => {
      expect(isBuiltin('/my-custom-command')).toBe(false)
      expect(isBuiltin('/refactor')).toBe(false)
      expect(isBuiltin('/deploy-to-prod')).toBe(false)
    })
  })

  describe('Edge Cases', () => {
    it('CR-5a: isFrontendHandled handles commands with arguments', () => {
      expect(isFrontendHandled('/clear all')).toBe(false)
    })

    it('CR-7a: isBuiltin handles empty string', () => {
      expect(isBuiltin('')).toBe(false)
    })

    it('CR-7b: isBuiltin handles just slash', () => {
      expect(isBuiltin('/')).toBe(false)
    })

    it('CR-7c: isBuiltin handles non-command text', () => {
      expect(isBuiltin('hello world')).toBe(false)
      expect(isBuiltin('clear')).toBe(false)
    })
  })
})
