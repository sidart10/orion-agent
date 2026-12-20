/**
 * Design System Integration Tests
 *
 * Static file checks that the design-system CSS is wired into the app:
 * token values in design-system/styles/globals.css, the Tailwind v4 entry in
 * src/app/globals.css, and components.json.
 *
 * Test IDs: DS-002, DS-003, DS-004, DS-006, DS-007, DS-008
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';

const PROJECT_ROOT = process.cwd();

describe('Design System Integration', () => {
  describe('Token Exports', () => {
    it('DS-004: should have gold accent color defined in CSS', () => {
      const globalsPath = join(PROJECT_ROOT, 'design-system', 'styles', 'globals.css');
      expect(existsSync(globalsPath)).toBe(true);

      const content = readFileSync(globalsPath, 'utf-8');
      expect(content).toContain('--orion-gold');
    });
  });

  describe('Global CSS', () => {
    it('DS-002: should have global CSS imported', () => {
      const globalsPath = join(PROJECT_ROOT, 'src', 'app', 'globals.css');
      expect(existsSync(globalsPath)).toBe(true);

      const content = readFileSync(globalsPath, 'utf-8');
      // Should either import design-system or contain orion tokens inline
      expect(
        content.includes('design-system') ||
        content.includes('--orion') ||
        content.includes('#D4AF37')
      ).toBe(true);
    });
  });

  describe('Tailwind Configuration', () => {
    it('DS-003: should have Tailwind v4 CSS config', () => {
      // Tailwind v4 uses CSS-first config — tailwind.config.ts was removed.
      // Config lives in src/app/globals.css via @import "tailwindcss" + @theme blocks.
      const globalsPath = join(PROJECT_ROOT, 'src', 'app', 'globals.css');
      expect(existsSync(globalsPath)).toBe(true);

      const content = readFileSync(globalsPath, 'utf-8');
      // v4 entry point is a CSS @import, not a JS config file
      expect(content).toContain('@import "tailwindcss"');
      // Orion tokens are declared in the @theme block
      expect(content).toContain('@theme');
      expect(content).toContain('--color-orion-');
    });

    it('DS-006: should have zero border radius defined', () => {
      // In Tailwind v4, border radius is enforced via design-system CSS (unlayered * selector)
      // rather than tailwind.config.ts theme.borderRadius overrides.
      const dsGlobalsPath = join(PROJECT_ROOT, 'design-system', 'styles', 'globals.css');
      expect(existsSync(dsGlobalsPath)).toBe(true);

      const content = readFileSync(dsGlobalsPath, 'utf-8');
      // Universal sharp-corners rule
      expect(content).toContain('border-radius: 0 !important');
    });

    it('DS-007: should have layout dimensions defined', () => {
      // In Tailwind v4, layout dimensions are declared as CSS custom properties
      // in the @theme block inside src/app/globals.css.
      const globalsPath = join(PROJECT_ROOT, 'src', 'app', 'globals.css');
      expect(existsSync(globalsPath)).toBe(true);

      const content = readFileSync(globalsPath, 'utf-8');
      // Width/height tokens use CSS custom property syntax in @theme
      expect(content).toContain('--width-sidebar: 240px');
      expect(content).toContain('--height-header: 80px');
    });
  });

  describe('shadcn Configuration', () => {
    it('DS-008: should have shadcn configured for orion', () => {
      const componentsPath = join(PROJECT_ROOT, 'components.json');
      expect(existsSync(componentsPath)).toBe(true);

      const config = JSON.parse(readFileSync(componentsPath, 'utf-8'));
      expect(config.tailwind).toBeDefined();
      // Verify it points to our globals
      expect(config.tailwind.css).toContain('globals.css');
    });
  });
});
