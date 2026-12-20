/**
 * File Router — Filename-Based Mode Resolution Tests
 * Phase 4: Extension-less file handling
 *
 * Tests getCanvasModeForFile() which resolves canvas modes by checking
 * well-known filenames first, then falling back to extension-based lookup.
 */

import { describe, test, expect } from 'vitest'
import { getCanvasModeForFile } from '@/lib/canvas/file-router'

describe('getCanvasModeForFile', () => {
  // ── Extension-less files (FILENAME_MODE_MAP lookups) ───────────────

  describe('extension-less code files', () => {
    test('P4-UNIT-001: Dockerfile maps to code mode', () => {
      expect(getCanvasModeForFile('Dockerfile')).toBe('code')
    })

    test('P4-UNIT-002: Makefile maps to code mode', () => {
      expect(getCanvasModeForFile('Makefile')).toBe('code')
    })

    test('P4-UNIT-003: other extension-less code files map to code mode', () => {
      expect(getCanvasModeForFile('Vagrantfile')).toBe('code')
      expect(getCanvasModeForFile('Procfile')).toBe('code')
      expect(getCanvasModeForFile('Gemfile')).toBe('code')
      expect(getCanvasModeForFile('Rakefile')).toBe('code')
      expect(getCanvasModeForFile('Brewfile')).toBe('code')
      expect(getCanvasModeForFile('Justfile')).toBe('code')
      expect(getCanvasModeForFile('Taskfile')).toBe('code')
    })
  })

  // ── Dotfiles (filename-based lookup) ───────────────────────────────

  describe('dotfiles', () => {
    test('P4-UNIT-004: .gitignore maps to code mode', () => {
      expect(getCanvasModeForFile('.gitignore')).toBe('code')
    })

    test('P4-UNIT-005: other git dotfiles map to code mode', () => {
      expect(getCanvasModeForFile('.gitattributes')).toBe('code')
      expect(getCanvasModeForFile('.gitmodules')).toBe('code')
    })

    test('P4-UNIT-006: ignore-pattern dotfiles map to code mode', () => {
      expect(getCanvasModeForFile('.dockerignore')).toBe('code')
      expect(getCanvasModeForFile('.eslintignore')).toBe('code')
      expect(getCanvasModeForFile('.prettierignore')).toBe('code')
    })

    test('P4-UNIT-007: config dotfiles map to code mode', () => {
      expect(getCanvasModeForFile('.editorconfig')).toBe('code')
      expect(getCanvasModeForFile('.npmrc')).toBe('code')
      expect(getCanvasModeForFile('.nvmrc')).toBe('code')
      expect(getCanvasModeForFile('.yarnrc')).toBe('code')
    })

    test('P4-UNIT-008: .env variants map to code mode', () => {
      expect(getCanvasModeForFile('.env')).toBe('code')
      expect(getCanvasModeForFile('.env.local')).toBe('code')
      expect(getCanvasModeForFile('.env.production')).toBe('code')
      expect(getCanvasModeForFile('.env.development')).toBe('code')
    })
  })

  // ── Non-code extension-less files ──────────────────────────────────

  describe('non-code extension-less files', () => {
    test('P4-UNIT-009: LICENSE maps to plaintext mode', () => {
      expect(getCanvasModeForFile('LICENSE')).toBe('plaintext')
    })

    test('P4-UNIT-010: CHANGELOG maps to document mode', () => {
      expect(getCanvasModeForFile('CHANGELOG')).toBe('document')
    })

    test('P4-UNIT-011: README maps to document mode', () => {
      expect(getCanvasModeForFile('README')).toBe('document')
    })

    test('P4-UNIT-012: CONTRIBUTING maps to document mode', () => {
      expect(getCanvasModeForFile('CONTRIBUTING')).toBe('document')
    })
  })

  // ── Extension-based fallback ───────────────────────────────────────

  describe('extension-based fallback', () => {
    test('P4-UNIT-013: files with known extensions fall through to extension lookup', () => {
      expect(getCanvasModeForFile('main.ts')).toBe('code')
      expect(getCanvasModeForFile('index.js')).toBe('code')
      expect(getCanvasModeForFile('styles.css')).toBe('code')
      expect(getCanvasModeForFile('notes.md')).toBe('document')
      expect(getCanvasModeForFile('data.csv')).toBe('spreadsheet')
      expect(getCanvasModeForFile('report.pdf')).toBe('pdf')
    })

    test('P4-UNIT-014: files with unknown extensions fall through to fallback', () => {
      expect(getCanvasModeForFile('unknown.xyz')).toBe('fallback')
      expect(getCanvasModeForFile('archive.bak')).toBe('fallback')
    })

    test('P4-UNIT-015: binary format extensions return null (DIRECT_OPEN)', () => {
      expect(getCanvasModeForFile('document.docx')).toBeNull()
      expect(getCanvasModeForFile('archive.zip')).toBeNull()
    })
  })

  // ── Case sensitivity ──────────────────────────────────────────────

  describe('case sensitivity', () => {
    test('P4-UNIT-016: filename lookups are case-sensitive (Dockerfile vs dockerfile)', () => {
      // Dockerfile (PascalCase) is in the map
      expect(getCanvasModeForFile('Dockerfile')).toBe('code')
      // dockerfile (lowercase) is NOT in the filename map,
      // but getExtension returns '' so it falls to extension lookup then fallback
      // However, since 'dockerfile' has no dot, getExtension returns ''
      // and getCanvasModeOrFallback('') returns 'fallback'
      expect(getCanvasModeForFile('dockerfile')).toBe('fallback')
    })

    test('P4-UNIT-017: extension-based lookup is case-insensitive (via getExtension)', () => {
      expect(getCanvasModeForFile('README.MD')).toBe('document')
      expect(getCanvasModeForFile('script.PY')).toBe('code')
    })
  })

  // ── Regression: existing extension routing unaffected ──────────────

  describe('regression', () => {
    test('P4-UNIT-018: all existing extension-based routing continues to work', () => {
      // Document
      expect(getCanvasModeForFile('readme.md')).toBe('document')

      // HTML preview
      expect(getCanvasModeForFile('page.html')).toBe('htmlpreview')

      // Plaintext
      expect(getCanvasModeForFile('output.txt')).toBe('plaintext')
      expect(getCanvasModeForFile('server.log')).toBe('plaintext')

      // eml falls through to fallback (email mode removed)
      expect(getCanvasModeForFile('message.eml')).toBe('fallback')

      // Code
      expect(getCanvasModeForFile('app.tsx')).toBe('code')
      expect(getCanvasModeForFile('config.yaml')).toBe('code')
      expect(getCanvasModeForFile('Cargo.toml')).toBe('code')
    })
  })
})
