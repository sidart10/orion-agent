/**
 * Tailwind Integration Tests - Story 1.2
 *
 * Tests 1.2-UNIT-013 through 1.2-UNIT-015: Verify font family configuration
 * uses CSS variables correctly in the design system globals.
 *
 * NOTE: After Tailwind v4 migration (2026-02-17), configuration moved from
 * tailwind.config.ts (deleted) to CSS-first config in design-system/styles/globals.css.
 * These tests now verify CSS custom properties instead of JS config objects.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

// In Tailwind v4, font config lives in CSS custom properties
const GLOBALS_CSS_PATH = path.resolve(__dirname, '../../../design-system/styles/globals.css');

describe('Story 1.2: Tailwind CSS Integration', () => {
  let globalsCss: string;

  beforeAll(() => {
    globalsCss = fs.readFileSync(GLOBALS_CSS_PATH, 'utf-8');
  });

  describe('AC4: Font Family Configuration', () => {
    /**
     * Verify that the CSS includes design system font configuration
     */
    it('should include design system font configuration', () => {
      // Config should have orion color namespace
      expect(globalsCss).toMatch(/--orion-gold/);
      // Config should have font family configuration
      expect(globalsCss).toMatch(/--orion-font-sans/);
      expect(globalsCss).toMatch(/--orion-font-serif/);
    });

    /**
     * 1.2-UNIT-013: Verify font-sans configured with Inter
     */
    it('1.2-UNIT-013: should configure font-sans with Inter', () => {
      // Design system should have Inter in --orion-font-sans
      expect(globalsCss).toMatch(/--orion-font-sans:.*['"]?Inter['"]?/);
    });

    /**
     * 1.2-UNIT-014: Verify font-serif token resolves to Inter
     * (design lock 2026-07-04: serif tokens resolve to Inter — no serif anywhere)
     */
    it('1.2-UNIT-014: should configure font-serif with Inter (serif kill lock)', () => {
      expect(globalsCss).toMatch(/--orion-font-serif:.*['"]?Inter['"]?/);
    });

    /**
     * 1.2-UNIT-015: Verify fallback fonts configured
     */
    it('1.2-UNIT-015: should configure font-sans with system-ui fallback', () => {
      // Check for system-ui in sans fallback
      expect(globalsCss).toMatch(/--orion-font-sans:.*system-ui/);
    });

    it('1.2-UNIT-015b: should configure font-serif with system-ui fallback', () => {
      // Serif token resolves to the Inter stack, so its fallback is system-ui
      expect(globalsCss).toMatch(/--orion-font-serif:.*system-ui/);
    });
  });

  describe('Design System Utility Classes', () => {
    /**
     * Verify .serif utility class is defined in design system
     */
    it('should define .serif utility class', () => {
      // The design system CSS should define a .serif utility
      expect(globalsCss).toMatch(/\.serif\s*\{[\s\S]*?font-family/);
    });

    /**
     * Verify .serif uses the serif token variable (which resolves to Inter)
     */
    it('should configure .serif utility with the serif font variable', () => {
      // Check that .serif uses the serif font variable
      expect(globalsCss).toMatch(/\.serif\s*\{[\s\S]*?var\(--orion-font-serif\)/);
    });
  });
});
