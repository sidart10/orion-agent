/**
 * D.5 — crystallize. "Save how this generated artifact turned out as a brand":
 * pull the artifact's :root tokens, bind them, and STAGE the candidate through
 * the D.4 review seam with `crystallized` provenance. These lock the
 * deterministic composition `orion design crystallize` runs (the CLI flag/stdin
 * wiring is covered by the real-CLI smoke run); the model-driven trigger is
 * manual.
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

const ARTIFACT = `<!DOCTYPE html><html><head><style>
:root{
  --bg:#0b0d12; --surface:#14171f; --fg:#e8ecf4; --muted:#9aa3b2;
  --border:#2a2f3a; --accent:#ff5c8a; --font-display:"Space Grotesk", sans-serif;
}
body{background:var(--bg)} h1{font-family:var(--font-display)}
</style></head><body><h1>Quarterly deck</h1></body></html>`;

/** The exact deterministic composition `handleCrystallize` runs. */
function crystallize(html: string, name: string, vault: string) {
  const css = extractStyleBlocksFromHtml(html) || html;
  const sourceTokens = extractSourceTokens(css, 'crystallized artifact');
  const staged = sourceTokens.length
    ? stageDesignSystemPending({
        name,
        sourceTokens,
        source: { type: 'crystallized', origin: `${name} (generated artifact)` },
        vaultRoot: vault,
      })
    : null;
  return { sourceTokens, staged };
}

let vault: string;
beforeEach(() => {
  vault = mkdtempSync(join(tmpdir(), 'orion-test-crystallize-'));
});
afterEach(() => {
  rmSync(vault, { recursive: true, force: true });
});

describe('crystallize (D.5)', () => {
  it('extracts a generated artifact :root and stages it (crystallized provenance, hidden)', () => {
    const { sourceTokens, staged } = crystallize(ARTIFACT, 'Deck Style', vault);
    expect(sourceTokens.length).toBeGreaterThan(0);
    expect(staged?.slug).toBe('deck-style');

    // Hidden from the picker + prompt injection until accepted.
    expect(
      listDesignSystems({ vaultRoot: vault }).map((s) => s.slug),
    ).not.toContain('deck-style');

    const pending = listPendingDesignSystems(vault);
    expect(pending).toHaveLength(1);
    expect(pending[0].source).toEqual({
      type: 'crystallized',
      origin: 'Deck Style (generated artifact)',
    });
    expect(pending[0].selfCheck?.ok).toBe(true);
  });

  it('accepting a crystallized candidate promotes it to a live system', () => {
    crystallize(ARTIFACT, 'Deck Style', vault);
    acceptPendingDesignSystem(vault, 'deck-style');
    expect(
      listDesignSystems({ vaultRoot: vault }).map((s) => s.slug),
    ).toContain('deck-style');
  });

  it('an artifact with no :root tokens yields nothing to stage (the empty guard)', () => {
    const { sourceTokens, staged } = crystallize(
      '<html><body><p>no design tokens here</p></body></html>',
      'Empty',
      vault,
    );
    expect(sourceTokens).toHaveLength(0);
    expect(staged).toBeNull();
  });
});
