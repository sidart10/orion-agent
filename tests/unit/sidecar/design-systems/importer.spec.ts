/**
 * Brand importer (Wave C) — deterministic core.
 *
 * Covers the three pure modules that turn a brand's CSS into an Orion design
 * system: token-contract (needle-matching + fallback + render), extract-css
 * (custom-property + font capture + shadcn HSL normalisation), and import
 * (file assembly). The folder-write + CLI paths are exercised manually; these
 * lock the deterministic mapping that is the whole point of porting it as code.
 */
import { describe, it, expect } from 'vitest';

import {
  bindTokens,
  renderTokensCss,
  CANONICAL_TOKENS,
  DEFAULT_TOKENS,
  isColorValue,
  isFontValue,
  isLengthLike,
} from '../../../../src-tauri/sidecar/design-systems/token-contract.mjs';
import {
  extractCustomProperties,
  extractFontFamilies,
  extractSourceTokens,
  extractStyleBlocksFromHtml,
  extractStylesheetLinks,
} from '../../../../src-tauri/sidecar/design-systems/extract-css.mjs';
import {
  buildDesignSystemFiles,
  slugify,
} from '../../../../src-tauri/sidecar/design-systems/import.mjs';

const byName = (bindings: any[], name: string) => bindings.find((b) => b.name === name);

describe('token-contract: bindTokens', () => {
  it('binds an exact source token name at high confidence', () => {
    const { bindings } = bindTokens([{ name: '--accent', value: '#ff0000' }]);
    const accent = byName(bindings, '--accent');
    expect(accent.value).toBe('#ff0000');
    expect(accent.confidence).toBe('high');
    expect(accent.sourceName).toBe('--accent');
  });

  it('maps brand-named tokens onto canonical roles via needles (medium)', () => {
    const { bindings } = bindTokens([
      { name: '--background', value: '#0b0d12' },
      { name: '--primary', value: '#5b8cff' },
      { name: '--foreground', value: '#e8ecf4' },
      { name: '--muted-foreground', value: '#9aa3b2' },
      { name: '--destructive', value: '#ef4444' },
      { name: '--card', value: '#14171f' },
    ]);
    expect(byName(bindings, '--bg').value).toBe('#0b0d12');
    expect(byName(bindings, '--accent').value).toBe('#5b8cff'); // primary → accent
    expect(byName(bindings, '--fg').value).toBe('#e8ecf4');
    expect(byName(bindings, '--muted').value).toBe('#9aa3b2');
    expect(byName(bindings, '--danger').value).toBe('#ef4444'); // destructive → danger
    expect(byName(bindings, '--surface').value).toBe('#14171f'); // card → surface
    expect(byName(bindings, '--accent').confidence).toBe('medium');
  });

  it('prefers the exact name over a needle candidate', () => {
    const { bindings } = bindTokens([
      { name: '--primary', value: '#111111' },
      { name: '--accent', value: '#222222' },
    ]);
    expect(byName(bindings, '--accent').value).toBe('#222222'); // exact wins over primary
    expect(byName(bindings, '--accent').confidence).toBe('high');
  });

  // ── B.1 hardening: exact-name match must also be the right ROLE TYPE ────────
  it('does not bind a wrong-typed exact-name token at high confidence', () => {
    // A source token whose NAME equals the canonical name but whose VALUE is the
    // wrong role type (`--accent` as a length) must NOT exact-match high — it
    // falls through to the heuristic/fallback. (B.1: validator gate on step 1.)
    const { bindings } = bindTokens([{ name: '--accent', value: '0.5rem' }]);
    const accent = byName(bindings, '--accent');
    expect(accent.value).toBe(DEFAULT_TOKENS['--accent']); // fell back
    expect(accent.confidence).toBe('low'); // core token, no source-backed match
  });

  it('still binds a correctly-typed exact-name token at high confidence', () => {
    const { bindings } = bindTokens([{ name: '--accent', value: '#abc' }]);
    const accent = byName(bindings, '--accent');
    expect(accent.value).toBe('#abc');
    expect(accent.confidence).toBe('high');
  });

  it('a wrong-typed exact still yields to a correctly-typed needle candidate', () => {
    // `--accent: 0.5rem` (wrong type) is skipped; `--primary: #5b8cff` (needle) binds medium.
    const { bindings } = bindTokens([
      { name: '--accent', value: '0.5rem' },
      { name: '--primary', value: '#5b8cff' },
    ]);
    const accent = byName(bindings, '--accent');
    expect(accent.value).toBe('#5b8cff');
    expect(accent.confidence).toBe('medium');
    expect(accent.sourceName).toBe('--primary');
  });

  it('exact-match without a role hint still binds regardless of value shape', () => {
    // `--text-base` has no ROLE_HINTS entry → the exact-match path keeps its
    // original loose behavior (type/scale tokens nobody role-validates).
    const { bindings } = bindTokens([{ name: '--text-base', value: '1.0625rem' }]);
    const t = byName(bindings, '--text-base');
    expect(t.value).toBe('1.0625rem');
    expect(t.confidence).toBe('high');
  });

  it('does not bind a font value to a colour role (validator gate)', () => {
    const { bindings } = bindTokens([{ name: '--brand', value: 'Inter, sans-serif' }]);
    // "brand" is an --accent needle, but the value is a font → rejected → fallback
    const accent = byName(bindings, '--accent');
    expect(accent.value).toBe(DEFAULT_TOKENS['--accent']);
    expect(accent.confidence).toBe('low'); // core token fell back
  });

  it('falls back: core → low, structural → fallback', () => {
    const { bindings } = bindTokens([]);
    expect(byName(bindings, '--accent').confidence).toBe('low'); // core
    expect(byName(bindings, '--accent').value).toBe(DEFAULT_TOKENS['--accent']);
    expect(byName(bindings, '--radius-md').confidence).toBe('fallback'); // structural
  });

  it('reports core coverage and a grade', () => {
    const { report } = bindTokens([
      { name: '--background', value: '#fff' },
      { name: '--foreground', value: '#000' },
      { name: '--primary', value: '#08f' },
    ]) as any;
    expect(report.coreTokens).toBe(CANONICAL_TOKENS.filter((t) => t.core).length);
    expect(report.coreSourceBacked).toBeGreaterThanOrEqual(3);
    expect(['excellent', 'usable', 'needs-review', 'thin']).toContain(report.grade);
    expect(report.score).toBeGreaterThan(0);
  });
});

