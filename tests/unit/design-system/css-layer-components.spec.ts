/**
 * Tailwind v4 Layer Enforcement -- Unlayered Component Class Guard
 *
 * Verifies that component-level CSS classes in design-system/styles/globals.css
 * are wrapped in @layer components (or @layer base) so that Tailwind utilities
 * in @layer utilities can override them per the CSS cascade spec.
 *
 * The Tailwind v4 cascade order is:
 *   @layer theme < @layer base < @layer components < @layer utilities
 *
 * Unlayered CSS beats ALL layered styles. Component classes like .btn-gold-slide,
 * .active-nav, .sidebar-collapsed etc. that are unlayered cannot be overridden
 * by Tailwind utilities (e.g., border-none won't override .active-nav's
 * border-color !important).
 *
 * SAFE (no layer needed):
 *   - :root, html, body variable declarations
 *   - Universal selectors (*, *::before, *::after)
 *   - @keyframes blocks
 *   - @media / @supports conditional blocks
 *   - Pseudo-element selectors (::selection, ::-webkit-scrollbar)
 *
 * MUST BE LAYERED:
 *   - Component classes (.btn-gold-slide, .active-nav, .sidebar-collapsed, etc.)
 *   - Animation utility classes (.animate-*, .delay-*)
 *   - Typography classes (.serif, .text-display, .tracking-*)
 *   - Layout utility classes (.panel-transition, .no-scrollbar, etc.)
 *
 * See: docs/design/reference/tailwind-v4-conventions.md
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

// Component classes that MUST be inside a @layer block.
// These are the classes identified in design-system/styles/globals.css that
// currently sit outside any @layer and therefore beat all Tailwind utilities.
const COMPONENT_CLASSES_REQUIRING_LAYER = [
  // Typography component classes
  '.serif',
  '.text-display',
  '.tracking-editorial',
  '.tracking-luxury',
  '.tracking-ultra',

  // Activity stream
  '.thinking-block',
  '.streaming-cursor',
  '.text-shimmer',
  '.status-dot-active',
  '.tool-detail-block',

  // Component base styles
  '.btn-gold-slide',
  '.luxury-card',
  '.dots-bg',
  '.chat-user',
  '.chat-agent',
  '.writing-vertical',

  // Layout utilities
  '.panel-transition',
  '.sidebar-collapsed',
  '.canvas-closed',
  '.sidebar-active',
  '.active-nav',

  // Animation utilities
  '.animate-status-pulse',
  '.animate-status-spin',
  '.animate-reveal',
  '.animate-image-reveal',
  '.animate-fade-in',
  '.animate-pulse',
  '.animate-spin',
  '.animate-pulse-border-blue',
  '.animate-pulse-border-red',
  '.animate-pulse-border-amber',
  '.animate-slide-in',

  // Sidebar animation utilities
  '.breathing-dot-1',
  '.breathing-dot-2',
  '.breathing-dot-3',
  '.project-selection-bounce',
  '.project-underline',
  '.no-scrollbar',

  // Stagger delay classes
  '.delay-1',
  '.delay-2',
  '.delay-3',

  // Prose theme overrides
  '.prose',

  // Focus utility classes
  '.focus-ring-gold',
  '.focus-ring-error',
];

interface ClassLocation {
  className: string;
  line: number;
  layered: boolean;
  layerName: string | null;
}

/**
 * Parses a CSS string and determines, for each given class name, whether it
 * appears inside a @layer block.
 *
 * Returns a map of className -> { layered, layerName, line }.
 */
