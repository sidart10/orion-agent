/**
 * IMPL-001 (WFS-remove-ambient-background-services-2026-05-27) — ABSENCE GUARDRAIL
 *
 * Asserts that `cron-service.mjs` does NOT import any ambient background-service
 * module. The ambient modules (heartbeat / dream-consolidator / consolidation-engine
 * / enrichment-pipeline / para-reconciler / para-weekly-review / memory-indexer /
 * graph-backfill / vault-observer) are deleted by IMPL-002 (cron-service wiring strip)
 * and IMPL-005 (module deletion).
 *
 * TDD RED PHASE: This spec FAILS at the IMPL-001 commit because the ambient imports
 * still exist (anchor map §B.1, lines 16-71). It goes GREEN after IMPL-002 strips the
 * import statements. Do NOT delete ambient code in IMPL-001.
 *
 * Anchor map: §B.1 (ambient imports to delete).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const CRON_SERVICE_PATH = resolve(
  __dirname,
  '../../../../src-tauri/sidecar/cron/cron-service.mjs',
);

// Ambient module basenames (without extension) that must NOT appear in any import.
const AMBIENT_MODULES = [
  'heartbeat',
  'dream-consolidator',
  'consolidation-engine',
  'enrichment-pipeline',
  'para-reconciler',
  'para-weekly-review',
  'memory-indexer',
  'graph-backfill',
  'vault-observer',
];

describe('cron-service.mjs — no ambient imports (IMPL-001 absence guardrail)', () => {
  const source = readFileSync(CRON_SERVICE_PATH, 'utf-8');

  // Collect every import statement (single- and multi-line). We normalize each
  // import block to a single line so the per-module regex can match the `from`
  // specifier regardless of how the import is formatted.
  const importBlocks: string[] = [];
  {
    const lines = source.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*import\b/.test(line)) {
        let block = line;
        // Accumulate until we hit the `from '...'` (or a bare side-effect import).
        let j = i;
        while (!/from\s+['"][^'"]+['"]\s*;?\s*$/.test(block) && !/^\s*import\s+['"][^'"]+['"]\s*;?\s*$/.test(block) && j < lines.length - 1) {
          j++;
          block += ' ' + lines[j].trim();
        }
        importBlocks.push(block);
        i = j;
      }
    }
  }

  for (const mod of AMBIENT_MODULES) {
    it(`does not import './${mod}.mjs'`, () => {
      const offending = importBlocks.filter((b) =>
        new RegExp(`from\\s+['"][^'"]*\\b${mod.replace(/[-/]/g, '[-/]')}\\.mjs['"]`).test(b),
      );
      expect(
        offending,
        `cron-service.mjs still imports ${mod}.mjs:\n${offending.join('\n')}`,
      ).toHaveLength(0);
    });
  }
});
