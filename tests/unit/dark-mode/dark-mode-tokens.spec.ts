/**
 * Dark Mode Unit Tests
 * Story 1.13: Dark Mode System Detection
 *
 * Tests for CSS custom property definitions in both light and dark modes.
 * Validates that all tokens have correct values per the UX specification.
 *
 * Test Pattern: Read CSS files as text and verify token definitions
 * Location: design-system/styles/globals.css
 */

import { describe, it, expect, beforeAll } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'

// Read the globals.css file
const globalsPath = path.resolve(__dirname, '../../../design-system/styles/globals.css')
let cssContent: string

beforeAll(() => {
  cssContent = fs.readFileSync(globalsPath, 'utf-8')
})

// Extract the real @media (prefers-color-scheme: dark) block from CSS.
//
// The CSS file contains "@media (prefers-color-scheme: dark)" twice:
//   1. Inside a block comment (the architecture documentation at the top)
//   2. The actual CSS rule at ~line 283
//
// A non-greedy regex matches the comment occurrence first.
// We use matchAll() and take the LAST match to always get the real rule.
function getDarkMediaBlock(): string | undefined {
  const matches = [...cssContent.matchAll(/@media \(prefers-color-scheme: dark\)\s*\{[\s\S]*?\n\}/g)]
  return matches.length > 0 ? matches[matches.length - 1]![0] : undefined
}

// Extract the inner content (capture group 1) from the real dark media block.
function getDarkMediaContent(): string | undefined {
  const matches = [...cssContent.matchAll(/@media \(prefers-color-scheme: dark\)\s*\{([\s\S]*?)\n\}/g)]
  return matches.length > 0 ? matches[matches.length - 1]![1] : undefined
}

// Extract the real html.dark block. The CSS comment contains ".dark { ... }" text,
// so we use matchAll and take the last match (the real CSS rule).
function getDarkClassBlock(): string | undefined {
  const matches = [...cssContent.matchAll(/html\.dark\s*\{[\s\S]*?\n\}/g)]
  if (matches.length > 0) return matches[matches.length - 1]![0]
  // Fallback: try plain ".dark {" selector
  const plain = [...cssContent.matchAll(/(?<!html)\.dark\s*\{[\s\S]*?\n\}/g)]
  return plain.length > 0 ? plain[plain.length - 1]![0] : undefined
}

