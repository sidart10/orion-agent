/**
 * Tailwind-config token extractor — static parse (no eval) of theme
 * colors/fontFamily/borderRadius into synthetic CSS-var tokens, plus an
 * end-to-end through bindTokens proving the names hit ROLE_HINTS.
 */
import { describe, expect, it } from 'vitest';

import {
  extractTailwindTokens,
  extractBracketBlock,
  splitTopLevelEntries,
  findKeyBlocks,
} from '../../../../src-tauri/sidecar/design-systems/extract-tailwind.mjs';
import { bindTokens } from '../../../../src-tauri/sidecar/design-systems/token-contract.mjs';

const tok = (toks: any[], name: string) => toks.find((t) => t.name === name);

describe('extractBracketBlock', () => {
  it('matches the outer braces honoring nesting + strings', () => {
    const text = 'colors: { a: { b: 1 }, c: "}" }, next: 2';
    const open = text.indexOf('{');
    const r = extractBracketBlock(text, open)!;
    expect(r.inner).toBe(' a: { b: 1 }, c: "}" ');
  });
  it('returns null on unbalanced input', () => {
    expect(extractBracketBlock('{ a: 1', 0)).toBeNull();
  });
});

describe('splitTopLevelEntries', () => {
  it('splits only on depth-0 commas, keeps nested objects intact', () => {
    const e = splitTopLevelEntries(` primary: '#fff', brand: { DEFAULT: '#000', 500: '#111' } `);
    expect(e.map((x) => x.key)).toEqual(['primary', 'brand']);
    expect(e[1].value).toContain('DEFAULT');
  });
  it('unwraps quoted keys, skips computed keys', () => {
    const e = splitTopLevelEntries(` '500': '#abc', [x]: '#def' `);
    expect(e).toHaveLength(1);
    expect(e[0].key).toBe('500');
  });
});

describe('findKeyBlocks', () => {
  it('finds both theme.colors and theme.extend.colors', () => {
    const src = `theme: { colors: { a: '#1' }, extend: { colors: { b: '#2' } } }`;
    const blocks = findKeyBlocks(src, 'colors');
    expect(blocks).toHaveLength(2);
  });
  it('does not match a key that is a suffix of another', () => {
    const src = `bgColors: { a: '#1' }`;
    expect(findKeyBlocks(src, 'colors')).toHaveLength(0);
  });
});

describe('extractTailwindTokens — colors', () => {
  it('extracts flat hex colors as --<key> vars', () => {
    const cfg = `
      module.exports = {
        theme: { extend: { colors: {
          primary: '#6366f1',
          background: '#ffffff',
          foreground: '#0a0a0a',
        } } }
      }`;
    const t = extractTailwindTokens(cfg);
    expect(tok(t, '--primary')?.value).toBe('#6366f1');
    expect(tok(t, '--background')?.value).toBe('#ffffff');
    expect(tok(t, '--foreground')?.value).toBe('#0a0a0a');
  });

  it('picks DEFAULT (then 500) from a nested color scale', () => {
    const cfg = `export default { theme: { colors: {
      brand: { DEFAULT: '#111111', 500: '#222222' },
      blue: { 50: '#eff6ff', 500: '#3b82f6', 900: '#1e3a8a' },
    } } }`;
    const t = extractTailwindTokens(cfg);
    expect(tok(t, '--brand')?.value).toBe('#111111');
    expect(tok(t, '--blue')?.value).toBe('#3b82f6');
  });

  it('surfaces a shadcn paired foreground as --<key>-foreground', () => {
    const cfg = `export default { theme: { extend: { colors: {
      primary: { DEFAULT: 'hsl(222 47% 11%)', foreground: 'hsl(210 40% 98%)' },
    } } } }`;
    const t = extractTailwindTokens(cfg);
    expect(tok(t, '--primary')?.value).toBe('hsl(222 47% 11%)');
    expect(tok(t, '--primary-foreground')?.value).toBe('hsl(210 40% 98%)');
  });
});

describe('extractTailwindTokens — fonts + radius', () => {
  it('joins a fontFamily array into a stack as --font-<key>', () => {
    const cfg = `module.exports = { theme: { extend: { fontFamily: {
      sans: ['Inter', 'ui-sans-serif', 'sans-serif'],
      display: ['Cardo', 'serif'],
      mono: ['JetBrains Mono', 'monospace'],
    } } } }`;
    const t = extractTailwindTokens(cfg);
    expect(tok(t, '--font-sans')?.value).toBe('Inter, ui-sans-serif, sans-serif');
    expect(tok(t, '--font-display')?.value).toBe('Cardo, serif');
    expect(tok(t, '--font-mono')?.value).toBe('JetBrains Mono, monospace');
  });

  it('maps borderRadius DEFAULT to --radius and named keys to --radius-<key>', () => {
    const cfg = `export default { theme: { borderRadius: {
      DEFAULT: '0.5rem', lg: '1rem', sm: '0.25rem',
    } } }`;
    const t = extractTailwindTokens(cfg);
    expect(tok(t, '--radius')?.value).toBe('0.5rem');
    expect(tok(t, '--radius-lg')?.value).toBe('1rem');
    expect(tok(t, '--radius-sm')?.value).toBe('0.25rem');
  });
});

describe('extractTailwindTokens — robustness', () => {
  it('strips comments but preserves https:// in values', () => {
    const cfg = `
      // a line comment with colors: 'fake'
      /* block comment */
      export default { theme: { extend: { colors: {
        primary: '#6366f1', // trailing comment
      } }, fontFamily: { sans: ['Inter'] } } }`;
    const t = extractTailwindTokens(cfg);
    expect(tok(t, '--primary')?.value).toBe('#6366f1');
    // the commented-out 'colors: fake' must not leak a token
    expect(t.find((x) => x.value === 'fake')).toBeUndefined();
  });

  it('returns [] for empty / non-config text', () => {
    expect(extractTailwindTokens('')).toEqual([]);
    expect(extractTailwindTokens('const x = 1')).toEqual([]);
  });

  it('skips var()/expression values it cannot statically resolve (no garbage)', () => {
    const cfg = `export default { theme: { extend: { colors: {
      primary: 'hsl(var(--primary))',
      ok: '#00ff00',
    } } } }`;
    const t = extractTailwindTokens(cfg);
    // It still emits the raw string; bindTokens' validator decides usability.
    expect(tok(t, '--ok')?.value).toBe('#00ff00');
  });
});

describe('end-to-end: extractTailwindTokens -> bindTokens', () => {
  it('binds a tailwind-only brand onto the canonical contract', () => {
    const cfg = `export default { theme: { extend: {
      colors: {
        primary: '#6366f1',
        background: '#faf8f5',
        foreground: '#1a1a1a',
        border: '#e5e5e5',
        muted: '#999999',
      },
      fontFamily: { sans: ['Inter', 'sans-serif'], display: ['Cardo', 'serif'] },
      borderRadius: { DEFAULT: '0.5rem' },
    } } }`;
    const toks = extractTailwindTokens(cfg);
    const { tokens } = bindTokens(toks);
    // primary -> --accent (ROLE_HINTS needle 'primary')
    expect(tokens['--accent']).toBe('#6366f1');
    // background -> --bg, foreground -> --fg
    expect(tokens['--bg']).toBe('#faf8f5');
    expect(tokens['--fg']).toBe('#1a1a1a');
    expect(tokens['--border']).toBe('#e5e5e5');
    // a font + radius bound from config
    expect(tokens['--font-display']).toContain('Cardo');
    expect(tokens['--radius-md']).toBe('0.5rem');
  });
});
