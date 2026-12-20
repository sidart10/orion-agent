/**
 * CSS Token Sync Guard
 *
 * Verifies that the 4 CSS custom property blocks in design-system/styles/globals.css
 * stay synchronized with each other. See the architecture comment at the top of that
 * file for WHY the duplication exists and cannot be eliminated with plain CSS.
 *
 * Three invariants are enforced:
 *
 * 1. html.dark  ↔  @media (prefers-color-scheme: dark) :root
 *    These two blocks must declare exactly the same custom properties with exactly
 *    the same values. They serve the same purpose via different mechanisms (class vs
 *    media query), so they must stay identical.
 *
 * 2. html.light  ⊇  :root (theme tokens only)
 *    html.light must redeclare every theme-sensitive custom property that appears in
 *    :root. "Theme-sensitive" means --orion-* colors and the shadcn variables
 *    (--background, --foreground, --card, etc.). Layout/spacing/typography/animation
 *    tokens are excluded because they do not change between themes.
 *
 * 3. No orphaned overrides
 *    html.dark and html.light must not declare any custom property that does not
 *    appear in the base blocks (:root or @media dark :root).
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Strips CSS block comments (slash-star ... star-slash) from a CSS string so
 * that selectors mentioned inside comments (e.g. in architecture notes) do not
 * confuse the block parser.
 */
function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

/**
 * Parses a CSS source string and returns a Map of all custom property
 * declarations found inside the FIRST block matching selectorPattern.
 *
 * The caller is responsible for passing a stripped (comment-free) CSS string
 * so that selectors mentioned inside comments are not matched.
 */
function parseBlock(css: string, selectorPattern: RegExp): Map<string, string> {
  const selectorMatch = selectorPattern.exec(css);
  if (!selectorMatch) {
    return new Map();
  }

  // Walk forward from the opening brace to find the matching closing brace,
  // handling nested braces (e.g. @supports inside @media).
  const openBraceIndex = css.indexOf('{', selectorMatch.index);
  if (openBraceIndex === -1) return new Map();

  let depth = 0;
  let end = -1;
  for (let i = openBraceIndex; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}') {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end === -1) return new Map();

  const block = css.slice(openBraceIndex + 1, end);
  return parseCustomProperties(block);
}

/**
 * Extracts all `--name: value;` declarations from a CSS text fragment and
 * returns a Map<name, value> with normalised whitespace in values.
 */
function parseCustomProperties(css: string): Map<string, string> {
  const props = new Map<string, string>();

  // Match --property-name: <value up to semicolon or end-of-block>
  // Values can span to the next semicolon; this handles multi-word values,
  // rgba(), cubic-bezier(), etc.
  const RE = /(--([\w-]+))\s*:\s*([^;]+);/g;
  let m: RegExpExecArray | null;
  while ((m = RE.exec(css)) !== null) {
    const name = m[1].trim();
    // Collapse internal whitespace to a single space for comparison.
    const value = m[3].replace(/\s+/g, ' ').trim();
    props.set(name, value);
  }

  return props;
}

/**
 * Extracts the inner :root block from inside the FIRST @media (prefers-color-scheme: dark)
 * block. Returns an empty Map if nothing is found.
 */
