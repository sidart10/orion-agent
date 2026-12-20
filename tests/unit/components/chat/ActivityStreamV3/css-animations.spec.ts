/**
 * CSS Animations Tests for Activity Stream V3
 *
 * Verifies that the required CSS classes for V3 animations exist in globals.css
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

describe('Activity Stream V3 CSS Animations', () => {
  let cssContent: string

  beforeAll(() => {
    cssContent = readFileSync(
      join(process.cwd(), 'design-system/styles/globals.css'),
      'utf-8'
    )
  })

  describe('text-shimmer animation', () => {
    it('defines @keyframes text-shimmer', () => {
      expect(cssContent).toContain('@keyframes text-shimmer')
    })

    it('defines .text-shimmer class with gold gradient', () => {
      expect(cssContent).toContain('.text-shimmer')
      expect(cssContent).toContain('var(--orion-gold)')
      expect(cssContent).toContain('background-clip: text')
    })

    it('applies animation to text-shimmer class', () => {
      expect(cssContent).toContain('animation: text-shimmer')
    })
  })

  describe('status-dot-active animation', () => {
    it('defines @keyframes gold-pulse', () => {
      expect(cssContent).toContain('@keyframes gold-pulse')
    })

    it('defines .status-dot-active class', () => {
      expect(cssContent).toContain('.status-dot-active')
    })

    it('applies gold pulse animation', () => {
      expect(cssContent).toContain('animation: gold-pulse')
    })

    it('includes box-shadow for glow effect', () => {
      expect(cssContent).toContain('box-shadow: 0 0 8px')
    })
  })

  describe('reduced motion support', () => {
    it('disables text-shimmer animation for reduced motion', () => {
      // Check that reduced motion media query handles text-shimmer
      expect(cssContent).toMatch(/@media.*prefers-reduced-motion.*reduce[\s\S]*\.text-shimmer[\s\S]*animation:\s*none/m)
    })

    it('disables status-dot-active animation for reduced motion', () => {
      // Check that reduced motion media query handles status-dot-active
      expect(cssContent).toMatch(/@media.*prefers-reduced-motion.*reduce[\s\S]*\.status-dot-active[\s\S]*animation:\s*none/m)
    })

    it('restores muted color when shimmer disabled', () => {
      expect(cssContent).toMatch(/\.text-shimmer[\s\S]*color:\s*var\(--orion-fg-muted\)/)
    })
  })

  describe('tool detail dark theme', () => {
    it('defines .tool-detail-block class', () => {
      expect(cssContent).toContain('.tool-detail-block')
    })

    it('uses dark background via CSS var', () => {
      expect(cssContent).toContain('background-color: var(--orion-code-bg)')
    })

    it('uses subtle border via CSS var', () => {
      expect(cssContent).toContain('border: 1px solid var(--orion-code-border)')
    })
  })
})
