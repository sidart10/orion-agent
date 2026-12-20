/**
 * Font Configuration Tests - Story 1.2
 *
 * Tests 1.2-UNIT-001 through 1.2-UNIT-012: Verify font imports, configuration,
 * CSS variables, and HTML element application in layout.tsx
 */

import { describe, it, expect, beforeAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

const LAYOUT_PATH = path.join(process.cwd(), 'src/app/layout.tsx');

describe('Story 1.2: Font Configuration', () => {
  let layoutContent: string;

  beforeAll(() => {
    layoutContent = fs.readFileSync(LAYOUT_PATH, 'utf-8');
  });

  describe('AC1: Inter-Only Guard (design lock 2026-07-04)', () => {
    /**
     * Inter is the ONLY font Orion loads. The serif kill (2026-07-04) resolved
     * all serif tokens to Inter, and the theme system (src/lib/themes.ts) uses
     * the Inter stack for every theme. This guard fails if anyone reintroduces
     * a Google font (Playfair, Cardo, DM Sans, Fraunces, ...) into layout.tsx.
     */
    it('should import ONLY Inter from next/font/google', () => {
      const importMatch = layoutContent.match(
        /import\s*{([^}]*)}\s*from\s*['"]next\/font\/google['"]/,
      );
      expect(importMatch).toBeTruthy();
      if (importMatch) {
        const imported = importMatch[1]
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        expect(imported).toEqual(['Inter']);
      }
    });

    it('should have exactly one next/font import statement', () => {
      const allFontImports = layoutContent.match(/from\s*['"]next\/font/g) ?? [];
      expect(allFontImports).toHaveLength(1);
    });

    it('should not reference any removed font variables', () => {
      // Variables retired with the Inter-everywhere lock
      const retired = /--font-(playfair|dm-sans|jakarta|outfit|syne|fraunces)/;
      expect(layoutContent).not.toMatch(retired);
    });
  });

  describe('AC2: Inter Font Configuration', () => {
    /**
     * 1.2-UNIT-007: Verify Inter font imported in layout.tsx
     */
    it('1.2-UNIT-007: should import Inter from next/font/google', () => {
      const importPattern = /import\s*{[^}]*Inter[^}]*}\s*from\s*['"]next\/font\/google['"]/;
      expect(layoutContent).toMatch(importPattern);
    });

    /**
     * 1.2-UNIT-008: Verify Inter font configuration includes latin subset
     * Note: Inter is a variable font, so weights are included by default
     */
    it('1.2-UNIT-008: should configure Inter with latin subset', () => {
      const subsetPattern = /Inter\s*\(\s*{[\s\S]*?subsets\s*:\s*\[[^\]]*['"]latin['"][^\]]*\]/;
      expect(layoutContent).toMatch(subsetPattern);
    });

    /**
     * 1.2-UNIT-009: Verify Inter CSS variable defined
     */
    it('1.2-UNIT-009: should define --font-inter CSS variable', () => {
      const variablePattern = /Inter\s*\(\s*{[\s\S]*?variable\s*:\s*['"]--font-inter['"]/;
      expect(layoutContent).toMatch(variablePattern);
    });

    /**
     * 1.2-UNIT-010: Verify Inter applied to HTML element
     */
    it('1.2-UNIT-010: should apply inter.variable to HTML element className', () => {
      // Matches className={inter.variable} or a template literal containing it
      const htmlPattern =
        /<html[^>]*className\s*=\s*\{(?:inter\.variable|`[^`]*\$\{inter\.variable\}[^`]*`)\}/;
      expect(layoutContent).toMatch(htmlPattern);
    });

    /**
     * 1.2-UNIT-011: Verify body default font is Inter (font-sans class)
     */
    it('1.2-UNIT-011: should apply font-sans class to body element', () => {
      // Check that body has font-sans class for Inter as default
      // Pattern matches either template literal: className={`...font-sans...`}
      // or regular string: className="...font-sans..."
      const bodyPatternTemplate = /<body[^>]*className\s*=\s*\{`[^`]*font-sans[^`]*`\}/;
      const bodyPatternString = /<body[^>]*className\s*=\s*"[^"]*font-sans[^"]*"/;
      const matchesTemplate = bodyPatternTemplate.test(layoutContent);
      const matchesString = bodyPatternString.test(layoutContent);
      expect(matchesTemplate || matchesString).toBe(true);
    });
  });

  describe('AC3: FOUT Prevention Configuration', () => {
    /**
     * 1.2-UNIT-012: Verify font-display is set to 'swap' for both fonts
     */
    it('1.2-UNIT-012: should set display: swap for Inter font', () => {
      const interDisplayPattern = /Inter\s*\(\s*{[\s\S]*?display\s*:\s*['"]swap['"]/;
      expect(layoutContent).toMatch(interDisplayPattern);
    });
  });
});