function parseMediaDarkRoot(css: string): Map<string, string> {
  // Find @media (prefers-color-scheme: dark) { :root { ... } }
  const mediaMatch = /(@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)\s*\{)/.exec(css);
  if (!mediaMatch) return new Map();

  // Walk forward to find the @media's own closing brace.
  const mediaOpenBrace = css.indexOf('{', mediaMatch.index);
  let mediaDepth = 0;
  let mediaEnd = -1;
  for (let i = mediaOpenBrace; i < css.length; i++) {
    if (css[i] === '{') mediaDepth++;
    else if (css[i] === '}') {
      mediaDepth--;
      if (mediaDepth === 0) {
        mediaEnd = i;
        break;
      }
    }
  }
  if (mediaEnd === -1) return new Map();

  // Within the @media block find the :root block.
  const mediaBody = css.slice(mediaOpenBrace + 1, mediaEnd);
  return parseBlock(mediaBody, /:root\s*\{/);
}

// ---------------------------------------------------------------------------
// Classifier: is a property theme-sensitive?
// Theme-sensitive properties change between light and dark and therefore MUST
// appear in html.light to prevent the @media dark override from leaking
// through when the user manually selects light mode on a dark-OS.
// ---------------------------------------------------------------------------

/**
 * Returns true if the property is a theme-sensitive token that must be
 * redeclared in html.light. We include:
 *   - All --orion-* properties that carry colour information.
 *   - All shadcn semantic variables.
 *
 * We EXCLUDE layout / spacing / typography / animation tokens because they
 * do not change between themes.
 */
function isThemeSensitive(name: string): boolean {
  // Shadcn variables that appear in :root and need overriding in html.light.
  const SHADCN_THEME_VARS = new Set([
    '--background',
    '--foreground',
    '--card',
    '--card-foreground',
    '--popover',
    '--popover-foreground',
    '--secondary',
    '--secondary-foreground',
    '--muted',
    '--muted-foreground',
    '--accent',
    '--accent-foreground',
    '--destructive',
    '--destructive-foreground',
    '--border',
    '--input',
    '--ring',
  ]);

  if (SHADCN_THEME_VARS.has(name)) return true;

  // All --orion-* vars are theme-sensitive UNLESS they are layout/typography/
  // animation tokens that are explicitly non-thematic.
  if (!name.startsWith('--orion-')) return false;

  // Layout / structural tokens — do NOT change between themes.
  const NON_THEMATIC_PREFIXES = [
    '--orion-header-height',
    '--orion-sidebar-',
    '--orion-rail-',
    '--orion-content-',
    '--orion-canvas-',
    '--orion-context-',
    '--orion-chat-',
    '--orion-grid-',
    '--orion-scrollbar-width',
    '--orion-breakpoint-',
    '--orion-radius',
    '--orion-font-',
    '--orion-tracking-',
    '--orion-text-display',
    '--orion-easing',
    '--orion-duration-',
    '--orion-delay-',
    '--orion-shadow',
  ];

  for (const prefix of NON_THEMATIC_PREFIXES) {
    if (name.startsWith(prefix)) return false;
  }

  // Everything else under --orion-* is a colour / theme token.
  return true;
}

// ---------------------------------------------------------------------------
// Formatting helpers for failure messages
// ---------------------------------------------------------------------------

function formatValueDiff(
  label: string,
  name: string,
  valueA: string,
  labelA: string,
  valueB: string,
  labelB: string,
): string {
  return `${label}: ${name}\n  ${labelA}: ${valueA}\n  ${labelB}: ${valueB}`;
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe('CSS token sync — design-system/styles/globals.css', () => {
  let css: string;
  let rootProps: Map<string, string>;
  let mediaDarkProps: Map<string, string>;
  let htmlDarkProps: Map<string, string>;
  let htmlLightProps: Map<string, string>;

  beforeAll(() => {
    const cssPath = resolve(
      __dirname,
      '../../../design-system/styles/globals.css',
    );
    css = readFileSync(cssPath, 'utf-8');

    // Strip comments BEFORE parsing so that selectors mentioned in the
    // architecture comment block do not confuse the block extractor.
    const stripped = stripComments(css);

    rootProps = parseBlock(stripped, /:root\s*\{/);
    mediaDarkProps = parseMediaDarkRoot(stripped);
    htmlDarkProps = parseBlock(stripped, /html\.dark\s*\{/);
    htmlLightProps = parseBlock(stripped, /html\.light\s*\{/);
  });

  // -------------------------------------------------------------------------
  // Sanity checks — confirm the parser found the 4 blocks
  // -------------------------------------------------------------------------

  describe('parser sanity checks', () => {
    it('should find at least 30 custom properties in :root', () => {
      expect(rootProps.size).toBeGreaterThanOrEqual(30);
    });

    it('should find at least 10 custom properties in @media dark :root', () => {
      expect(mediaDarkProps.size).toBeGreaterThanOrEqual(10);
    });

    it('should find at least 10 custom properties in html.dark', () => {
      expect(htmlDarkProps.size).toBeGreaterThanOrEqual(10);
    });

    it('should find at least 20 custom properties in html.light', () => {
      expect(htmlLightProps.size).toBeGreaterThanOrEqual(20);
    });
  });

  // -------------------------------------------------------------------------
  // Invariant 1: html.dark  ↔  @media dark :root
  //
  // Every property in @media dark must appear in html.dark with the same
  // value, and vice versa.
  // -------------------------------------------------------------------------

  describe('Invariant 1: html.dark must exactly mirror @media (prefers-color-scheme: dark) :root', () => {
    it('every property in @media dark :root must appear in html.dark with the same value', () => {
      const mismatches: string[] = [];
      const missing: string[] = [];

      for (const [name, mediaValue] of mediaDarkProps) {
        if (!htmlDarkProps.has(name)) {
          missing.push(`  ${name}: ${mediaValue}  (present in @media dark, absent in html.dark)`);
        } else {
          const darkValue = htmlDarkProps.get(name)!;
          if (darkValue !== mediaValue) {
            mismatches.push(
              formatValueDiff(
                'VALUE MISMATCH',
                name,
                mediaValue,
                '@media dark',
                darkValue,
                'html.dark',
              ),
            );
          }
        }
      }

      const failures = [...missing, ...mismatches];
      if (failures.length > 0) {
        throw new Error(
          `html.dark is out of sync with @media dark :root:\n\n${failures.join('\n\n')}`,
        );
      }
    });

    it('every property in html.dark must appear in @media dark :root with the same value', () => {
      const mismatches: string[] = [];
      const missing: string[] = [];

      for (const [name, darkValue] of htmlDarkProps) {
        if (!mediaDarkProps.has(name)) {
          missing.push(`  ${name}: ${darkValue}  (present in html.dark, absent in @media dark)`);
        } else {
          const mediaValue = mediaDarkProps.get(name)!;
          if (darkValue !== mediaValue) {
            mismatches.push(
              formatValueDiff(
                'VALUE MISMATCH',
                name,
                darkValue,
                'html.dark',
                mediaValue,
                '@media dark',
              ),
            );
          }
        }
      }

      const failures = [...missing, ...mismatches];
      if (failures.length > 0) {
        throw new Error(
          `@media dark :root is out of sync with html.dark:\n\n${failures.join('\n\n')}`,
        );
      }
    });
  });

  // -------------------------------------------------------------------------
  // Invariant 2: html.light must contain all theme-sensitive :root tokens
  //
  // html.light is the "manual light" override that wins over @media dark when
  // OS=dark but the user has toggled to light mode. Every theme-sensitive
  // property from :root must be re-declared here with an identical value.
  // -------------------------------------------------------------------------

  describe('Invariant 2: html.light must redeclare all theme-sensitive :root tokens', () => {
    it('every theme-sensitive property in :root must appear in html.light with the same value', () => {
      const missing: string[] = [];
      const mismatches: string[] = [];

      for (const [name, rootValue] of rootProps) {
        if (!isThemeSensitive(name)) continue;

        if (!htmlLightProps.has(name)) {
          missing.push(`  ${name}: ${rootValue}  (present in :root, absent in html.light)`);
        } else {
          const lightValue = htmlLightProps.get(name)!;
          if (lightValue !== rootValue) {
            mismatches.push(
              formatValueDiff(
                'VALUE MISMATCH',
                name,
                rootValue,
                ':root',
                lightValue,
                'html.light',
              ),
            );
          }
        }
      }

      const failures = [...missing, ...mismatches];
      if (failures.length > 0) {
        throw new Error(
          `html.light is out of sync with :root (theme-sensitive tokens only):\n\n${failures.join('\n\n')}`,
        );
      }
    });
  });

  // -------------------------------------------------------------------------
  // Invariant 3: No orphaned overrides
  //
  // A property in html.dark or html.light that does not exist in the
  // corresponding base block is likely a typo or leftover from a rename.
  // -------------------------------------------------------------------------

  describe('Invariant 3: no orphaned overrides in html.dark or html.light', () => {
    it('html.dark must not declare any property absent from @media dark :root', () => {
      const orphans: string[] = [];
      for (const [name, value] of htmlDarkProps) {
        if (!mediaDarkProps.has(name)) {
          orphans.push(`  ${name}: ${value}`);
        }
      }
      if (orphans.length > 0) {
        throw new Error(
          `html.dark declares properties not present in @media dark :root (orphaned overrides):\n\n${orphans.join('\n')}`,
        );
      }
    });

    it('html.light must not declare any property absent from :root', () => {
      const orphans: string[] = [];
      for (const [name, value] of htmlLightProps) {
        if (!rootProps.has(name)) {
          orphans.push(`  ${name}: ${value}`);
        }
      }
      if (orphans.length > 0) {
        throw new Error(
          `html.light declares properties not present in :root (orphaned overrides):\n\n${orphans.join('\n')}`,
        );
      }
    });
  });
});
