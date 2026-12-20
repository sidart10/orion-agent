/**
 * Story 1.3: Define CSS Design Tokens - Tailwind Integration Tests
 * Test ID: 1.3-UNIT-071 through 1.3-UNIT-085
 *
 * Tests that design tokens are correctly defined in the CSS custom properties.
 * AC#1, AC#2, AC#3, AC#4: Tokens exist in design-system globals.css
 *
 * NOTE: After Tailwind v4 migration (2026-02-17), configuration moved from
 * tailwind.config.ts (deleted) to CSS-first config in design-system/styles/globals.css.
 * These tests now verify CSS custom properties instead of JS config objects.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

describe('Story 1.3: Tailwind Integration (AC#1, AC#2, AC#3, AC#4)', () => {
  let globalsCss: string;

  beforeAll(() => {
    const cssPath = resolve(__dirname, '../../../design-system/styles/globals.css');
    globalsCss = readFileSync(cssPath, 'utf-8');
  });

  describe('Color Extensions (AC#1)', () => {
    it('1.3-UNIT-071: should define orion color tokens', () => {
      expect(globalsCss).toMatch(/--orion-gold/);
      expect(globalsCss).toMatch(/--orion-primary/);
    });

    it('1.3-UNIT-072: should include gold color reference #D4AF37', () => {
      expect(globalsCss).toMatch(/#D4AF37/i);
    });

    it('1.3-UNIT-073: should include bg color reference', () => {
      expect(globalsCss).toMatch(/--orion-bg:\s*#FAF8F5/);
    });

    it('1.3-UNIT-074: should include fg color reference', () => {
      expect(globalsCss).toMatch(/--orion-fg:\s*#1A1A1A/);
    });
  });

  describe('Spacing Extensions (AC#2)', () => {
    it('1.3-UNIT-075: should define spacing custom properties', () => {
      expect(globalsCss).toMatch(/--space-1:\s*4px/);
      expect(globalsCss).toMatch(/--space-2:\s*8px/);
    });

    it('1.3-UNIT-076: should include header height spacing', () => {
      expect(globalsCss).toMatch(/--orion-header-height:\s*80px/);
    });

    it('1.3-UNIT-077: should include sidebar width spacing', () => {
      expect(globalsCss).toMatch(/--orion-sidebar-width:\s*240px/);
    });

    it('1.3-UNIT-078: should include content max width', () => {
      expect(globalsCss).toMatch(/--orion-content-max-width:\s*850px/);
    });
  });

  describe('Border Radius Configuration (AC#3)', () => {
    it('1.3-UNIT-079: should define border radius custom property', () => {
      expect(globalsCss).toMatch(/--orion-radius/);
    });

    it('1.3-UNIT-080: should have radius set to 0', () => {
      expect(globalsCss).toMatch(/--orion-radius:\s*0/);
    });
  });

  describe('Animation Extensions (AC#4)', () => {
    it('1.3-UNIT-081: should define duration tokens', () => {
      expect(globalsCss).toMatch(/--duration-entrance:\s*200ms/);
      expect(globalsCss).toMatch(/--duration-exit:\s*150ms/);
      expect(globalsCss).toMatch(/--duration-state:\s*100ms/);
    });

    it('1.3-UNIT-082: should define easing tokens', () => {
      expect(globalsCss).toMatch(/--easing-luxury/);
      expect(globalsCss).toMatch(/--easing-in:\s*ease-in/);
      expect(globalsCss).toMatch(/--easing-out:\s*ease-out/);
    });

    it('1.3-UNIT-083: should define keyframes', () => {
      expect(globalsCss).toMatch(/@keyframes\s+reveal/);
      expect(globalsCss).toMatch(/@keyframes\s+fadeIn/);
    });

    it('1.3-UNIT-084: should define animation utility classes', () => {
      expect(globalsCss).toMatch(/\.animate-reveal/);
      expect(globalsCss).toMatch(/\.animate-fade-in/);
    });
  });

  describe('Letter Spacing Extensions', () => {
    it('1.3-UNIT-085: should define letter spacing with luxury token', () => {
      expect(globalsCss).toMatch(/--tracking-luxury/);
    });
  });

  describe('Dark Mode Variable Wiring (Phase 3)', () => {
    it('DM-TW-001: should define --orion-primary CSS variable', () => {
      expect(globalsCss).toMatch(/--orion-primary:\s*#D4AF37/);
    });

    it('DM-TW-002: should define --orion-bg-white CSS variable', () => {
      expect(globalsCss).toMatch(/--orion-bg-white:\s*#FFFFFF/);
    });

    it('DM-TW-003: should define --orion-bg-muted CSS variable', () => {
      expect(globalsCss).toMatch(/--orion-bg-muted/);
    });

    it('DM-TW-004: defines semantic color tokens as CSS custom properties', () => {
      const expectedTokens = [
        '--orion-warning',
        '--orion-info',
        '--orion-accent',
        '--orion-bg-primary',
        '--orion-bg-secondary',
        '--orion-bg-tertiary',
        '--orion-text-primary',
        '--orion-text-secondary',
        '--orion-fg-secondary',
      ];
      for (const token of expectedTokens) {
        expect(globalsCss).toContain(token);
      }
    });
  });
});
