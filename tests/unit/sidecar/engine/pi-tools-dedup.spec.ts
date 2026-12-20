/**
 * REVIEW-architecture A4 mitigation — Pi dedup loop regression coverage
 * for `createOrionTools()` in `src-tauri/sidecar/engine/pi-tools.mjs`.
 *
 * Coverage gap targeted by this spec:
 *   - The `existingNames` loop in `pi-tools.mjs` implements the "bare-name
 *     beats bridged name" dedup. It's the live source of the SINGLE known runtime
 *     collision: `knowledge_search` (hardcoded direct Pi tool) silently
 *     drops the bridged `mcp__orion__knowledge_search` so the bare-name
 *     authoring rule in docs/architecture/skill-authoring.md actually resolves on Pi.
 *   - F-006 built the manifest + drift report + lint + R2 proxy-gate spec
 *     AROUND this asymmetry, but never tested the dedup itself. A future
 *     refactor of the loop (renaming `existingNames`, swapping `baseName`
 *     computation, reordering the push) would not be caught by any
 *     existing test — lint would still pass (authoring is bare), snapshot
 *     would still pass (manifest passively reflects whatever is registered),
 *     and the silent-drop invariant would break for any agent still
 *     hand-authoring prefixed forms (legacy + replay).
 *
 * What this spec locks in (4 fixtures):
 *   1. Live collision — knowledge_search (hardcoded) shadows
 *      mcp__orion__knowledge_search (bridged). Bare survives, prefixed
 *      is absent.
 *   2. Synthetic collision — TodoWrite (always-present hardcoded) shadows
 *      a synthetic `mcp__synthetic__TodoWrite`. Proves the dedup is
 *      name-driven, not knowledge_search-special.
 *   3. No-collision — bridged tool whose bare name is NOT in the hardcoded
 *      set passes through with its FULL `mcp__server__name` form.
 *   4. Cross-server bare-name collision is NOT deduped — `mcp__a__foo` and
 *      `mcp__b__foo` both survive with their FULL names. Locks the
 *      invariant that the dedup is hardcoded-vs-bridged ONLY (not
 *      cross-bridge), which preserves the genuine multi-server tool
 *      namespacing on Claude SDK.
 *
 * Mocking pattern: canonical Pi-runner triple-mock prelude (matches
 * pi-tools.spec.ts + mcp-proxy-gate.spec.ts + pi-proxy-internal.spec.ts)
 * so importing pi-tools.mjs does NOT pull `@earendil-works/pi-coding-agent`
 * TUI deps into the jsdom unit project.
 *
 * Related: scripts/lint-no-prefixed-orion-tools.mjs,
 *          docs/architecture/cron-engine-routing.md Known Constraints #2,
 *          docs/architecture/skill-authoring.md (the bare-tool-name rule).
 */
import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';

// Canonical Pi-runner triple-mock prelude (4-level relative path matches
// the rest of tests/unit/sidecar/engine/*.spec.ts).
vi.mock('../../../../src-tauri/sidecar/engine/pi-subagent-runner.mjs', () => ({
  runSubagent: vi.fn(),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-chain-executor.mjs', () => ({
  executeChain: vi.fn(),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-parallel-executor.mjs', () => ({
  executeParallel: vi.fn(),
}));

import { createOrionTools } from '../../../../src-tauri/sidecar/engine/pi-tools.mjs';

// Helper: minimal MCP tool def shape that bridgeMcpTools accepts.
function makeMcpDef(name: string) {
  return {
    name,
    description: `Synthetic test tool: ${name}`,
    schema: z.object({}),
    handler: async () => ({ content: [{ type: 'text', text: `${name} ok` }] }),
  };
}

// Helper: extract just the tool names from createOrionTools() output.
function names(tools: any[]): string[] {
  return tools.map((t) => String(t?.name ?? ''));
}