function findClassLayerStatus(
  css: string,
  classNames: string[],
): Map<string, ClassLocation> {
  const results = new Map<string, ClassLocation>();
  const lines = css.split('\n');

  // Track nesting depth and what layers we are inside.
  type BlockKind = 'layer-base' | 'layer-components' | 'layer-utilities' | 'other-layer' | 'keyframes' | 'media' | 'rule';
  const stack: BlockKind[] = [];

  const getCurrentLayer = (): string | null => {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i] === 'layer-base') return 'base';
      if (stack[i] === 'layer-components') return 'components';
      if (stack[i] === 'layer-utilities') return 'utilities';
      if (stack[i] === 'other-layer') return 'other';
    }
    return null;
  };

  const countBraces = (s: string): { open: number; close: number } => {
    const stripped = s
      .replace(/\/\*.*?\*\//g, '')
      .replace(/"[^"]*"/g, '""')
      .replace(/'[^']*'/g, "''");
    const open = (stripped.match(/\{/g) || []).length;
    const close = (stripped.match(/\}/g) || []).length;
    return { open, close };
  };

  let lineNumber = 0;

  for (const rawLine of lines) {
    lineNumber++;
    const trimmed = rawLine.trim();

    // Detect layer openers
    if (trimmed.startsWith('@layer base')) {
      stack.push('layer-base');
      const { open, close } = countBraces(trimmed);
      for (let i = 1; i < open; i++) stack.push('rule');
      for (let i = 0; i < close; i++) stack.pop();
      continue;
    }

    if (trimmed.startsWith('@layer components')) {
      stack.push('layer-components');
      const { open, close } = countBraces(trimmed);
      for (let i = 1; i < open; i++) stack.push('rule');
      for (let i = 0; i < close; i++) stack.pop();
      continue;
    }

    if (trimmed.startsWith('@layer utilities')) {
      stack.push('layer-utilities');
      const { open, close } = countBraces(trimmed);
      for (let i = 1; i < open; i++) stack.push('rule');
      for (let i = 0; i < close; i++) stack.pop();
      continue;
    }

    if (trimmed.startsWith('@layer ') && !trimmed.startsWith('@layer base') && !trimmed.startsWith('@layer components') && !trimmed.startsWith('@layer utilities')) {
      stack.push('other-layer');
      const { open, close } = countBraces(trimmed);
      for (let i = 1; i < open; i++) stack.push('rule');
      for (let i = 0; i < close; i++) stack.pop();
      continue;
    }

    if (trimmed.startsWith('@keyframes')) {
      stack.push('keyframes');
      const { open, close } = countBraces(trimmed);
      for (let i = 1; i < open; i++) stack.push('rule');
      for (let i = 0; i < close; i++) stack.pop();
      continue;
    }

    if (trimmed.startsWith('@media') || trimmed.startsWith('@supports') || trimmed.startsWith('@container')) {
      stack.push('media');
      const { open, close } = countBraces(trimmed);
      for (let i = 1; i < open; i++) stack.push('rule');
      for (let i = 0; i < close; i++) stack.pop();
      continue;
    }

    // Count braces on ordinary lines
    const { open, close } = countBraces(trimmed);
    for (let i = 0; i < open; i++) stack.push('rule');
    for (let i = 0; i < close; i++) {
      if (stack.length > 0) stack.pop();
    }

    // Check if this line contains any of the class selectors we care about
    for (const className of classNames) {
      // Only record first occurrence (the definition, not reduced-motion overrides)
      if (results.has(className)) continue;

      // Check if this line is a selector line containing the class name
      const escapedName = className.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(`${escapedName}(?=[\\s:{,.]|$)`);
      if (regex.test(trimmed) && !trimmed.startsWith('/*') && !trimmed.startsWith('*')) {
        const layer = getCurrentLayer();
        results.set(className, {
          className,
          line: lineNumber,
          layered: layer !== null,
          layerName: layer,
        });
      }
    }
  }

  return results;
}

// ---- Tests ----

