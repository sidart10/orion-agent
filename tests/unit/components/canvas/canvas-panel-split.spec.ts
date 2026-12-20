/**
 * CanvasPanel Split Tests
 *
 * Verifies that the CanvasPanel decomposition (Phase 2.2) preserves
 * all exports and sub-component functionality.
 */

import { describe, test, expect } from 'vitest'
import { readFileSync, existsSync } from 'fs'
import { join } from 'path'

const CANVAS_DIR = join(process.cwd(), 'src/components/canvas')

describe('CanvasPanel split', () => {
  test('CanvasPanel.tsx still exports CanvasPanel component', async () => {
    const mod = await import('@/components/canvas/CanvasPanel')
    expect(mod.CanvasPanel).toBeDefined()
    expect(typeof mod.CanvasPanel).toBe('function')
  })

  test('CanvasPanelHeader.tsx exists as separate file', () => {
    expect(existsSync(join(CANVAS_DIR, 'CanvasPanelHeader.tsx'))).toBe(true)
  })

  test('CanvasPanelHeader exports CanvasPanelHeader component', async () => {
    const mod = await import('@/components/canvas/CanvasPanelHeader')
    expect(mod.CanvasPanelHeader).toBeDefined()
    expect(typeof mod.CanvasPanelHeader).toBe('function')
  })

  test('retired schema renderer files are absent', () => {
    expect(existsSync(join(CANVAS_DIR, 'CodeView.tsx'))).toBe(false)
    expect(existsSync(join(CANVAS_DIR, 'editors', 'WidgetCanvas.tsx'))).toBe(false)
  })

  test('HtmlPreview remains the generated-artifact renderer', async () => {
    const mod = await import('@/components/canvas/editors/HtmlPreview')
    expect(mod.default).toBeDefined()
    expect(typeof mod.default).toBe('function')
  })

  test('legacy renderer helpers are removed', () => {
    expect(existsSync(join(CANVAS_DIR, 'canvas-hooks.ts'))).toBe(false)
    expect(existsSync(join(process.cwd(), 'src/lib/canvas/widget-markdown.ts'))).toBe(false)
  })

  test('dead code _handleDownloadScreenshotPdf removed', () => {
    const source = readFileSync(join(CANVAS_DIR, 'CanvasPanel.tsx'), 'utf-8')
    expect(source).not.toContain('_handleDownloadScreenshotPdf')
  })

  test('barrel export still works', async () => {
    const mod = await import('@/components/canvas/index')
    expect(mod.CanvasPanel).toBeDefined()
  })
})
