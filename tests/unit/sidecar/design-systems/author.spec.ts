/**
 * D.6 — model-assisted "words → design system" authoring. The
 * `create-design-system` skill drives the model to write a candidate `:root`
 * block (canonical token names + OKLch core palette + font stacks) for a brand
 * the user described in words; `orion design author` binds it onto the canonical
 * contract, self-checks it, and STAGES it through the D.4 review seam with
 * `authored` provenance.
 *
 * These lock the deterministic composition `handleAuthor` runs (the CLI
 * flag/stdin wiring is the same path crystallize uses; the model-driven trigger
 * is manual). The load-bearing claim is "deterministic where it counts": the
 * model never freehands the live tokens — its candidate flows through
 * `bindTokens` (B.1 type-validated exact-name match), which neutralizes a
 * type-wrong value instead of binding it.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

import {
  extractSourceTokens,
  extractStyleBlocksFromHtml,
} from '../../../../src-tauri/sidecar/design-systems/extract-css.mjs';
import {
  stageDesignSystemPending,
  listPendingDesignSystems,
  acceptPendingDesignSystem,
} from '../../../../src-tauri/sidecar/design-systems/pending.mjs';
import { listDesignSystems } from '../../../../src-tauri/sidecar/design-systems/loader.mjs';
import { DEFAULT_TOKENS } from '../../../../src-tauri/sidecar/design-systems/token-contract.mjs';

// A realistic model-authored candidate: OKLch core palette + font stacks, the
// shape the create-design-system skill produces for "a calm, editorial brand".
const AUTHORED_ROOT = `:root{
  --bg: oklch(98% 0.004 95);
  --surface: oklch(100% 0.002 95);
  --fg: oklch(22% 0.018 70);
  --muted: oklch(48% 0.012 70);
  --border: oklch(90% 0.006 95);
  --accent: oklch(52% 0.10 28);
  --font-display: 'Iowan Old Style', Georgia, serif;
  --font-body: -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
}`;

/** The exact deterministic composition `handleAuthor` runs. */
function author(css: string, name: string, description: string | null, vault: string) {
  const cssText = extractStyleBlocksFromHtml(css) || css;
  const sourceTokens = extractSourceTokens(cssText, 'authored candidate');
  const staged = sourceTokens.length
    ? stageDesignSystemPending({
        name,
        sourceTokens,
        source: {
          type: 'authored',
          origin: description || `${name} (authored from a description)`,
        },
        vaultRoot: vault,
      })
    : null;
  return { sourceTokens, staged };
}

const bound = (staged: { bindings: Array<{ name: string; value: string; confidence: string }> }, name: string) =>
  staged.bindings.find((b) => b.name === name);

let vault: string;
beforeEach(() => {
  vault = mkdtempSync(join(tmpdir(), 'orion-test-author-'));
});
afterEach(() => {
  rmSync(vault, { recursive: true, force: true });
});

describe('author (D.6 — words → system)', () => {
  it('stages a model-authored candidate with authored provenance, hidden until accepted', () => {
    const brief = 'a calm, editorial design system for a sleep-science startup';
    const { sourceTokens, staged } = author(AUTHORED_ROOT, 'Lull', brief, vault);
    expect(sourceTokens.length).toBeGreaterThan(0);
    expect(staged?.slug).toBe('lull');

    // Hidden from the picker + prompt injection until accepted (D.4 seam).
    expect(
      listDesignSystems({ vaultRoot: vault }).map((s) => s.slug),
    ).not.toContain('lull');

    const pending = listPendingDesignSystems(vault);
    expect(pending).toHaveLength(1);
    expect(pending[0].source).toEqual({ type: 'authored', origin: brief });
    expect(pending[0].selfCheck?.ok).toBe(true);

    // The authored core palette binds from the candidate (exact-name → high).
    expect(bound(staged!, '--accent')?.value).toBe('oklch(52% 0.10 28)');
    expect(bound(staged!, '--accent')?.confidence).toBe('high');
    expect(bound(staged!, '--font-display')?.confidence).toBe('high');
  });

  it('accepting an authored candidate promotes it to a live system', () => {
    author(AUTHORED_ROOT, 'Lull', 'a calm editorial brand', vault);
    acceptPendingDesignSystem(vault, 'lull');
    expect(
      listDesignSystems({ vaultRoot: vault }).map((s) => s.slug),
    ).toContain('lull');
  });

  it('B.1 guard: a type-wrong authored token falls back instead of binding wrong', () => {
    // The model freehands `--accent: 0.5rem` (a length, not a colour). The
    // exact-name match is type-validated (B.1), so it must NOT bind — it falls
    // back to the neutral default, while the brand's valid colours still bind.
    const bad = `:root{
      --bg: oklch(20% 0.02 250);
      --fg: oklch(96% 0.01 250);
      --accent: 0.5rem;
    }`;
    const { staged } = author(bad, 'Typo Brand', 'a moody dark brand', vault);
    const accent = bound(staged!, '--accent');
    expect(accent?.value).not.toBe('0.5rem');
    expect(accent?.value).toBe(DEFAULT_TOKENS['--accent']);
    expect(accent?.confidence).toBe('low'); // core token fell back

    // The well-typed colours the model authored still bind from source.
    expect(bound(staged!, '--bg')?.confidence).toBe('high');
    expect(bound(staged!, '--fg')?.confidence).toBe('high');
  });

  it('an empty / token-less candidate yields nothing to stage (the empty guard)', () => {
    const { sourceTokens, staged } = author('body { color: red; }', 'Empty', null, vault);
    expect(sourceTokens).toHaveLength(0);
    expect(staged).toBeNull();
  });
});
