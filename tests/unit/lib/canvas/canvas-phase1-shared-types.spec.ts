/**
 * Phase 1 — Shared Types & Constants Tests
 *
 * Tests for:
 * 1.1 — CanvasMode lives in src/types/canvas.ts and is re-exported from canvasStore
 * 1.2 — Extension constants centralized in src/lib/canvas/constants.ts
 * 1.3 — Dead code removal (verified structurally)
 */

import { describe, test, expect } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'

const SRC_ROOT = path.resolve(__dirname, '../../../../src')

// ── Phase 1.1: CanvasMode in shared types ──────────────────────────

describe('Phase 1.1 — CanvasMode shared type', () => {
  test('src/types/canvas.ts exports CanvasMode type', () => {
    const typesFile = path.join(SRC_ROOT, 'types', 'canvas.ts')
    expect(fs.existsSync(typesFile)).toBe(true)

    const content = fs.readFileSync(typesFile, 'utf-8')
    // Must export the CanvasMode type
    expect(content).toMatch(/export\s+type\s+CanvasMode\s*=/)
  })

  test('CanvasMode includes all artifact modes', () => {
    const typesFile = path.join(SRC_ROOT, 'types', 'canvas.ts')
    const content = fs.readFileSync(typesFile, 'utf-8')

    const expectedModes = [
      'document', 'plaintext', 'code', 'spreadsheet',
      'pdf', 'htmlpreview', 'presentation', 'image', 'video', 'audio',
      'fallback',
    ]

    for (const mode of expectedModes) {
      expect(content).toContain(`'${mode}'`)
    }
    // 'widget' mode was removed (a4be77eeb)
    expect(content).not.toContain("'widget'")
  })

  test('canvasStore.ts re-exports CanvasMode from @/types/canvas (not defines it)', () => {
    const storeFile = path.join(SRC_ROOT, 'stores', 'canvasStore.ts')
    const content = fs.readFileSync(storeFile, 'utf-8')

    // Should have a re-export from @/types/canvas
    expect(content).toMatch(/export\s+type\s*\{[^}]*CanvasMode[^}]*\}\s*from\s+['"]@\/types\/canvas['"]/)

    // Should NOT have the original inline definition (export type CanvasMode = '...' | '...')
    // Check that there's no "export type CanvasMode =" with a union definition
    const lines = content.split('\n')
    const defLine = lines.find(l =>
      l.match(/export\s+type\s+CanvasMode\s*=\s*'/)
    )
    expect(defLine).toBeUndefined()
  })

  test('file-router.ts imports CanvasMode from @/types/canvas (not @/stores/canvasStore)', () => {
    const routerFile = path.join(SRC_ROOT, 'lib', 'canvas', 'file-router.ts')
    const content = fs.readFileSync(routerFile, 'utf-8')

    // Should import from types/canvas
    expect(content).toMatch(/import\s+type\s*\{[^}]*CanvasMode[^}]*\}\s*from\s+['"]@\/types\/canvas['"]/)

    // Should NOT import CanvasMode from canvasStore
    const storeImport = content.match(/import\s+type\s*\{[^}]*CanvasMode[^}]*\}\s*from\s+['"]@\/stores\/canvasStore['"]/)
    expect(storeImport).toBeNull()
  })

  test('CanvasMode type is importable from both locations (backward compat)', async () => {
    // The re-export from canvasStore should still work for existing consumers
    // We verify this by checking that the canvasStore file does export the type
    const storeFile = path.join(SRC_ROOT, 'stores', 'canvasStore.ts')
    const content = fs.readFileSync(storeFile, 'utf-8')
    // The re-export line must exist
    expect(content).toContain('CanvasMode')
    expect(content).toMatch(/from\s+['"]@\/types\/canvas['"]/)
  })
})

// ── Phase 1.2: Centralized extension constants ─────────────────────

describe('Phase 1.2 — Centralized extension constants', () => {
  test('src/lib/canvas/constants.ts exists', () => {
    const constantsFile = path.join(SRC_ROOT, 'lib', 'canvas', 'constants.ts')
    expect(fs.existsSync(constantsFile)).toBe(true)
  })

  test('constants.ts exports IMAGE_EXTENSIONS', () => {
    const constantsFile = path.join(SRC_ROOT, 'lib', 'canvas', 'constants.ts')
    const content = fs.readFileSync(constantsFile, 'utf-8')
    expect(content).toMatch(/export\s.*IMAGE_EXTENSIONS/)
  })

  test('constants.ts exports VIDEO_EXTENSIONS', () => {
    const constantsFile = path.join(SRC_ROOT, 'lib', 'canvas', 'constants.ts')
    const content = fs.readFileSync(constantsFile, 'utf-8')
    expect(content).toMatch(/export\s.*VIDEO_EXTENSIONS/)
  })

  test('constants.ts exports DIRECT_OPEN_EXTENSIONS', () => {
    const constantsFile = path.join(SRC_ROOT, 'lib', 'canvas', 'constants.ts')
    const content = fs.readFileSync(constantsFile, 'utf-8')
    expect(content).toMatch(/export\s.*DIRECT_OPEN_EXTENSIONS/)
  })

  test('constants.ts documents sidecar duplication', () => {
    const constantsFile = path.join(SRC_ROOT, 'lib', 'canvas', 'constants.ts')
    const content = fs.readFileSync(constantsFile, 'utf-8')
    // Must mention the sidecar duplication for awareness
    expect(content).toMatch(/canvas-tools\.mjs/i)
  })

  test('file-router.ts imports DIRECT_OPEN_EXTENSIONS from constants.ts', () => {
    const routerFile = path.join(SRC_ROOT, 'lib', 'canvas', 'file-router.ts')
    const content = fs.readFileSync(routerFile, 'utf-8')

    // Should import from constants
    expect(content).toMatch(/import\s*\{[\s\S]*DIRECT_OPEN_EXTENSIONS[\s\S]*\}\s*from\s+['"]\.\/constants['"]/)

    // Should NOT define DIRECT_OPEN_EXTENSIONS inline
    expect(content).not.toMatch(/(?:export\s+)?const\s+DIRECT_OPEN_EXTENSIONS\s*=\s*new\s+Set/)
  })

  test('DIRECT_OPEN_EXTENSIONS values are preserved after move', async () => {
    // Import at runtime to verify the actual Set content
    const { DIRECT_OPEN_EXTENSIONS } = await import('@/lib/canvas/constants')
    const expected = ['docx', 'doc', 'ppt', 'xls', 'ods', 'zip', 'tar', 'gz', 'rar', '7z', 'dmg', 'app', 'exe']
    for (const ext of expected) {
      expect(DIRECT_OPEN_EXTENSIONS.has(ext)).toBe(true)
    }
  })

  test('AUDIO_EXTENSIONS values route to canvas audio mode', async () => {
    const { AUDIO_EXTENSIONS, DIRECT_OPEN_EXTENSIONS } = await import('@/lib/canvas/constants')
    const { getCanvasMode } = await import('@/lib/canvas/file-router')
    const expected = ['mp3', 'wav', 'aac', 'flac', 'm4a', 'ogg']
    for (const ext of expected) {
      expect(AUDIO_EXTENSIONS.has(ext)).toBe(true)
      expect(DIRECT_OPEN_EXTENSIONS.has(ext)).toBe(false)
      expect(getCanvasMode(ext)).toBe('audio')
    }
  })

  test('IMAGE_EXTENSIONS values are preserved via re-export', async () => {
    const { IMAGE_EXTENSIONS } = await import('@/lib/canvas/constants')
    const expected = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'svg']
    for (const ext of expected) {
      expect(IMAGE_EXTENSIONS.has(ext)).toBe(true)
    }
  })

  test('VIDEO_EXTENSIONS values are preserved via re-export', async () => {
    const { VIDEO_EXTENSIONS } = await import('@/lib/canvas/constants')
    const expected = ['mp4', 'mov', 'webm', 'avi', 'mkv']
    for (const ext of expected) {
      expect(VIDEO_EXTENSIONS.has(ext)).toBe(true)
    }
  })
})

// ── Phase 1.3: Dead code removal ───────────────────────────────────

describe('Phase 1.3 — Dead code removal', () => {
  test('_handleDownloadScreenshotPdf is removed from CanvasPanel.tsx', () => {
    const panelFile = path.join(SRC_ROOT, 'components', 'canvas', 'CanvasPanel.tsx')
    const content = fs.readFileSync(panelFile, 'utf-8')
    expect(content).not.toContain('_handleDownloadScreenshotPdf')
  })

  test('canvasStore.ts has no misplaced import mid-file (line ~178)', () => {
    const storeFile = path.join(SRC_ROOT, 'stores', 'canvasStore.ts')
    const content = fs.readFileSync(storeFile, 'utf-8')
    const lines = content.split('\n')

    // Find all import statements and their line numbers
    const importLines: number[] = []
    lines.forEach((line, idx) => {
      if (line.match(/^import\s/)) {
        importLines.push(idx + 1) // 1-indexed
      }
    })

    if (importLines.length === 0) return

    // All imports should be in the first section of the file (before any code/export).
    // Find the first non-import, non-comment, non-empty line after the initial import block.
    let lastTopImport = importLines[0]
    for (let i = 1; i < importLines.length; i++) {
      // If there's a gap of more than 20 lines between consecutive imports,
      // the later one is likely misplaced
      if (importLines[i] - importLines[i - 1] > 20) {
        // This import is far from the previous — it's likely misplaced
        // Fail the test
        expect.fail(
          `Misplaced import found at line ${importLines[i]} — ` +
          `previous import was at line ${importLines[i - 1]} (gap of ${importLines[i] - importLines[i - 1]} lines)`
        )
      }
      lastTopImport = importLines[i]
    }

    // All imports should be in the first section of the file (reasonable for a
    // large file). The real check is the gap detection above; this is a soft
    // cap. Track C1 (2026-06-01) and T2 media artifact routing grew the top
    // import block, but it remains contiguous at the top of the file.
    expect(lastTopImport).toBeLessThan(90)
  })
})