describe('token-contract: renderTokensCss', () => {
  it('emits a :root block with every canonical token + the preview tokens', () => {
    const { bindings } = bindTokens([{ name: '--primary', value: '#5b8cff' }]);
    const css = renderTokensCss(bindings, { name: 'Acme', sourceLabel: 'acme.css' });
    expect(css).toContain(':root {');
    expect(css).toContain('Imported from: acme.css');
    for (const name of ['--bg', '--surface', '--fg', '--muted', '--border', '--accent', '--font-display', '--font-body']) {
      expect(css).toContain(`${name}:`); // preview parser depends on these
    }
    // group comments present
    expect(css).toContain('/* Surface */');
    expect(css).toContain('/* Accent */');
  });
});

describe('token-contract: validators', () => {
  it('isColorValue accepts hex/rgb/hsl/oklch/color-mix/var, rejects fonts', () => {
    expect(isColorValue('#abc')).toBe(true);
    expect(isColorValue('oklch(60% 0.2 25)')).toBe(true);
    expect(isColorValue('color-mix(in oklab, red, black 8%)')).toBe(true);
    expect(isColorValue('Inter, sans-serif')).toBe(false);
  });
  it('isFontValue accepts font stacks, isLengthLike accepts lengths', () => {
    expect(isFontValue('"Geist", system-ui, sans-serif')).toBe(true);
    expect(isLengthLike('0.5rem')).toBe(true);
    expect(isLengthLike('clamp(1rem, 2vw, 3rem)')).toBe(true);
    expect(isLengthLike('#fff')).toBe(false);
  });
});

describe('extract-css', () => {
  it('extracts --x: y declarations, first occurrence wins, comments stripped', () => {
    const css = `
      /* theme */
      :root { --primary: #08f; --bg: #fff; }
      .dark { --primary: #036; }
    `;
    const tokens = extractCustomProperties(css, 'x.css');
    const primary = tokens.find((t) => t.name === '--primary');
    expect(primary!.value).toBe('#08f'); // first (light) wins
    expect(tokens.find((t) => t.name === '--bg')!.value).toBe('#fff');
  });

  it('normalises shadcn bare HSL triplets to hsl(...)', () => {
    const tokens = extractCustomProperties(':root{--primary:222 47% 11%;}', 'x');
    expect(tokens.find((t) => t.name === '--primary')!.value).toBe('hsl(222 47% 11%)');
  });

  it('synthesises --font-body / --font-display from font-family rules', () => {
    const css = `body { font-family: "Söhne", system-ui; } h1 { font-family: "GT Sectra", serif; }`;
    const fonts = extractFontFamilies(css, 'x');
    expect(fonts.find((f) => f.name === '--font-body')!.value).toContain('Söhne');
    expect(fonts.find((f) => f.name === '--font-display')!.value).toContain('GT Sectra');
  });

  it('a real --font-body var beats the synthetic one in combined capture', () => {
    const css = `:root{--font-body:"Real",sans-serif;} body{font-family:"Synth",sans-serif;}`;
    const tokens = extractSourceTokens(css, 'x');
    const body = tokens.filter((t) => t.name === '--font-body');
    expect(body).toHaveLength(1);
    expect(body[0].value).toContain('Real');
  });

  it('pulls <style> blocks and stylesheet links out of HTML', () => {
    const html = `<head><link rel="stylesheet" href="/a.css"><style>:root{--accent:#f00}</style></head>`;
    expect(extractStyleBlocksFromHtml(html)).toContain('--accent:#f00');
    expect(extractStylesheetLinks(html)).toEqual(['/a.css']);
  });
});

describe('import: buildDesignSystemFiles + slugify', () => {
  it('slugifies free text to kebab ascii', () => {
    expect(slugify('Acme Corp!')).toBe('acme-corp');
    expect(slugify('')).toBe('imported-brand');
  });

  it('assembles the four design-system files with valid metadata', () => {
    const sourceTokens = extractSourceTokens(
      ':root{--background:#0b0d12;--primary:#5b8cff;}body{font-family:"Geist",sans-serif;}',
      'acme.css',
    );
    const built = buildDesignSystemFiles({
      slug: 'acme',
      name: 'Acme',
      sourceTokens,
      source: { type: 'local', origin: 'acme.css' },
      importedAt: '2026-06-20T00:00:00Z',
    });
    expect(Object.keys(built.files).sort()).toEqual(['DESIGN.md', 'USAGE.md', 'manifest.json', 'tokens.css']);
    expect(built.files['DESIGN.md']).toContain('# Acme');
    const manifest = JSON.parse(built.files['manifest.json']);
    expect(manifest.id).toBe('acme');
    expect(manifest.source.origin).toBe('acme.css');
    expect(manifest.importedAt).toBe('2026-06-20T00:00:00Z');
    // tokens.css carries the extracted accent
    expect(built.files['tokens.css']).toContain('--accent: #5b8cff;');
  });
});
