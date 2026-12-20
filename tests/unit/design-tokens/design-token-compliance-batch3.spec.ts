/**
 * Design Token Compliance Tests - Batch 3 (March 2026)
 *
 * Validates that specific components use orion design tokens
 * instead of raw Tailwind color classes.
 *
 * These tests read the actual source files and assert
 * that forbidden patterns are absent.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const SRC_ROOT = join(__dirname, '..', '..', '..', 'src')

function readComponent(relativePath: string): string {
  return readFileSync(join(SRC_ROOT, relativePath), 'utf-8')
}

// Patterns that should NOT appear in any component
const RAW_COLOR_PATTERN = /(?:text|bg|border)-(?:red|green|amber|gray)-\d{2,3}/
const DARK_VARIANT_PATTERN = /dark:(?:text|bg|border)-/

describe('Design Token Compliance - Batch 3', () => {
  describe('Category A: Raw Color Violations', () => {
    it('AboutSection.tsx should not contain raw red color classes', () => {
      const source = readComponent('components/settings/AboutSection.tsx')
      // Should use text-orion-error, not text-red-400
      expect(source).not.toMatch(/text-red-400/)
      expect(source).toContain('text-orion-error')
    })

    it('DeviceSyncSection.tsx should not contain raw green or red color classes', () => {
      const source = readComponent('components/settings/DeviceSyncSection.tsx')
      // Should use orion-success, not green-500
      expect(source).not.toMatch(/text-green-500/)
      expect(source).not.toMatch(/bg-green-500/)
      expect(source).toContain('text-orion-success')
      expect(source).toContain('bg-orion-success')
      // Should use orion-error, not red-*
      expect(source).not.toMatch(/text-red-400/)
      expect(source).not.toMatch(/bg-red-500/)
      expect(source).not.toMatch(/border-red-500/)
      expect(source).toContain('text-orion-error')
    })

    it('AutomationSettingsView.tsx should not contain raw color classes', () => {
      const source = readComponent('components/settings/AutomationSettingsView.tsx')
      // Destructive button should use orion-error tokens
      expect(source).not.toMatch(/text-white bg-red-600/)
      expect(source).not.toMatch(/text-red-400 border-orion-border hover:border-red-400/)
      expect(source).not.toMatch(/hover:bg-red-700/)
      expect(source).not.toMatch(/hover:bg-red-900/)
      expect(source).not.toMatch(/active:bg-red-700/)
      // Status colors should use tokens
      expect(source).not.toMatch(/text-green-400/)
      expect(source).not.toMatch(/text-amber-400/)
      expect(source).toContain('text-orion-warning')
      expect(source).toContain('text-orion-error')
    })

    it('AutomationsSection.tsx should not contain raw red color classes', () => {
      const source = readComponent('components/settings/AutomationsSection.tsx')
      expect(source).not.toMatch(/text-red-400/)
      expect(source).not.toMatch(/border-red-800/)
      expect(source).toContain('text-orion-error')
    })

    it('PairingConfirmDialog.tsx should not contain raw color classes', () => {
      const source = readComponent('components/pairing/PairingConfirmDialog.tsx')
      expect(source).not.toMatch(/border-red-500/)
      expect(source).not.toMatch(/text-red-400/)
      expect(source).not.toMatch(/hover:bg-red-500/)
      expect(source).not.toMatch(/border-green-500/)
      expect(source).not.toMatch(/text-green-400/)
      expect(source).not.toMatch(/hover:bg-green-500/)
      expect(source).toContain('text-orion-error')
      expect(source).toContain('text-orion-success')
    })

    it('QuestionItemV3.tsx should not contain raw green color classes', () => {
      const source = readComponent('components/chat/ActivityStreamV3/QuestionItemV3.tsx')
      expect(source).not.toMatch(/text-green-500/)
      expect(source).toContain('text-orion-success')
    })

    it('QueuedMessageBubble.tsx should not contain raw color classes or dark: variants', () => {
      const source = readComponent('components/chat/QueuedMessageBubble.tsx')
      expect(source).not.toMatch(/text-amber-700/)
      expect(source).not.toMatch(/text-amber-600/)
      expect(source).not.toMatch(/text-amber-300/)
      expect(source).not.toMatch(/text-amber-400/)
      expect(source).not.toMatch(/text-red-500/)
      expect(source).not.toMatch(/text-red-700/)
      expect(source).not.toMatch(/text-red-400/)
      expect(source).not.toMatch(/dark:text-/)
      expect(source).toContain('text-orion-warning')
      expect(source).toContain('text-orion-error')
    })

    it('WebSearchOptIn.tsx should not contain raw gray color classes or dark: variants', () => {
      const source = readComponent('components/chat/permission/WebSearchOptIn.tsx')
      expect(source).not.toMatch(/text-gray-600/)
      expect(source).not.toMatch(/text-gray-400/)
      expect(source).not.toMatch(/dark:text-gray/)
      expect(source).toContain('text-orion-fg-muted')
    })
  })

  describe('Category B: dark: Variant Violations', () => {
    it('Backdrop.tsx should not use dark: variants for overlay opacity', () => {
      const source = readComponent('components/layout/Backdrop.tsx')
      expect(source).not.toMatch(/dark:bg-black\/70/)
      // Should still have bg-black/50 (the light mode value works for both)
      expect(source).toContain('bg-black/50')
    })

    it('CanvasColumn.tsx should not use dark: variants for backdrop', () => {
      const source = readComponent('components/canvas/CanvasColumn.tsx')
      expect(source).not.toMatch(/dark:bg-black\/40/)
      // Should still have bg-black/20
      expect(source).toContain('bg-black/20')
    })
  })
})
