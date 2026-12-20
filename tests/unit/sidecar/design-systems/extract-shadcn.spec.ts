/**
 * shadcn registry → tokens. The cssVars block renders to :root CSS, which
 * flows through the existing extractSourceTokens (bare-HSL wrapping) +
 * bindTokens (ROLE_HINTS) pipeline.
 */
import { describe, expect, it } from 'vitest';

import {
  parseShadcnRegistry,
  shadcnRegistryToCss,
  looksLikeShadcnJson,
} from '../../../../src-tauri/sidecar/design-systems/extract-shadcn.mjs';
import { extractSourceTokens } from '../../../../src-tauri/sidecar/design-systems/extract-css.mjs';
import { bindTokens } from '../../../../src-tauri/sidecar/design-systems/token-contract.mjs';

const CLASSIC = JSON.stringify({
  name: 'acme-theme',
  type: 'registry:theme',
  cssVars: {
    theme: { radius: '0.5rem' },
    light: {
      background: '0 0% 100%',
      foreground: '222.2 47.4% 11.2%',
      primary: '222.2 47.4% 11.2%',
      border: '214.3 31.8% 91.4%',
      muted: '210 40% 96.1%',
    },
    dark: { background: '222.2 47.4% 11.2%' },
  },
});

describe('parseShadcnRegistry', () => {
  it('accepts a registry item with cssVars', () => {
    expect(parseShadcnRegistry(CLASSIC)?.cssVars).toBeTruthy();
    expect(looksLikeShadcnJson(CLASSIC)).toBe(true);
  });
  it('accepts a registry index and picks the first item with cssVars', () => {
    const index = JSON.stringify({ items: [{ name: 'x' }, { name: 'y', cssVars: { light: { primary: '0 0% 0%' } } }] });
    expect(parseShadcnRegistry(index)?.name).toBe('y');
  });
  it('rejects non-shadcn JSON and non-JSON', () => {
    expect(parseShadcnRegistry('{"foo":1}')).toBeNull();
    expect(parseShadcnRegistry('not json')).toBeNull();
    expect(looksLikeShadcnJson('<html></html>')).toBe(false);
  });
});

describe('shadcnRegistryToCss', () => {
  it('merges theme + light into a :root block (light wins)', () => {
    const css = shadcnRegistryToCss(parseShadcnRegistry(CLASSIC)!);
    expect(css).toContain(':root');
    expect(css).toContain('--background: 0 0% 100%;');
    expect(css).toContain('--radius: 0.5rem;');
    expect(css).toContain('--primary: 222.2 47.4% 11.2%;');
    // dark is not emitted (light-first capture)
    expect(css).not.toContain('222.2 47.4% 11.2%;\n}'); // sanity: no stray dark-only
  });
  it('prefixes bare keys and preserves already-prefixed ones (tailwind v4 / oklch)', () => {
    const item = parseShadcnRegistry(
      JSON.stringify({ cssVars: { light: { '--radius': '0.625rem', primary: 'oklch(0.21 0.006 285.9)' } } }),
    )!;
    const css = shadcnRegistryToCss(item);
    expect(css).toContain('--radius: 0.625rem;');
    expect(css).toContain('--primary: oklch(0.21 0.006 285.9);');
  });
  it('returns empty string when there is no usable cssVars', () => {
    expect(shadcnRegistryToCss({ cssVars: {} })).toBe('');
    expect(shadcnRegistryToCss({} as any)).toBe('');
  });
});

describe('end-to-end: shadcn registry -> bindTokens', () => {
  it('binds a classic bare-HSL shadcn theme onto the canonical contract', () => {
    const css = shadcnRegistryToCss(parseShadcnRegistry(CLASSIC)!);
    const toks = extractSourceTokens(css, 'shadcn');
    const { tokens } = bindTokens(toks);
    // background -> --bg (bare HSL wrapped to hsl())
    expect(tokens['--bg']).toBe('hsl(0 0% 100%)');
    // primary -> --accent
    expect(tokens['--accent']).toBe('hsl(222.2 47.4% 11.2%)');
    expect(tokens['--border']).toBe('hsl(214.3 31.8% 91.4%)');
    // radius -> --radius-md
    expect(tokens['--radius-md']).toBe('0.5rem');
  });

  it('binds an oklch (tailwind v4) shadcn theme', () => {
    const item = parseShadcnRegistry(
      JSON.stringify({
        cssVars: {
          theme: { '--radius': '0.625rem' },
          light: {
            background: 'oklch(1 0 0)',
            foreground: 'oklch(0.141 0.005 285.8)',
            primary: 'oklch(0.21 0.006 285.9)',
          },
        },
      }),
    )!;
    const css = shadcnRegistryToCss(item);
    const { tokens } = bindTokens(extractSourceTokens(css, 'shadcn'));
    expect(tokens['--bg']).toBe('oklch(1 0 0)');
    expect(tokens['--accent']).toBe('oklch(0.21 0.006 285.9)');
    expect(tokens['--radius-md']).toBe('0.625rem');
  });
});