// Get the :root block (light mode tokens). The comment block text contains "@media"
// so cssContent.split('@media')[0] only returns the file header.
// Instead, extract content up to the first REAL @media rule (line ~283).
function getRootBlock(): string {
  // Strip block comments first, then split
  const stripped = cssContent.replace(/\/\*[\s\S]*?\*\//g, '')
  return stripped.split('@media')[0]
}

// Extract the inner content of html.dark. The CSS comment also contains "html.dark { ... }"
// text, so we use matchAll and take the LAST match to get the real CSS rule.
function getDarkClassContent(): string | undefined {
  const matches = [...cssContent.matchAll(/html\.dark\s*\{([\s\S]*?)\n\}/g)]
  return matches.length > 0 ? matches[matches.length - 1]![1] : undefined
}

// Extract the inner content of html.light.
function getLightClassContent(): string | undefined {
  const matches = [...cssContent.matchAll(/html\.light\s*\{([\s\S]*?)\n\}/g)]
  return matches.length > 0 ? matches[matches.length - 1]![1] : undefined
}

describe('Story 1.13: Dark Mode CSS Tokens', () => {
  describe('1.3-UNIT-001: Dark mode tokens are defined', () => {
    it('should have @media (prefers-color-scheme: dark) block', () => {
      expect(cssContent).toContain('@media (prefers-color-scheme: dark)')
    })

    it('should define --orion-bg as #121212 in dark mode', () => {
      // Look for the token inside dark mode media query
      const darkModeBlock = getDarkMediaBlock()
      expect(darkModeBlock).toBeDefined()
      expect(darkModeBlock).toContain('--orion-bg: #121212')
    })

    it('should define --orion-surface as #1A1A1A in dark mode', () => {
      const darkModeBlock = getDarkMediaBlock()
      expect(darkModeBlock).toBeDefined()
      expect(darkModeBlock).toContain('--orion-surface: #1A1A1A')
    })

    it('should define --orion-surface-elevated as #242424 in dark mode', () => {
      const darkModeBlock = getDarkMediaBlock()
      expect(darkModeBlock).toBeDefined()
      expect(darkModeBlock).toContain('--orion-surface-elevated: #242424')
    })

    it('should define --orion-fg as #e8e6e3 in dark mode', () => {
      const darkModeBlock = getDarkMediaBlock()
      expect(darkModeBlock).toBeDefined()
      expect(darkModeBlock).toContain('--orion-fg: #e8e6e3')
    })

    it('should define --orion-fg-muted as #9CA3AF in dark mode', () => {
      const darkModeBlock = getDarkMediaBlock()
      expect(darkModeBlock).toBeDefined()
      expect(darkModeBlock).toContain('--orion-fg-muted: #9CA3AF')
    })

    it('should define --orion-border as #2D2D2D in dark mode', () => {
      const darkModeBlock = getDarkMediaBlock()
      expect(darkModeBlock).toBeDefined()
      expect(darkModeBlock).toContain('--orion-border: #2D2D2D')
    })

    it('should define --orion-scrollbar as #333333 in dark mode', () => {
      const darkModeBlock = getDarkMediaBlock()
      expect(darkModeBlock).toBeDefined()
      expect(darkModeBlock).toContain('--orion-scrollbar: #333333')
    })

    it('should define --orion-success as #6ecf8e in dark mode', () => {
      const darkModeBlock = getDarkMediaBlock()
      expect(darkModeBlock).toBeDefined()
      expect(darkModeBlock).toContain('--orion-success: #6ecf8e')
    })

    it('should define --orion-error as #cf6b6b in dark mode', () => {
      const darkModeBlock = getDarkMediaBlock()
      expect(darkModeBlock).toBeDefined()
      expect(darkModeBlock).toContain('--orion-error: #cf6b6b')
    })
  })

  describe('1.4-UNIT-001: Light mode tokens are defined (default :root)', () => {
    it('should define --orion-bg as #FAF8F5 in light mode (default)', () => {
      // Light mode is defined in :root
      expect(cssContent).toContain('--orion-bg: #FAF8F5')
    })

    it('should define --orion-surface as #FFFFFF in light mode', () => {
      expect(cssContent).toContain('--orion-surface: #FFFFFF')
    })

    it('should define --orion-surface-elevated as #FFFFFF in light mode', () => {
      expect(cssContent).toContain('--orion-surface-elevated: #FFFFFF')
    })

    it('should define --orion-fg as #1A1A1A in light mode', () => {
      expect(cssContent).toContain('--orion-fg: #1A1A1A')
    })

    it('should define --orion-fg-muted as #6B6B6B in light mode', () => {
      expect(cssContent).toContain('--orion-fg-muted: #6B6B6B')
    })

    it('should define --orion-border as #E5E5E5 in light mode', () => {
      expect(cssContent).toContain('--orion-border: #E5E5E5')
    })

    it('should define --orion-scrollbar as #CCCCCC in light mode', () => {
      expect(cssContent).toContain('--orion-scrollbar: #CCCCCC')
    })

    it('should define --orion-success as #6ecf8e in light mode', () => {
      expect(cssContent).toContain('--orion-success: #6ecf8e')
    })

    it('should define --orion-error as #cf6b6b in light mode', () => {
      expect(cssContent).toContain('--orion-error: #cf6b6b')
    })
  })

  describe('1.4-UNIT-002: Constant tokens are same in both modes', () => {
    it('should define --orion-gold as #D4AF37 (unchanged in dark mode)', () => {
      // Gold accent should be in :root only, NOT in dark mode block
      expect(cssContent).toContain('--orion-gold: #D4AF37')

      // Verify gold is NOT overridden in dark mode
      const darkModeBlock = getDarkMediaBlock()
      expect(darkModeBlock).not.toContain('--orion-gold:')
    })

    it('banned antique-gold token --orion-gold-muted must NOT exist anywhere (banned per DESIGN.md §3.1)', () => {
      expect(cssContent).not.toContain('--orion-gold-muted:')
    })

    it('should define --orion-blue as #5ba3cf (unchanged in dark mode - waiting state)', () => {
      expect(cssContent).toContain('--orion-blue: #5ba3cf')

      const darkModeBlock = getDarkMediaBlock()
      expect(darkModeBlock).not.toContain('--orion-blue:')
    })
  })

  describe('1.5-E2E-001 (Unit): Theme transition is 200ms', () => {
    it('should define 200ms transition for background-color', () => {
      expect(cssContent).toContain('background-color 200ms')
    })

    it('should define 200ms transition for color', () => {
      expect(cssContent).toContain('color 200ms')
    })

    it('should define 200ms transition for border-color', () => {
      expect(cssContent).toContain('border-color 200ms')
    })

    it('should define 200ms transition for fill', () => {
      expect(cssContent).toContain('fill 200ms')
    })

    it('should define 200ms transition for stroke', () => {
      expect(cssContent).toContain('stroke 200ms')
    })
  })

  describe('1.7-UNIT-001: Reduced motion media query exists', () => {
    it('should have @media (prefers-reduced-motion: reduce) block', () => {
      expect(cssContent).toContain('@media (prefers-reduced-motion: reduce)')
    })

    it('should disable transitions when reduced motion is active', () => {
      // Look for transition: none in reduced motion block
      const reducedMotionMatch = cssContent.match(
        /@media \(prefers-reduced-motion: reduce\)[\s\S]*?transition:\s*none\s*!important/
      )
      expect(reducedMotionMatch).toBeTruthy()
    })
  })

  describe('1.1-UNIT-001: Color scheme support', () => {
    it('should define color-scheme: light dark in :root', () => {
      expect(cssContent).toContain('color-scheme: light dark')
    })
  })

  describe('Manual dark mode toggle (.dark class)', () => {
    it('should have .dark class with same overrides as media query', () => {
      expect(cssContent).toContain('.dark {')

      // Extract .dark block
      const darkClassBlock = getDarkClassBlock()
      expect(darkClassBlock).toBeDefined()

      // Should have same tokens as media query
      expect(darkClassBlock).toContain('--orion-bg: #121212')
      expect(darkClassBlock).toContain('--orion-surface: #1A1A1A')
      expect(darkClassBlock).toContain('--orion-fg: #e8e6e3')
    })
  })
})

describe('Story 1.13: Dark Mode shadcn/ui Overrides', () => {
  describe('shadcn/ui HSL variables in dark mode', () => {
    it('should override --background HSL value in dark mode', () => {
      const darkModeBlock = getDarkMediaBlock()
      expect(darkModeBlock).toContain('--background:')
    })

    it('should override --foreground HSL value in dark mode', () => {
      const darkModeBlock = getDarkMediaBlock()
      expect(darkModeBlock).toContain('--foreground:')
    })

    it('should override --card HSL value in dark mode', () => {
      const darkModeBlock = getDarkMediaBlock()
      expect(darkModeBlock).toContain('--card:')
    })

    it('should override --border HSL value in dark mode', () => {
      const darkModeBlock = getDarkMediaBlock()
      expect(darkModeBlock).toContain('--border:')
    })
  })
})


describe('Dark Mode CSS Variable Tokens (Phase 1)', () => {
  const newVariables = [
    '--orion-bg-primary', '--orion-bg-secondary', '--orion-bg-tertiary',
    '--orion-bg-quaternary', '--orion-bg-elevated', '--orion-bg-raised',
    '--orion-text-primary', '--orion-text-secondary', '--orion-text-tertiary',
    '--orion-fg-secondary', '--orion-warning', '--orion-info',
    '--orion-accent', '--orion-muted', '--orion-gold-bright',
  ]

  describe('Phase 1: Missing CSS variables', () => {
    it('DM-CSS-001: all new variables defined in :root', () => {
      // Split after stripping comments, so the "@media" text in the file header
      // comment does not interfere with finding the real :root block boundary.
      const rootBlock = getRootBlock()
      for (const v of newVariables) {
        expect(rootBlock).toContain(`${v}:`)
      }
    })

    it('DM-CSS-002: all new variables have dark overrides in @media dark', () => {
      const block = getDarkMediaContent()
      expect(block).not.toBeUndefined()
      for (const v of newVariables) {
        expect(block).toContain(`${v}:`)
      }
    })

    it('DM-CSS-003: all new variables have dark overrides in html.dark', () => {
      const block = getDarkClassContent()
      expect(block).not.toBeUndefined()
      for (const v of newVariables) {
        expect(block).toContain(`${v}:`)
      }
    })

    it('DM-CSS-004: --orion-bg-white has dark override in @media dark', () => {
      const block = getDarkMediaContent()
      expect(block).not.toBeUndefined()
      expect(block).toContain('--orion-bg-white:')
    })

    it('DM-CSS-005: --orion-bg-muted has dark override in @media dark', () => {
      const block = getDarkMediaContent()
      expect(block).not.toBeUndefined()
      expect(block).toContain('--orion-bg-muted:')
    })
  })

  describe('Phase 1: html.light completeness', () => {
    it('DM-CSS-006: html.light contains ALL --orion-* vars that @media dark defines', () => {
      const mediaContent = getDarkMediaContent()
      const lightContent = getLightClassContent()
      expect(mediaContent).not.toBeUndefined()
      expect(lightContent).not.toBeUndefined()

      const darkVars = [...mediaContent!.matchAll(/(--orion-[\w-]+):/g)].map(m => m[1])
      const lightVars = [...lightContent!.matchAll(/(--orion-[\w-]+):/g)].map(m => m[1])

      const missing = darkVars.filter(v => !lightVars.includes(v))
      expect(missing).toEqual([])
    })

    it('DM-CSS-007: html.dark and @media dark have identical --orion-* sets', () => {
      const mediaContent = getDarkMediaContent()
      const darkContent = getDarkClassContent()
      expect(mediaContent).not.toBeUndefined()
      expect(darkContent).not.toBeUndefined()

      const mediaVars = [...mediaContent!.matchAll(/(--orion-[\w-]+):/g)].map(m => m[1]).sort()
      const classVars = [...darkContent!.matchAll(/(--orion-[\w-]+):/g)].map(m => m[1]).sort()

      expect(classVars).toEqual(mediaVars)
    })
  })
})
