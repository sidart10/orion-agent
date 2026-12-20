import { describe, it, expect, vi, beforeAll } from 'vitest';
import os from 'os';
import path from 'path';

// Canonical Pi-runner triple-mock prelude — mirrors
// tests/unit/sidecar/engine/mcp-bridge-schema-snapshot.spec.ts. Importing
// pi-tools.mjs transitively (via buildPiCustomTools → createOrionTools, and
// also via tool-manifest.mjs which re-exports the same canonical sources)
// would otherwise pull in @earendil-works/pi-coding-agent. That package has
// TUI dependencies that fail to load in the jsdom environment used by the
// `unit` Vitest project, so we stub the three executor entrypoints below.
vi.mock('../../../src-tauri/sidecar/engine/pi-subagent-runner.mjs', () => ({
  runSubagent: vi.fn().mockResolvedValue({ text: '', error: false, exitCode: 0 }),
}));
vi.mock('../../../src-tauri/sidecar/engine/pi-chain-executor.mjs', () => ({
  executeChain: vi.fn().mockResolvedValue({ content: [{ type: 'text', text: '' }] }),
}));
vi.mock('../../../src-tauri/sidecar/engine/pi-parallel-executor.mjs', () => ({
  executeParallel: vi.fn().mockResolvedValue({ content: [{ type: 'text', text: '' }] }),
}));

// IMPL-001 caveat #7: importing tool-manifest.mjs triggers a benign
// [pi-session] ORION_APP_DATA_DIR warning via a transitive import. Setting
// this to a tmp dir before the module loads silences the warning so the
// test output stays clean.
beforeAll(() => {
  if (!process.env.ORION_APP_DATA_DIR) {
    process.env.ORION_APP_DATA_DIR = path.join(
      os.tmpdir(),
      'orion-tool-surface-snapshot-test',
    );
  }
});

import { buildToolManifest } from '../../../src-tauri/sidecar/engine/tool-manifest.mjs';

/**
 * Stable JSON stringification — sorts object keys recursively so that
 * regenerating the snapshot via `vitest -u` produces deterministic output.
 * Without this the JSON.stringify key order would mirror insertion order,
 * which can drift across Node versions or upstream-source refactors and
 * produce noisy diffs that aren't real surface changes.
 */
function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, val) => {
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      return Object.keys(val as Record<string, unknown>)
        .sort()
        .reduce<Record<string, unknown>>((acc, k) => {
          acc[k] = (val as Record<string, unknown>)[k];
          return acc;
        }, {});
    }
    return val;
  }, 2);
}

describe('tool-surface snapshot (dual-engine)', () => {
  it('Claude SDK surface matches snapshot', async () => {
    const manifest = await buildToolManifest();
    const claudeSurface = manifest.claude;

    // Sanity asserts on shape so a future refactor that drops a key
    // surface a clearer error than a snapshot diff alone.
    expect(claudeSurface).toBeDefined();
    expect(claudeSurface.mcp).toBeDefined();
    expect(claudeSurface.mcp.orion).toBeInstanceOf(Array);
    expect(claudeSurface.mcp.canvas).toBeInstanceOf(Array);
    expect(claudeSurface.mcp['orion-tools']).toBeInstanceOf(Array);
    expect(claudeSurface.builtin).toBeInstanceOf(Array);

    await expect(stableStringify(claudeSurface)).toMatchFileSnapshot(
      '../../snapshot/tool-surface/claude-surface.json',
    );
  });

  it('Pi surface matches snapshot', async () => {
    const manifest = await buildToolManifest();
    const piSurface = manifest.pi;

    expect(piSurface).toBeDefined();
    expect(piSurface.direct).toBeInstanceOf(Array);
    expect(piSurface.bridged_proxy_on).toBeInstanceOf(Array);
    expect(piSurface.bridged_proxy_off).toBeInstanceOf(Array);

    await expect(stableStringify(piSurface)).toMatchFileSnapshot(
      '../../snapshot/tool-surface/pi-surface.json',
    );
  });
});
