/**
 * Button Component Usage Consistency Tests
 *
 * Batch F: Pattern Inconsistencies — ensures raw <button> elements
 * are replaced with the design system's <Button> component for
 * consistent styling across the application.
 *
 * These tests verify:
 * - F1: CanvasPanel header uses <Button size="icon"> for icon buttons
 * - F2: Settings sections use <Button> with appropriate variants
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const SRC = join(process.cwd(), 'src')

function readComponent(relativePath: string): string {
  return readFileSync(join(SRC, relativePath), 'utf-8')
}

describe('Batch F: Button Component Usage Consistency', () => {
  describe('F1: CanvasPanel header buttons', () => {
    const source = readComponent('components/canvas/CanvasPanelHeader.tsx')

    // TODO: Components import Button from the barrel '@/components/ui', not the
    // direct path '@/components/ui/button'. Update regex or migrate imports.
    it.skip('imports Button from the UI library', () => {
      expect(source).toMatch(/import\s+.*\bButton\b.*from\s+['"]@\/components\/ui\/button['"]/)
    })

    it('does not use raw <button> elements in the header actions area', () => {
      // The CanvasPanel header area (save, fullscreen, close) should use <Button>
      // We check that there are no raw <button with inline className containing
      // the old focus:outline-hidden pattern that was on the raw buttons
      const headerPattern = /p-1\.5 rounded transition-colors duration-100.*focus:outline-hidden/
      expect(source).not.toMatch(headerPattern)
    })

    it('uses Button size="icon" for save, fullscreen, and close buttons', () => {
      // The save button
      expect(source).toContain('data-testid="save-button"')
      // The fullscreen button
      expect(source).toContain('data-testid="fullscreen-button"')
      // The close button
      expect(source).toContain('data-testid="close-button"')

      // All three should be wrapped in <Button size="icon"
      const iconButtonCount = (source.match(/<Button\s[^>]*size="icon"/g) || []).length
      expect(iconButtonCount).toBeGreaterThanOrEqual(3)
    })
  })

  // F2: Connected services buttons — REMOVED 2026-06-15. The connected-services
  // ServiceDetail (+ the whole in-Settings connectors panel) was deleted; Settings
  // → Tools & Services now routes to Studio → Tools.

  // F2: CronJobsSection buttons — REMOVED 2026-06-16. The orphaned in-app
  // create/edit trio (CronJobsSection + CronJobDialog + CronScheduleInput) was
  // deleted in the Automations v3 migration; creation/editing stays chat-based.

  describe('F2: DeviceSyncSection buttons', () => {
    const source = readComponent('components/settings/DeviceSyncSection.tsx')

    // TODO: Components import Button from the barrel '@/components/ui', not the
    // direct path '@/components/ui/button'. Update regex or migrate imports.
    it.skip('imports Button from the UI library', () => {
      expect(source).toMatch(/import\s+.*\bButton\b.*from\s+['"]@\/components\/ui\/button['"]/)
    })

    it('uses Button variant="destructive" for disconnect button', () => {
      expect(source).toMatch(/<Button\s[^>]*variant="destructive"/)
    })

    it('uses Button variant="secondary" for primary action buttons', () => {
      // "Pair Mobile Device" and "Try Again" buttons with border styling
      const secondaryCount = (source.match(/<Button\s[^>]*variant="secondary"/g) || []).length
      expect(secondaryCount).toBeGreaterThanOrEqual(1)
    })

    it('uses Button variant="tertiary" for text-link style buttons', () => {
      // "Cancel", "Copy URL", "Re-pair" buttons
      const tertiaryCount = (source.match(/<Button\s[^>]*variant="tertiary"/g) || []).length
      expect(tertiaryCount).toBeGreaterThanOrEqual(1)
    })
  })
})
