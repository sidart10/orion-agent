/**
 * Integration: `orion design import --from <registry-item.json>` resolves a
 * local shadcn registry item to :root CSS that binds onto the contract.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

import { resolveSourceCss } from '../../../../src-tauri/sidecar/cli/commands/design.mjs';
import { extractSourceTokens } from '../../../../src-tauri/sidecar/design-systems/extract-css.mjs';
import { bindTokens } from '../../../../src-tauri/sidecar/design-systems/token-contract.mjs';

const REGISTRY_ITEM = JSON.stringify({
  name: 'acme-theme',
  type: 'registry:theme',
  cssVars: {
    theme: { radius: '0.5rem' },
    light: {
      background: '0 0% 100%',
      foreground: '222.2 47.4% 11.2%',
      primary: '262.1 83.3% 57.8%',
      border: '214.3 31.8% 91.4%',
    },
  },
});

describe('design import: shadcn registry-item .json', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orion-shadcn-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('resolves a local registry .json to shadcn-typed :root CSS and binds it', async () => {
    const file = join(dir, 'theme.json');
    writeFileSync(file, REGISTRY_ITEM);

    const resolved = await resolveSourceCss(file);
    expect(resolved.sourceType).toBe('shadcn');
    expect(resolved.cssText).toContain(':root');
    expect(resolved.defaultName).toBeTruthy();

    const { tokens } = bindTokens(extractSourceTokens(resolved.cssText, 'shadcn'));
    expect(tokens['--bg']).toBe('hsl(0 0% 100%)');
    expect(tokens['--accent']).toBe('hsl(262.1 83.3% 57.8%)');
    expect(tokens['--border']).toBe('hsl(214.3 31.8% 91.4%)');
    expect(tokens['--radius-md']).toBe('0.5rem');
  });

  it('throws a helpful error when a .json is not a shadcn registry item', async () => {
    const file = join(dir, 'package.json');
    writeFileSync(file, JSON.stringify({ name: 'x', version: '1.0.0' }));
    await expect(resolveSourceCss(file)).rejects.toThrow(/not a shadcn registry item/i);
  });
});
