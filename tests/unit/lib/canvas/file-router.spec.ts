/**
 * File Extension Router Tests
 * Story 7.3: File-to-Editor Routing
 * Phase 3: Extended file type support
 */

import { describe, test, expect } from 'vitest'
import {
  isCanvasEditable,
  getCanvasMode,
  getExtension,
  getCanvasModeOrFallback,
  extensionToShikiLang,
  DIRECT_OPEN_EXTENSIONS,
} from '@/lib/canvas/file-router'

describe('file-router', () => {
  describe('isCanvasEditable', () => {
    test('7.3-UNIT-001: returns true for document extensions', () => {
      expect(isCanvasEditable('md')).toBe(true)
      expect(isCanvasEditable('html')).toBe(true)
      expect(isCanvasEditable('htm')).toBe(true)
    })

    test('7.3-UNIT-002: returns true for plaintext extensions', () => {
      expect(isCanvasEditable('txt')).toBe(true)
      expect(isCanvasEditable('log')).toBe(true)
    })

    test('7.3-UNIT-004: returns false for unsupported extensions', () => {
      expect(isCanvasEditable('dmg')).toBe(false)
    })

    test('7.3-UNIT-004b: returns true for media artifact extensions', () => {
      expect(isCanvasEditable('png')).toBe(true)
      expect(isCanvasEditable('mp4')).toBe(true)
      expect(isCanvasEditable('mp3')).toBe(true)
    })

    test('7.3-UNIT-005: is case insensitive', () => {
      expect(isCanvasEditable('MD')).toBe(true)
      expect(isCanvasEditable('Html')).toBe(true)
      expect(isCanvasEditable('TXT')).toBe(true)
    })

    test('7.3-UNIT-006: returns false for empty string', () => {
      expect(isCanvasEditable('')).toBe(false)
    })
  })

  describe('getCanvasMode', () => {
    test('7.3-UNIT-007: maps document extensions to document mode', () => {
      expect(getCanvasMode('md')).toBe('document')
      expect(getCanvasMode('html')).toBe('htmlpreview')
      expect(getCanvasMode('htm')).toBe('htmlpreview')
    })

    test('7.3-UNIT-008: maps plaintext extensions to plaintext mode', () => {
      expect(getCanvasMode('txt')).toBe('plaintext')
      expect(getCanvasMode('log')).toBe('plaintext')
    })

    test('7.3-UNIT-010: returns null for unsupported extensions', () => {
      expect(getCanvasMode('dmg')).toBeNull()
    })

    test('7.3-UNIT-010b: maps media extensions to artifact modes', () => {
      expect(getCanvasMode('svg')).toBe('image')
      expect(getCanvasMode('png')).toBe('image')
      expect(getCanvasMode('mp4')).toBe('video')
      expect(getCanvasMode('mp3')).toBe('audio')
    })

    test('7.3-UNIT-011: is case insensitive', () => {
      expect(getCanvasMode('MD')).toBe('document')
      expect(getCanvasMode('TxT')).toBe('plaintext')
    })
  })

  describe('getExtension', () => {
    test('7.3-UNIT-012: extracts extension from simple filenames', () => {
      expect(getExtension('notes.md')).toBe('md')
      expect(getExtension('data.csv')).toBe('csv')
      expect(getExtension('image.PNG')).toBe('png')
    })

    test('7.3-UNIT-013: extracts last extension from multi-dot filenames', () => {
      expect(getExtension('archive.tar.gz')).toBe('gz')
      expect(getExtension('my.file.name.txt')).toBe('txt')
    })

    test('7.3-UNIT-014: returns empty string for files without extension', () => {
      expect(getExtension('Makefile')).toBe('')
      expect(getExtension('README')).toBe('')
    })

    test('7.3-UNIT-015: handles dotfiles', () => {
      expect(getExtension('.env')).toBe('env')
      expect(getExtension('.gitignore')).toBe('gitignore')
    })

    test('7.3-UNIT-016: lowercases the extension', () => {
      expect(getExtension('README.MD')).toBe('md')
      expect(getExtension('style.CSS')).toBe('css')
    })
  })

  // ── Phase 3 extensions ─────────────────────────────────────────────

  describe('Phase 3 extensions', () => {
    // Story 3.1: Code file support

    test('3.1-UNIT-001: file router maps code extensions to code mode', () => {
      expect(getCanvasMode('js')).toBe('code')
      expect(getCanvasMode('ts')).toBe('code')
      expect(getCanvasMode('py')).toBe('code')
      expect(getCanvasMode('rs')).toBe('code')
      expect(getCanvasMode('go')).toBe('code')
    })

    test('3.1-UNIT-002: file router maps config file extensions to code mode', () => {
      expect(getCanvasMode('json')).toBe('code')
      expect(getCanvasMode('toml')).toBe('code')
      expect(getCanvasMode('css')).toBe('code')
      expect(getCanvasMode('sql')).toBe('code')
    })

    test('3.1-UNIT-003: file router maps additional language extensions to code mode', () => {
      expect(getCanvasMode('jsx')).toBe('code')
      expect(getCanvasMode('tsx')).toBe('code')
      expect(getCanvasMode('sh')).toBe('code')
      expect(getCanvasMode('java')).toBe('code')
      expect(getCanvasMode('rb')).toBe('code')
      expect(getCanvasMode('swift')).toBe('code')
      expect(getCanvasMode('c')).toBe('code')
      expect(getCanvasMode('cpp')).toBe('code')
    })

    test('3.1-UNIT-004: isCanvasEditable returns true for code extensions', () => {
      expect(isCanvasEditable('py')).toBe(true)
      expect(isCanvasEditable('rs')).toBe(true)
      expect(isCanvasEditable('json')).toBe(true)
    })

    test('3.1-UNIT-005: existing document/plaintext mappings still work (regression)', () => {
      expect(getCanvasMode('md')).toBe('document')
      expect(getCanvasMode('txt')).toBe('plaintext')
    })

    test('3.1-UNIT-005b: eml falls through to fallback (email mode removed)', () => {
      expect(getCanvasMode('eml')).toBeNull()
      expect(getCanvasModeOrFallback('eml')).toBe('fallback')
    })

    test('3.1-UNIT-012: extensionToShikiLang maps extensions to Shiki language IDs', () => {
      expect(extensionToShikiLang('rs')).toBe('rust')
      expect(extensionToShikiLang('py')).toBe('python')
      expect(extensionToShikiLang('ts')).toBe('typescript')
      expect(extensionToShikiLang('js')).toBe('javascript')
      expect(extensionToShikiLang('sh')).toBe('bash')
      expect(extensionToShikiLang('rb')).toBe('ruby')
      expect(extensionToShikiLang('yml')).toBe('yaml')
    })

    // Story 3.2: YAML file support

    test('3.2-UNIT-001: file router maps YAML extensions to code mode', () => {
      expect(getCanvasMode('yaml')).toBe('code')
      expect(getCanvasMode('yml')).toBe('code')
    })

    test('3.2-UNIT-002: isCanvasEditable returns true for YAML extensions', () => {
      expect(isCanvasEditable('yaml')).toBe(true)
      expect(isCanvasEditable('yml')).toBe(true)
    })

    // Story 3.3: PDF file support

    test('3.3-UNIT-001: file router maps PDF extension to pdf mode', () => {
      expect(getCanvasMode('pdf')).toBe('pdf')
    })

    test('3.3-UNIT-002: isCanvasEditable returns true for PDF extension', () => {
      expect(isCanvasEditable('pdf')).toBe(true)
    })

    // Story 3.4: Fallback mode for unknown extensions

    test('3.4-UNIT-001: getCanvasModeOrFallback returns mapped mode for known extensions', () => {
      expect(getCanvasModeOrFallback('md')).toBe('document')
      expect(getCanvasModeOrFallback('py')).toBe('code')
      expect(getCanvasModeOrFallback('pdf')).toBe('pdf')
      expect(getCanvasModeOrFallback('yaml')).toBe('code')
    })

    test('3.4-UNIT-002: getCanvasModeOrFallback returns fallback for unknown extensions', () => {
      expect(getCanvasModeOrFallback('xyz')).toBe('fallback')
      expect(getCanvasModeOrFallback('bak')).toBe('fallback')
      expect(getCanvasModeOrFallback('dat')).toBe('fallback')
      expect(getCanvasModeOrFallback('')).toBe('fallback')
    })

    test('3.4-UNIT-003: getCanvasModeOrFallback is case insensitive', () => {
      expect(getCanvasModeOrFallback('PDF')).toBe('pdf')
      expect(getCanvasModeOrFallback('Py')).toBe('code')
      expect(getCanvasModeOrFallback('JSON')).toBe('code')
    })

    test('3.4-UNIT-011: getCanvasModeOrFallback returns null for binary document formats', () => {
      // Binary formats should open in system app, not canvas
      expect(getCanvasModeOrFallback('docx')).toBeNull()
      expect(getCanvasModeOrFallback('pptx')).toBe('presentation')
      expect(getCanvasModeOrFallback('zip')).toBeNull()
      expect(getCanvasModeOrFallback('dmg')).toBeNull()
      // xlsx rendered inline as spreadsheet; xls/ods still open in system app
      expect(getCanvasModeOrFallback('xlsx')).toBe('spreadsheet')
      expect(getCanvasModeOrFallback('xls')).toBeNull()
      expect(getCanvasModeOrFallback('ods')).toBeNull()
      // Media files are first-class artifact tabs.
      expect(getCanvasModeOrFallback('mp4')).toBe('video')
      expect(getCanvasModeOrFallback('png')).toBe('image')
      expect(getCanvasModeOrFallback('mp3')).toBe('audio')
    })

    test('3.4-UNIT-012: DIRECT_OPEN_EXTENSIONS set contains expected binary formats', () => {
      expect(DIRECT_OPEN_EXTENSIONS.has('docx')).toBe(true)
      expect(DIRECT_OPEN_EXTENSIONS.has('zip')).toBe(true)
      // xlsx rendered inline as spreadsheet; xls/ods still open in system app
      expect(DIRECT_OPEN_EXTENSIONS.has('xlsx')).toBe(false)
      expect(DIRECT_OPEN_EXTENSIONS.has('xls')).toBe(true)
      expect(DIRECT_OPEN_EXTENSIONS.has('ods')).toBe(true)
      // mp4/png removed — now handled as artifact tabs
      expect(DIRECT_OPEN_EXTENSIONS.has('mp4')).toBe(false)
      expect(DIRECT_OPEN_EXTENSIONS.has('png')).toBe(false)
      // Should NOT include canvas-handled extensions
      expect(DIRECT_OPEN_EXTENSIONS.has('md')).toBe(false)
      expect(DIRECT_OPEN_EXTENSIONS.has('py')).toBe(false)
      expect(DIRECT_OPEN_EXTENSIONS.has('pdf')).toBe(false)
    })
  })

  // ── Phase 2/T2: Media extensions route to artifact tabs ─

  describe('media extension routing', () => {
    test('P2-UNIT-FR-001: image extensions are NOT in DIRECT_OPEN_EXTENSIONS', () => {
      const imageExts = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'svg']
      for (const ext of imageExts) {
        expect(DIRECT_OPEN_EXTENSIONS.has(ext)).toBe(false)
      }
    })

    test('P2-UNIT-FR-002: video extensions are NOT in DIRECT_OPEN_EXTENSIONS', () => {
      const videoExts = ['mp4', 'mov', 'webm', 'avi', 'mkv']
      for (const ext of videoExts) {
        expect(DIRECT_OPEN_EXTENSIONS.has(ext)).toBe(false)
      }
    })

    test('P2-UNIT-FR-003: non-media DIRECT_OPEN_EXTENSIONS still present (regression)', () => {
      expect(DIRECT_OPEN_EXTENSIONS.has('docx')).toBe(true)
      expect(DIRECT_OPEN_EXTENSIONS.has('pptx')).toBe(false)
      expect(DIRECT_OPEN_EXTENSIONS.has('mp3')).toBe(false)
      expect(DIRECT_OPEN_EXTENSIONS.has('zip')).toBe(true)
      expect(DIRECT_OPEN_EXTENSIONS.has('dmg')).toBe(true)
    })

    test('P2-UNIT-FR-004: getCanvasModeOrFallback returns media artifact modes', () => {
      expect(getCanvasModeOrFallback('png')).toBe('image')
      expect(getCanvasModeOrFallback('jpg')).toBe('image')
      expect(getCanvasModeOrFallback('mp4')).toBe('video')
      expect(getCanvasModeOrFallback('webm')).toBe('video')
      expect(getCanvasModeOrFallback('mp3')).toBe('audio')
    })
  })

  // ── Phase 2: Spreadsheet support ──────────────────────────────────

  describe('CSV/TSV/XLSX spreadsheet routing', () => {
    test('2.2-UNIT-001: csv/tsv/xlsx map to spreadsheet mode', () => {
      expect(getCanvasMode('csv')).toBe('spreadsheet')
      expect(getCanvasMode('tsv')).toBe('spreadsheet')
      expect(getCanvasMode('xlsx')).toBe('spreadsheet')
    })

    test('2.2-UNIT-002: xls/ods are in DIRECT_OPEN_EXTENSIONS (legacy, system app)', () => {
      expect(DIRECT_OPEN_EXTENSIONS.has('xls')).toBe(true)
      expect(DIRECT_OPEN_EXTENSIONS.has('ods')).toBe(true)
    })

    test('2.2-UNIT-003: docx still in DIRECT_OPEN_EXTENSIONS (pptx moved to EXTENSION_MAP)', () => {
      expect(DIRECT_OPEN_EXTENSIONS.has('docx')).toBe(true)
    })

    test('2.2-UNIT-004: getCanvasModeOrFallback returns spreadsheet for csv/tsv/xlsx', () => {
      expect(getCanvasModeOrFallback('csv')).toBe('spreadsheet')
      expect(getCanvasModeOrFallback('tsv')).toBe('spreadsheet')
      expect(getCanvasModeOrFallback('xlsx')).toBe('spreadsheet')
    })

    test('2.2-UNIT-005: getCanvasModeOrFallback returns null for legacy binary spreadsheets', () => {
      expect(getCanvasModeOrFallback('xls')).toBeNull()
      expect(getCanvasModeOrFallback('ods')).toBeNull()
    })

    test('2.2-UNIT-006: csv/tsv mapping is case insensitive', () => {
      expect(getCanvasMode('CSV')).toBe('spreadsheet')
      expect(getCanvasMode('Tsv')).toBe('spreadsheet')
    })

    test('2.2-UNIT-007: xlsx NOT in DIRECT_OPEN_EXTENSIONS (rendered inline)', () => {
      expect(DIRECT_OPEN_EXTENSIONS.has('xlsx')).toBe(false)
    })
  })

  // ── HTML preview and Presentation modes ─────────────────────────

  describe('HTML preview and Presentation modes', () => {
    test('html/htm extensions map to htmlpreview mode', () => {
      expect(getCanvasMode('html')).toBe('htmlpreview')
      expect(getCanvasMode('htm')).toBe('htmlpreview')
      expect(getCanvasMode('HTML')).toBe('htmlpreview')
    })

    test('pptx extension maps to presentation mode', () => {
      expect(getCanvasMode('pptx')).toBe('presentation')
      expect(getCanvasMode('PPTX')).toBe('presentation')
    })

    test('pptx is NOT in DIRECT_OPEN_EXTENSIONS', () => {
      expect(DIRECT_OPEN_EXTENSIONS.has('pptx')).toBe(false)
    })

    test('pptx returns presentation from getCanvasModeOrFallback', () => {
      expect(getCanvasModeOrFallback('pptx')).toBe('presentation')
    })

    test('md still maps to document (regression)', () => {
      expect(getCanvasMode('md')).toBe('document')
    })

    test('isCanvasEditable returns true for html, htm, pptx', () => {
      expect(isCanvasEditable('html')).toBe(true)
      expect(isCanvasEditable('htm')).toBe(true)
      expect(isCanvasEditable('pptx')).toBe(true)
    })
  })
})
