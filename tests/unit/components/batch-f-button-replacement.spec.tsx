/**
 * Batch F - Replace Raw Buttons with Button Component
 *
 * Verifies that raw <button> elements have been replaced with
 * the design system <Button> component in:
 * - CanvasPanel.tsx (header icon buttons)
 * - ServiceDetail.tsx (connect/add account buttons, extracted from ConnectionsSection)
 * - CronJobsSection.tsx (action buttons)
 * - DeviceSyncSection.tsx (pairing/disconnect buttons)
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const SRC = join(__dirname, '..', '..', '..', 'src', 'components')

function readComponent(relativePath: string): string {
  return readFileSync(join(SRC, relativePath), 'utf-8')
}

describe('Batch F: Button component replacement', () => {
  // ── F1: CanvasPanelHeader.tsx (header extracted from CanvasPanel in Phase 2.2) ──

  describe('F1: CanvasPanel header buttons', () => {
    let source: string

    beforeAll(() => {
      source = readComponent('canvas/CanvasPanelHeader.tsx')
    })

    it('imports Button from @/components/ui', () => {
      expect(source).toMatch(/import\s+\{[^}]*Button[^}]*\}\s+from\s+['"]@\/components\/ui['"]/)
    })

    it('has zero raw <button elements in the header actions area', () => {
      // The header actions are between "flex items-center gap-1" and the closing </div>
      // We check that the save, fullscreen, and close buttons use <Button
      const saveButtonMatch = source.match(/data-testid="save-button"/)
      const fullscreenButtonMatch = source.match(/data-testid="fullscreen-button"/)
      const closeButtonMatch = source.match(/data-testid="close-button"/)

      expect(saveButtonMatch).toBeTruthy()
      expect(fullscreenButtonMatch).toBeTruthy()
      expect(closeButtonMatch).toBeTruthy()

      // Extract lines around each testid to verify they use <Button not <button
      const lines = source.split('\n')

      for (const testId of ['save-button', 'fullscreen-button', 'close-button']) {
        const lineIdx = lines.findIndex((l) => l.includes(`data-testid="${testId}"`))
        expect(lineIdx).toBeGreaterThan(-1)

        // Look backwards for the opening tag (within 15 lines to account for multi-line props)
        const contextBefore = lines.slice(Math.max(0, lineIdx - 15), lineIdx + 1).join('\n')
        expect(contextBefore).toMatch(/<Button[\s\n]/)
        expect(contextBefore).not.toMatch(/<button[\s\n]/)
      }
    })

    it('uses size="icon" and variant="tertiary" for header icon buttons', () => {
      const lines = source.split('\n')

      for (const testId of ['save-button', 'fullscreen-button', 'close-button']) {
        const lineIdx = lines.findIndex((l) => l.includes(`data-testid="${testId}"`))
        const contextBefore = lines.slice(Math.max(0, lineIdx - 15), lineIdx + 1).join('\n')

        expect(contextBefore).toContain('size="icon"')
        expect(contextBefore).toContain('variant="tertiary"')
      }
    })
  })

  // ── F2: ServiceDetail.tsx — REMOVED 2026-06-15 ───────────────────────
  // The connected-services ServiceDetail (+ the in-Settings connectors panel)
  // was deleted; Settings → Tools & Services now routes to Studio → Tools.

  // ── F2: CronJobsSection.tsx — REMOVED 2026-06-16 ─────────────────────
  // The orphaned in-app create/edit trio (CronJobsSection + CronJobDialog +
  // CronScheduleInput) was deleted in the Automations v3 migration; creation
  // and editing stay chat-based, so there is no in-app cron form to assert.

  // ── F2: DeviceSyncSection.tsx ────────────────────────────────────────

  describe('F2: DeviceSyncSection buttons', () => {
    let source: string

    beforeAll(() => {
      source = readComponent('settings/DeviceSyncSection.tsx')
    })

    it('imports Button from @/components/ui', () => {
      expect(source).toMatch(/import\s+\{[^}]*Button[^}]*\}\s+from\s+['"]@\/components\/ui['"]/)
    })

    it('replaces "Pair Mobile Device" button with Button', () => {
      const pairIdx = source.indexOf('Pair Mobile Device')
      expect(pairIdx).toBeGreaterThan(-1)
      const context = source.slice(Math.max(0, pairIdx - 300), pairIdx + 50)
      expect(context).toMatch(/<Button[\s\n>]/)
      expect(context).not.toMatch(/<button[\s\n>]/)
    })

    it('uses variant="secondary" for Pair Mobile Device', () => {
      const pairIdx = source.indexOf('Pair Mobile Device')
      const context = source.slice(Math.max(0, pairIdx - 300), pairIdx + 50)
      expect(context).toContain('variant="secondary"')
    })

    it('replaces Disconnect button with variant="destructive"', () => {
      // Search for the JSX onClick usage, not the function definition
      const disconnectIdx = source.indexOf('onClick={handleDisconnect}')
      expect(disconnectIdx).toBeGreaterThan(-1)
      const context = source.slice(Math.max(0, disconnectIdx - 200), disconnectIdx + 100)
      expect(context).toMatch(/<Button[\s\n>]/)
      expect(context).toContain('variant="destructive"')
    })

    it('replaces Cancel button with variant="tertiary"', () => {
      // Search for the JSX onClick usage, not the function definition
      const cancelIdx = source.indexOf('onClick={handleCancel}')
      expect(cancelIdx).toBeGreaterThan(-1)
      const context = source.slice(Math.max(0, cancelIdx - 200), cancelIdx + 50)
      expect(context).toMatch(/<Button[\s\n>]/)
      expect(context).toContain('variant="tertiary"')
    })

    it('replaces "Try Again" button with variant="secondary"', () => {
      const tryAgainIdx = source.indexOf('Try Again')
      expect(tryAgainIdx).toBeGreaterThan(-1)
      const context = source.slice(Math.max(0, tryAgainIdx - 300), tryAgainIdx + 50)
      expect(context).toMatch(/<Button[\s\n>]/)
      expect(context).toContain('variant="secondary"')
    })

    it('replaces "Re-pair with new device" with variant="tertiary"', () => {
      const repairIdx = source.indexOf('Re-pair with new device')
      expect(repairIdx).toBeGreaterThan(-1)
      const context = source.slice(Math.max(0, repairIdx - 300), repairIdx + 50)
      expect(context).toMatch(/<Button[\s\n>]/)
      expect(context).toContain('variant="tertiary"')
    })

    it('replaces "Copy URL" with variant="tertiary"', () => {
      const copyIdx = source.indexOf('Copy URL')
      expect(copyIdx).toBeGreaterThan(-1)
      const context = source.slice(Math.max(0, copyIdx - 500), copyIdx + 50)
      expect(context).toMatch(/<Button[\s\n>]/)
      expect(context).toContain('variant="tertiary"')
    })
  })
})
