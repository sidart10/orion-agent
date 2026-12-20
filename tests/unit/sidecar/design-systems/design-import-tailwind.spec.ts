/**
 * Integration: `orion design import` source resolver discovers + reads a
 * tailwind.config and the chain binds it onto the canonical contract — the
 * gap this slice closes (a brand defined only in tailwind.config, no :root CSS,
 * previously yielded nothing).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

import { resolveSourceCss } from '../../../../src-tauri/sidecar/cli/commands/design.mjs';
import { extractTailwindTokens } from '../../../../src-tauri/sidecar/design-systems/extract-tailwind.mjs';
import { extractSourceTokens } from '../../../../src-tauri/sidecar/design-systems/extract-css.mjs';
import { bindTokens } from '../../../../src-tauri/sidecar/design-systems/token-contract.mjs';

const TW_CONFIG = `
import type { Config } from 'tailwindcss'
export default {
  theme: {
    extend: {
      colors: {
        primary: '#6366f1',
        background: '#faf8f5',
        foreground: '#1a1a1a',
        border: '#e5e5e5',
      },
      fontFamily: { sans: ['Inter', 'sans-serif'], display: ['Cardo', 'serif'] },
      borderRadius: { DEFAULT: '0.5rem' },
    },
  },
} satisfies Config
`;

describe('design import: tailwind config discovery + bind', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orion-tw-brand-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('finds a root tailwind.config.ts in a dir with NO css and binds its tokens', async () => {
    writeFileSync(join(dir, 'tailwind.config.ts'), TW_CONFIG);

    const resolved = await resolveSourceCss(dir);
    expect(resolved.tailwindConfigText).toBeTruthy();
    expect(resolved.cssText.trim()).toBe(''); // no css in this brand

    const toks = extractTailwindTokens(resolved.tailwindConfigText!, 'tw');
    const { tokens } = bindTokens(toks);
    expect(tokens['--accent']).toBe('#6366f1');
    expect(tokens['--bg']).toBe('#faf8f5');
    expect(tokens['--fg']).toBe('#1a1a1a');
    expect(tokens['--font-display']).toContain('Cardo');
  });

  it('finds a tailwind.config nested under the repo (depth ≤ 3)', async () => {
    const nested = join(dir, 'packages', 'web');
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(nested, 'tailwind.config.js'), `module.exports = { theme: { extend: { colors: { primary: '#0a84ff' } } } }`);

    const resolved = await resolveSourceCss(dir);
    expect(resolved.tailwindConfigText).toContain('0a84ff');
  });

  it('CSS :root vars win over tailwind-config keys on a name clash', async () => {
    // Brand has BOTH a globals.css (:root --accent) and a tailwind config
    // (primary). The CSS token is authoritative.
    writeFileSync(join(dir, 'globals.css'), `:root { --accent: #111111; }`);
    writeFileSync(join(dir, 'tailwind.config.js'), `module.exports = { theme: { extend: { colors: { primary: '#999999', background: '#fefefe' } } } }`);

    const resolved = await resolveSourceCss(dir);
    const cssTokens = extractSourceTokens(resolved.cssText, 'css');
    const have = new Set(cssTokens.map((t: any) => t.name));
    const twTokens = extractTailwindTokens(resolved.tailwindConfigText!, 'tw').filter(
      (t: any) => !have.has(t.name),
    );
    const { tokens } = bindTokens([...cssTokens, ...twTokens]);
    // --accent comes from the CSS :root (#111111), NOT the config's primary.
    expect(tokens['--accent']).toBe('#111111');
    // but background (only in the config) still fills --bg.
    expect(tokens['--bg']).toBe('#fefefe');
  });

  it('ignores node_modules when discovering the config', async () => {
    const nm = join(dir, 'node_modules', 'some-pkg');
    mkdirSync(nm, { recursive: true });
    writeFileSync(join(nm, 'tailwind.config.js'), `module.exports = { theme: { colors: { primary: '#deadbe' } } }`);
    // Only a css file at root, no real config.
    writeFileSync(join(dir, 'styles.css'), `:root { --fg: #222; }`);

    const resolved = await resolveSourceCss(dir);
    expect(resolved.tailwindConfigText ?? '').not.toContain('deadbe');
  });
});