describe('design-system/styles/globals.css -- component class layer enforcement', () => {
  let cssContent: string;

  beforeAll(() => {
    const cssPath = resolve(__dirname, '../../../design-system/styles/globals.css');
    cssContent = readFileSync(cssPath, 'utf-8');
  });

  it('CSS file exists and is non-empty', () => {
    expect(cssContent).toBeTruthy();
    expect(cssContent.length).toBeGreaterThan(100);
  });

  it('all component classes must be inside a @layer block', () => {
    const statuses = findClassLayerStatus(cssContent, COMPONENT_CLASSES_REQUIRING_LAYER);

    const unlayered: ClassLocation[] = [];
    const notFound: string[] = [];

    for (const className of COMPONENT_CLASSES_REQUIRING_LAYER) {
      const status = statuses.get(className);
      if (!status) {
        notFound.push(className);
        continue;
      }
      if (!status.layered) {
        unlayered.push(status);
      }
    }

    if (unlayered.length > 0) {
      const report = unlayered
        .map(v => `  Line ${v.line}: ${v.className} (unlayered -- should be in @layer components)`)
        .join('\n');

      throw new Error(
        `Found ${unlayered.length} unlayered component class(es) in globals.css.\n` +
        `These will override ALL Tailwind utility classes because unlayered styles\n` +
        `beat @layer utilities per the CSS spec.\n\n` +
        `Fix: wrap each class in @layer components { ... }\n\n` +
        `Unlayered classes:\n${report}\n\n` +
        `See: docs/design/reference/tailwind-v4-conventions.md`,
      );
    }

    // It's OK if a class was not found (maybe it was renamed or removed).
    // But we should have found at least most of them.
    expect(unlayered).toHaveLength(0);
  });

  it('.active-nav must not use !important for border-color when in a layer', () => {
    // Once .active-nav is layered, the !important is unnecessary and aggressive.
    // Tailwind utilities should be able to override it naturally via cascade.
    const activeNavMatch = cssContent.match(/\.active-nav\s*\{[^}]*\}/);
    expect(activeNavMatch).toBeTruthy();
    // After the fix, !important should be removed from the layered .active-nav
    expect(activeNavMatch![0]).not.toContain('!important');
  });

  it('.sidebar-collapsed must not use !important when in a layer', () => {
    // Same reasoning as .active-nav -- once layered, !important is overkill
    const match = cssContent.match(/\.sidebar-collapsed\s*\{[^}]*\}/);
    expect(match).toBeTruthy();
    expect(match![0]).not.toContain('!important');
  });

  it('.canvas-closed must not use !important when in a layer', () => {
    const match = cssContent.match(/\.canvas-closed\s*\{[^}]*\}/);
    expect(match).toBeTruthy();
    expect(match![0]).not.toContain('!important');
  });

  it('component classes should be in @layer components (not @layer base)', () => {
    const statuses = findClassLayerStatus(cssContent, [
      '.btn-gold-slide',
      '.active-nav',
      '.animate-status-pulse',
      '.thinking-block',
    ]);

    for (const [className, status] of statuses) {
      if (status.layered) {
        // Component classes should be in 'components', not 'base'
        expect(
          status.layerName,
          `${className} at line ${status.line} should be in @layer components, not @layer ${status.layerName}`,
        ).toBe('components');
      }
    }
  });

  describe('parser self-checks', () => {
    it('detects a class inside @layer components as layered', () => {
      const snippet = '@layer components {\n  .my-class { color: red; }\n}';
      const result = findClassLayerStatus(snippet, ['.my-class']);
      expect(result.get('.my-class')?.layered).toBe(true);
      expect(result.get('.my-class')?.layerName).toBe('components');
    });

    it('detects a class outside any layer as unlayered', () => {
      const snippet = '.my-class { color: red; }';
      const result = findClassLayerStatus(snippet, ['.my-class']);
      expect(result.get('.my-class')?.layered).toBe(false);
    });

    it('detects a class inside @layer base as layered', () => {
      const snippet = '@layer base {\n  .my-class { color: red; }\n}';
      const result = findClassLayerStatus(snippet, ['.my-class']);
      expect(result.get('.my-class')?.layered).toBe(true);
      expect(result.get('.my-class')?.layerName).toBe('base');
    });
  });
});