describe('createOrionTools dedup loop (pi-tools.mjs:149-157) — bare-name shadows bridged', () => {
  const log = vi.fn();
  const invoke = vi.fn(); // presence of invoke is what causes knowledge_search to register

  // ─── Fixture 1: Live collision (knowledge_search) ────────────────────────
  describe('Fixture 1: live collision — knowledge_search shadows mcp__orion__knowledge_search', () => {
    it('keeps bare `knowledge_search` and drops `mcp__orion__knowledge_search`', () => {
      const { tools } = createOrionTools({
        invoke,
        log,
        mcpToolDefs: [
          {
            serverName: 'orion',
            tools: [makeMcpDef('knowledge_search'), makeMcpDef('query_para')],
          },
        ],
      });
      const toolNames = names(tools);

      // Bare knowledge_search MUST be present (hardcoded direct Pi tool).
      expect(toolNames).toContain('knowledge_search');

      // Bridged mcp__orion__knowledge_search MUST be absent — this is the
      // silent-drop invariant that the "bare knowledge_search in agent
      // configs" rule (docs/architecture/skill-authoring.md) depends on.
      expect(toolNames).not.toContain('mcp__orion__knowledge_search');

      // Bridged mcp__orion__query_para SHOULD still be added (no collision
      // because no hardcoded direct tool named `query_para`).
      expect(toolNames).toContain('mcp__orion__query_para');
    });
  });

  // ─── Fixture 2: Synthetic collision (TodoWrite) ──────────────────────────
  describe('Fixture 2: synthetic collision — TodoWrite shadows mcp__synthetic__TodoWrite', () => {
    it('proves dedup is name-driven, not knowledge_search-special', () => {
      const { tools } = createOrionTools({
        invoke,
        log,
        mcpToolDefs: [
          {
            serverName: 'synthetic',
            tools: [makeMcpDef('TodoWrite')], // collides with hardcoded TodoWrite
          },
        ],
      });
      const toolNames = names(tools);

      // Bare TodoWrite is always added by createOrionTools (no conditional).
      // Count of TodoWrite occurrences must be exactly 1 — if dedup
      // breaks, the bridged variant would also appear as
      // `mcp__synthetic__TodoWrite` AND the count-of-bare-name would
      // remain 1 but the prefixed form would leak. Assert both.
      expect(toolNames.filter((n) => n === 'TodoWrite')).toHaveLength(1);
      expect(toolNames).not.toContain('mcp__synthetic__TodoWrite');
    });
  });

  // ─── Fixture 3: No-collision case ────────────────────────────────────────
  describe('Fixture 3: no-collision — bridged tool with unique base name keeps full prefixed form', () => {
    it('preserves `mcp__server__unique_name` when no hardcoded tool shadows it', () => {
      const { tools } = createOrionTools({
        invoke,
        log,
        mcpToolDefs: [
          {
            serverName: 'orion-tools',
            tools: [
              makeMcpDef('team_msg'),
              makeMcpDef('schedule_probe'),
              makeMcpDef('context_cache'),
            ],
          },
        ],
      });
      const toolNames = names(tools);

      // All three bridged tools must survive WITH their full prefixed
      // names — Claude SDK addresses them this way, and Pi (without the
      // proxy) does too once they pass the dedup gate.
      expect(toolNames).toContain('mcp__orion-tools__team_msg');
      expect(toolNames).toContain('mcp__orion-tools__schedule_probe');
      expect(toolNames).toContain('mcp__orion-tools__context_cache');

      // And the BARE forms must NOT be added — `team_msg` is not a
      // hardcoded direct Pi tool; only the bridged form should resolve.
      // (If a future refactor accidentally adds bare-form aliases for
      // bridged tools, this assertion catches the drift.)
      expect(toolNames).not.toContain('team_msg');
      expect(toolNames).not.toContain('schedule_probe');
      expect(toolNames).not.toContain('context_cache');
    });
  });

  // ─── Fixture 4: Cross-server bare-name collision is NOT deduped ──────────
  describe('Fixture 4: cross-server bare-name collision is NOT deduped (multi-server namespacing preserved)', () => {
    it('keeps both `mcp__a__foo` and `mcp__b__foo` when no hardcoded `foo` exists', () => {
      const { tools } = createOrionTools({
        invoke,
        log,
        mcpToolDefs: [
          { serverName: 'a', tools: [makeMcpDef('foo')] },
          { serverName: 'b', tools: [makeMcpDef('foo')] },
        ],
      });
      const toolNames = names(tools);

      // Both bridged forms must coexist — this is the inverse invariant:
      // the dedup loop is HARDCODED-vs-BRIDGED only. If a future change
      // accidentally promotes the loop to cross-bridge collision
      // dedup, multi-server tool namespacing would break (a single
      // tool name shared across servers like canvas's `canvas` action
      // and orion's hypothetical `canvas` lookup would lose one).
      expect(toolNames).toContain('mcp__a__foo');
      expect(toolNames).toContain('mcp__b__foo');

      // Bare `foo` MUST NOT appear — no hardcoded direct tool named `foo`
      // exists; only the bridged forms should resolve.
      expect(toolNames).not.toContain('foo');
    });

    it('shadow case: hardcoded `knowledge_search` shadows BOTH cross-server bridged variants', () => {
      // Edge case: if TWO bridged tools both have base name `knowledge_search`
      // (one from `orion`, one from a hypothetical second server), BOTH
      // are dropped because the hardcoded direct tool shadows ANY bridged
      // variant with the same base name.
      const { tools } = createOrionTools({
        invoke,
        log,
        mcpToolDefs: [
          { serverName: 'orion', tools: [makeMcpDef('knowledge_search')] },
          { serverName: 'second', tools: [makeMcpDef('knowledge_search')] },
        ],
      });
      const toolNames = names(tools);

      expect(toolNames).toContain('knowledge_search'); // hardcoded survives
      expect(toolNames).not.toContain('mcp__orion__knowledge_search');
      expect(toolNames).not.toContain('mcp__second__knowledge_search');
    });
  });
});
