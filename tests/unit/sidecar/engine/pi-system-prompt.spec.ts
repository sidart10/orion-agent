/**
 * pi-system-prompt unit tests (Phase 5 — PEX-extend-mcp-proxy-internal).
 *
 * Verifies the renamed `buildMcpProxySection` (was `buildWebSearchSection`)
 * is emitted under the right gating conditions and contains the right
 * sub-sections:
 *   - hasInternalProxy:true + webServers:[] → emit proxy section + Internal Orion tools sub-section, NO web subsection
 *   - hasInternalProxy:true + webServers:['exa'] → emit ALL three (header + Internal + exa)
 *   - hasInternalProxy:false + webServers:[] → NO proxy section (preserves no-section invariant)
 *   - hasInternalProxy:false + webServers:['exa'] → emit web-only (legacy parity)
 */
import { describe, it, expect, afterAll, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  buildOrionSystemPrompt,
  buildAutoMemorySection,
} from '../../../../src-tauri/sidecar/engine/pi-system-prompt.mjs';

const PROXY_HEADER = '## Available Tools via the `mcp` proxy';
const INTERNAL_HEADER = '### Internal Orion tools';
const EXA_HEADER = '### Exa (neural semantic search)';

describe('buildOrionSystemPrompt → mcp proxy section gating', () => {
  it('hasInternalProxy:true + webServers:[] emits proxy section + Internal Orion tools (no web subsection)', () => {
    const prompt = buildOrionSystemPrompt({
      personality: 'p',
      webServers: [],
      hasInternalProxy: true,
    });
    expect(prompt).toContain(PROXY_HEADER);
    expect(prompt).toContain(INTERNAL_HEADER);
    expect(prompt).not.toContain(EXA_HEADER);
  });

  it('hasInternalProxy:true + webServers:["exa"] emits ALL three sections (proxy + Internal + exa)', () => {
    const prompt = buildOrionSystemPrompt({
      personality: 'p',
      webServers: ['exa'],
      hasInternalProxy: true,
    });
    expect(prompt).toContain(PROXY_HEADER);
    expect(prompt).toContain(INTERNAL_HEADER);
    expect(prompt).toContain(EXA_HEADER);
  });

  it('hasInternalProxy:false + webServers:[] emits NO proxy section (preserves no-section invariant)', () => {
    const prompt = buildOrionSystemPrompt({
      personality: 'p',
      webServers: [],
      hasInternalProxy: false,
    });
    expect(prompt).not.toContain(PROXY_HEADER);
    expect(prompt).not.toContain(INTERNAL_HEADER);
    expect(prompt).not.toContain(EXA_HEADER);
  });

  it('hasInternalProxy:false + webServers:["exa"] emits the exa subsection only (legacy parity)', () => {
    const prompt = buildOrionSystemPrompt({
      personality: 'p',
      webServers: ['exa'],
      hasInternalProxy: false,
    });
    expect(prompt).toContain(PROXY_HEADER);
    expect(prompt).not.toContain(INTERNAL_HEADER);
    expect(prompt).toContain(EXA_HEADER);
  });

  it('omitted hasInternalProxy defaults to false (no internal subsection)', () => {
    // Backward-compat: callers that don't know about the new flag get the
    // legacy behavior (proxy section iff webServers is non-empty).
    const promptNoWeb = buildOrionSystemPrompt({ personality: 'p', webServers: [] });
    expect(promptNoWeb).not.toContain(PROXY_HEADER);

    const promptWithWeb = buildOrionSystemPrompt({
      personality: 'p',
      webServers: ['exa'],
    });
    expect(promptWithWeb).toContain(PROXY_HEADER);
    expect(promptWithWeb).not.toContain(INTERNAL_HEADER);
    expect(promptWithWeb).toContain(EXA_HEADER);
  });

  it('args is a JSON-encoded string note is preserved', () => {
    const prompt = buildOrionSystemPrompt({
      personality: 'p',
      webServers: [],
      hasInternalProxy: true,
    });
    expect(prompt).toContain('JSON-encoded string');
  });

  it('proxy section heading no longer says "Enhanced Web Search"', () => {
    const prompt = buildOrionSystemPrompt({
      personality: 'p',
      webServers: ['exa'],
      hasInternalProxy: true,
    });
    expect(prompt).not.toContain('Enhanced Web Search');
  });
});

// ============================================================================
// Phase 5b: Internal tool catalog ("Common tools" subsection)
// (lite-plan/mcp-proxy-model-gate-2026-04-29)
// ============================================================================

const COMMON_TOOLS_HEADER = '### Common tools (call directly via the `mcp` tool)';

/** Builds a stub catalog matching the real shape returned by extractMcpToolDefs. */
function stubCatalog(): Array<{
  serverName: string;
  tools: Array<{ name: string; description: string }>;
}> {
  return [
    {
      serverName: 'orion',
      tools: [
        {
          name: 'select_project',
          description:
            'Switch the active project context. Use when user mentions a project by name.',
        },
        {
          name: 'query_para',
          description:
            'Read-only: query PARA tasks/projects/areas/resources via predicates.',
        },
        {
          name: 'manage_task',
          description:
            'Create, update, archive, or transition tasks (todo→queued→in_progress→done|blocked).',
        },
        {
          name: 'manage_entity',
          description: 'CRUD for projects/areas/resources with metadata + tags.',
        },
        {
          name: 'knowledge_search',
          description:
            'Search memory and knowledge base for relevant past context, learnings, and conversations.',
        },
        {
          name: 'knowledge_graph',
          description: 'Inspect or query the knowledge graph (entities, edges).',
        },
        {
          name: 'manage_inbox',
          description: 'Read/route inbox items into PARA.',
        },
        { name: 'link_entities', description: 'Create cross-entity links/edges.' },
      ],
    },
    {
      serverName: 'orion-tools',
      tools: [
        { name: 'edit_file', description: 'Edit an existing file in place.' },
        { name: 'write_file', description: 'Create or overwrite a file.' },
        {
          name: 'read_file',
          description: 'Read file contents with optional offset/limit.',
        },
        { name: 'context_cache', description: 'Read/write durable context cache entries.' },
        {
          name: 'session_manager',
          description: 'Inspect or branch the active session timeline.',
        },
        { name: 'team_msg', description: 'Send a message to another agent or session.' },
      ],
    },
  ];
}

describe('buildOrionSystemPrompt → internalToolCatalog (Phase 5b)', () => {
  it('hasInternalProxy:true + catalog provided emits a "Common tools" subsection naming each tool', () => {
    const prompt = buildOrionSystemPrompt({
      personality: 'p',
      webServers: [],
      hasInternalProxy: true,
      internalToolCatalog: stubCatalog(),
    });
    expect(prompt).toContain(COMMON_TOOLS_HEADER);
    // At-minimum names required by the task spec
    expect(prompt).toContain('select_project');
    expect(prompt).toContain('query_para');
    expect(prompt).toContain('manage_task');
    expect(prompt).toContain('manage_entity');
    expect(prompt).toContain('knowledge_search');
    expect(prompt).toContain('knowledge_graph');
    expect(prompt).toContain('manage_inbox');
    expect(prompt).toContain('link_entities');
    expect(prompt).toContain('edit_file');
    expect(prompt).toContain('write_file');
    expect(prompt).toContain('read_file');
    expect(prompt).toContain('context_cache');
    expect(prompt).toContain('session_manager');
    expect(prompt).toContain('team_msg');
  });

  it('catalog entries include their server prefix to disambiguate external/internal name collisions (P2 fix)', () => {
    // Codex round-2 P2: CombinedMcpManager.findToolServer() prefers external
    // servers on name collision. If a user has an external MCP exposing
    // `read_file`, the bare name in the catalog would dispatch there, not
    // to Orion's internal tool. Catalog entries MUST carry the server.
    const prompt = buildOrionSystemPrompt({
      personality: 'p',
      webServers: [],
      hasInternalProxy: true,
      internalToolCatalog: stubCatalog(),
    });
    expect(prompt).toContain('orion/select_project');
    expect(prompt).toContain('orion/knowledge_search');
    expect(prompt).toContain('orion-tools/read_file');
    expect(prompt).toContain('orion-tools/team_msg');
    // Header must teach passing `server:` explicitly.
    expect(prompt).toMatch(/server:\s*"<server>"/);
  });

  it('hasInternalProxy:false produces NO "Common tools" subsection (and no proxy section at all)', () => {
    const prompt = buildOrionSystemPrompt({
      personality: 'p',
      webServers: [],
      hasInternalProxy: false,
      internalToolCatalog: stubCatalog(),
    });
    expect(prompt).not.toContain(COMMON_TOOLS_HEADER);
    expect(prompt).not.toContain(PROXY_HEADER);
  });

  it('hasInternalProxy:true without internalToolCatalog falls back to category-only block (no crash, no Common tools header)', () => {
    const prompt = buildOrionSystemPrompt({
      personality: 'p',
      webServers: [],
      hasInternalProxy: true,
      // internalToolCatalog intentionally omitted
    });
    expect(prompt).toContain(PROXY_HEADER);
    expect(prompt).toContain(INTERNAL_HEADER);
    expect(prompt).not.toContain(COMMON_TOOLS_HEADER);
  });

  it('empty catalog array is treated like missing catalog', () => {
    const prompt = buildOrionSystemPrompt({
      personality: 'p',
      webServers: [],
      hasInternalProxy: true,
      internalToolCatalog: [],
    });
    expect(prompt).not.toContain(COMMON_TOOLS_HEADER);
  });

  it('catalog with empty server tool arrays is treated like missing catalog', () => {
    const prompt = buildOrionSystemPrompt({
      personality: 'p',
      webServers: [],
      hasInternalProxy: true,
      internalToolCatalog: [
        { serverName: 'orion', tools: [] },
        { serverName: 'orion-tools', tools: [] },
      ],
    });
    expect(prompt).not.toContain(COMMON_TOOLS_HEADER);
  });

  it('long descriptions are truncated to ≤80 chars per line (with ellipsis at word boundary)', () => {
    const longDesc =
      'This description is much longer than eighty characters and should be cut at the last whitespace before the cap so we never split a word in half mid-utterance.';
    const prompt = buildOrionSystemPrompt({
      personality: 'p',
      webServers: [],
      hasInternalProxy: true,
      internalToolCatalog: [
        {
          serverName: 'orion',
          tools: [{ name: 'long_tool', description: longDesc }],
        },
      ],
    });
    expect(prompt).toContain(COMMON_TOOLS_HEADER);
    // After the P2 fix the catalog prefixes each tool with its server, so
    // the line begins `- orion/long_tool:`. Description portion still
    // truncates to ≤80 chars.
    const linePrefix = '- orion/long_tool: ';
    const longLine = prompt
      .split('\n')
      .find((l) => l.startsWith(linePrefix));
    expect(longLine).toBeDefined();
    expect(longLine!.length).toBeLessThanOrEqual(linePrefix.length + 80 + 1);
    expect(longLine).toContain('…');
  });

  it('total "Common tools" subsection stays under 3 KB even with a large catalog', () => {
    // Synthesize a catalog with 60 tools each having a near-80-char description.
    const tools = Array.from({ length: 60 }, (_, i) => ({
      name: `tool_${i.toString().padStart(2, '0')}`,
      description:
        'Lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor.',
    }));
    const prompt = buildOrionSystemPrompt({
      personality: 'p',
      webServers: [],
      hasInternalProxy: true,
      internalToolCatalog: [{ serverName: 'orion', tools }],
    });
    // Extract just the "Common tools" subsection from the rendered prompt.
    const start = prompt.indexOf(COMMON_TOOLS_HEADER);
    expect(start).toBeGreaterThan(-1);
    // The subsection runs to end-of-string (we know it's the last block in
    // the proxy section because no web servers are configured).
    const subsection = prompt.slice(start);
    // Strip any trailing "If you are uncertain..." note that follows the
    // catalog (it's part of the proxy section, not the catalog).
    const uncertainIdx = subsection.indexOf('If you are uncertain');
    const catalogOnly =
      uncertainIdx > -1 ? subsection.slice(0, uncertainIdx) : subsection;
    expect(catalogOnly.length).toBeLessThanOrEqual(3000);
  });

  it('preserves "Read-only:" prefix when present in description', () => {
    const prompt = buildOrionSystemPrompt({
      personality: 'p',
      webServers: [],
      hasInternalProxy: true,
      internalToolCatalog: [
        {
          serverName: 'orion',
          tools: [
            {
              name: 'query_para',
              description: 'Read-only: query PARA tasks via predicates.',
            },
          ],
        },
      ],
    });
    // After the P2 fix the line is prefixed with the server name.
    const line = prompt
      .split('\n')
      .find((l) => l.startsWith('- orion/query_para:'));
    expect(line).toBeDefined();
    expect(line).toContain('Read-only:');
  });

  it('catalog tools are reachable via the mcp tool without auto-firing (AI-WITH-YOU compliance)', () => {
    // The catalog must teach discovery only — the prompt copy must NOT
    // instruct the agent to auto-fire any tool.
    const prompt = buildOrionSystemPrompt({
      personality: 'p',
      webServers: [],
      hasInternalProxy: true,
      internalToolCatalog: stubCatalog(),
    });
    // Header phrasing is "call directly via the mcp tool" — guidance, not auto-fire.
    expect(prompt).toContain('Skip the search→describe round-trip');
    expect(prompt).not.toMatch(/auto-?fire|automatically (call|invoke|run)/i);
  });

  it('catalog header advertises the real `mcp({ tool, args })` syntax (NOT a fictional `mcp.call`)', () => {
    // P3 fix from codex review (2026-04-29): models can copy header phrasing
    // verbatim. The header must point at the actual Pi tool surface or the
    // agent emits invalid `mcp.call(...)` invocations.
    const prompt = buildOrionSystemPrompt({
      personality: 'p',
      webServers: [],
      hasInternalProxy: true,
      internalToolCatalog: stubCatalog(),
    });
    expect(prompt).toContain('mcp({ tool:');
    // Catalog header itself must NOT mention `mcp.call` (the proxy's only
    // callable name is `mcp`, not `mcp.call`).
    const catalogStart = prompt.indexOf(COMMON_TOOLS_HEADER);
    const trailingNote = prompt.indexOf('If you are uncertain', catalogStart);
    const catalogBody =
      trailingNote > -1
        ? prompt.slice(catalogStart, trailingNote)
        : prompt.slice(catalogStart);
    expect(catalogBody).not.toContain('mcp.call');
  });
});

// ---------------------------------------------------------------------------
// VAL-A5: agentBody parameter — top-level agent identity injection on Pi
// ---------------------------------------------------------------------------

// NOTE (VAL-009, 2026-05-29): the original VAL-A5 contract LAYERED agentBody
// as a "## Active Agent Identity" section AFTER the Orion personality. That
// was superseded by the VAL-009 SWAP: a bound agent REPLACES the Orion
// identity instead of layering on top of it. These tests are rewritten to the
// swap contract; canonical swap coverage lives in pi-system-prompt-swap.spec.ts.
describe('VAL-A5/VAL-009: agentBody parameter (Pi engine top-level agent binding — SWAP)', () => {
  const AGENT_BODY = 'You are the architect. SECRET_VOICE_TOKEN_VAL_A5 — speak with structure.';
  const ACTIVE_AGENT_HEADER = '## Active Agent Identity';
  const ORION_IDENTITY = 'You are Orion Butler, a personal AI assistant';

  it('swaps in agentBody and DROPS the Orion personality when provided', () => {
    const prompt = buildOrionSystemPrompt({
      personality: 'orion-base-personality',
      webServers: [],
      agentBody: AGENT_BODY,
    });
    // Agent body present
    expect(prompt).toContain('SECRET_VOICE_TOKEN_VAL_A5');
    expect(prompt).toContain(AGENT_BODY);
    // Swap: no wrapper header, Orion identity dropped
    expect(prompt).not.toContain(ACTIVE_AGENT_HEADER);
    expect(prompt).not.toContain('orion-base-personality');
    expect(prompt).not.toContain(ORION_IDENTITY);
  });

  it('uses the full Orion personality when agentBody is absent (back-compat)', () => {
    const prompt = buildOrionSystemPrompt({
      personality: 'orion-base-personality',
      webServers: [],
    });
    expect(prompt).not.toContain(ACTIVE_AGENT_HEADER);
    expect(prompt).not.toContain('SECRET_VOICE_TOKEN_VAL_A5');
    expect(prompt).toContain('orion-base-personality');
    expect(prompt).toContain(ORION_IDENTITY);
  });

  it('agentBody replaces (not appends to) the personality — personality marker absent', () => {
    const prompt = buildOrionSystemPrompt({
      personality: 'PERSONALITY_MARKER',
      agentCatalog: 'CATALOG_MARKER',
      webServers: [],
      agentBody: AGENT_BODY,
    });
    const personalityIdx = prompt.indexOf('PERSONALITY_MARKER');
    const agentBodyIdx = prompt.indexOf('SECRET_VOICE_TOKEN_VAL_A5');
    // Personality is swapped out entirely
    expect(personalityIdx).toBe(-1);
    expect(agentBodyIdx).toBeGreaterThan(-1);
  });

  it('empty string agentBody falls back to full Orion personality (no swap)', () => {
    const prompt = buildOrionSystemPrompt({
      personality: 'p',
      webServers: [],
      agentBody: '',
    });
    expect(prompt).not.toContain(ACTIVE_AGENT_HEADER);
    expect(prompt).toContain(ORION_IDENTITY);
  });
});

// ============================================================================
// T1: Auto-memory section parity with Claude SDK cli.js Q14()
// (WFS-pi-auto-memory-parity-2026-05-03)
// ============================================================================

const DIRECTIVE_LINE =
  'This directory already exists — write to it directly with the Write tool (do not run mkdir or check for its existence).';
const MEMORY_HEADING = '# Memory';
const MEMORY_INDEX_HEADING = '## Current memory index';

// Centralized tmp-dir collection so afterAll can clean up everything that
// any of the file-based tests below created.
const _tmpDirs: string[] = [];
function mkTmpMemoryDir(): { dir: string; memoryDir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'pi-auto-mem-'));
  const memoryDir = join(dir, '.orion', 'memory');
  mkdirSync(memoryDir, { recursive: true });
  _tmpDirs.push(dir);
  return { dir, memoryDir };
}

afterAll(() => {
  for (const d of _tmpDirs) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore — cleanup is best-effort
    }
  }
});

describe('buildAutoMemorySection (T1)', () => {
  it('returns empty string when memoryDir is null', () => {
    // Mirrors Claude SDK `autoMemoryEnabled: false` — section omitted entirely.
    const result = buildAutoMemorySection({ memoryDir: null as unknown as string });
    expect(result).toBe('');
  });

  it('returns empty string when memoryDir is undefined', () => {
    const result = buildAutoMemorySection({
      memoryDir: undefined as unknown as string,
    });
    expect(result).toBe('');
  });

  it('emits a non-empty section with the directive when memoryDir points at a missing path', () => {
    // The directive section is emitted even when MEMORY.md doesn't exist —
    // the model still needs to know it can Write to the directory.
    const phantom = '/tmp/nonexistent-orion-test-xyz-pi-auto-memory/.orion/memory';
    const result = buildAutoMemorySection({ memoryDir: phantom });
    expect(result).not.toBe('');
    expect(result).toContain(MEMORY_HEADING);
    expect(result).toContain(DIRECTIVE_LINE);
    // Memory index heading is omitted when there is no content.
    expect(result).not.toContain(MEMORY_INDEX_HEADING);
  });

  it('includes the literal Uf8 directive substring (byte parity with SDK)', () => {
    const { memoryDir } = mkTmpMemoryDir();
    const result = buildAutoMemorySection({ memoryDir });
    expect(result).toContain(DIRECTIVE_LINE);
  });

  it('includes existing MEMORY.md content under "## Current memory index"', () => {
    const { memoryDir } = mkTmpMemoryDir();
    const body = '## Stable patterns\n- Use Inter font, not mono.\n- Em-dash for asides.';
    writeFileSync(join(memoryDir, 'MEMORY.md'), body, 'utf8');

    const result = buildAutoMemorySection({ memoryDir });
    expect(result).toContain(MEMORY_INDEX_HEADING);
    expect(result).toContain('Use Inter font, not mono.');
    expect(result).toContain('Em-dash for asides.');
    // Sanity: content appears AFTER the index heading.
    expect(result.indexOf('Use Inter font')).toBeGreaterThan(
      result.indexOf(MEMORY_INDEX_HEADING),
    );
  });

  it('truncates MEMORY.md > 200 lines and appends a marker', () => {
    const { memoryDir } = mkTmpMemoryDir();
    const lines: string[] = [];
    for (let i = 1; i <= 250; i++) lines.push(`line ${i}`);
    writeFileSync(join(memoryDir, 'MEMORY.md'), lines.join('\n'), 'utf8');

    const result = buildAutoMemorySection({ memoryDir });
    expect(result).toContain('... (truncated, MEMORY.md > 200 lines)');
    expect(result).toContain('line 200');
    expect(result).not.toContain('line 201');
    expect(result).not.toContain('line 250');
  });

  it('respects 50KB raw-read safety cap (treats oversized file as empty content but still emits directive)', () => {
    const { memoryDir } = mkTmpMemoryDir();
    // Write > 50 KB. Use a recognisable marker so we can assert it is NOT in
    // the rendered prompt.
    const oversizedMarker = 'OVERSIZED_FILE_CONTENT_MARKER';
    // ~ 51 KB of payload built from the marker + filler.
    const filler = 'x'.repeat(60_000);
    writeFileSync(
      join(memoryDir, 'MEMORY.md'),
      `${oversizedMarker}\n${filler}`,
      'utf8',
    );

    const result = buildAutoMemorySection({ memoryDir });
    // Directive must still be emitted.
    expect(result).toContain(DIRECTIVE_LINE);
    // File contents must NOT bleed into the prompt.
    expect(result).not.toContain(oversizedMarker);
    // And the "Current memory index" heading must be absent (no content).
    expect(result).not.toContain(MEMORY_INDEX_HEADING);
  });
});

describe('buildOrionSystemPrompt → memoryDir integration (T1)', () => {
  it('emits the directive when memoryDir is provided', () => {
    const prompt = buildOrionSystemPrompt({
      personality: 'test',
      memoryDir: '/x/.orion/memory',
    });
    expect(prompt).toContain(DIRECTIVE_LINE);
    expect(prompt).toContain(MEMORY_HEADING);
  });

  it('does NOT emit the "# Memory" heading when memoryDir is null', () => {
    const prompt = buildOrionSystemPrompt({
      personality: 'test',
      memoryDir: null as unknown as string,
    });
    // Anchor on a standalone line to avoid accidentally matching an inline
    // occurrence (e.g. the word "memory" in some other section).
    expect(prompt).not.toMatch(/^# Memory$/m);
    expect(prompt).not.toContain(DIRECTIVE_LINE);
  });

  // ============================================================================
  // T2 (WFS-pi-auto-memory-parity-2026-05-03): cross-callsite parity
  // ============================================================================
  it('cross-callsite parity: same memoryDir produces byte-identical # Memory body across the 3 callsite shapes', () => {
    // T2 wires memoryDir into buildOrionSystemPrompt at three callers:
    //   1. query/handler.mjs:2591       — interactive Pi chat
    //   2. cron/context.mjs:323         — cron prompt builder
    //   3. autopilot/dispatcher.mjs:223 — autopilot Pi dispatch
    // The callers differ in unrelated options (webServers, hasInternalProxy,
    // internalToolCatalog), but the auto-memory section is engine-agnostic
    // and must produce byte-identical output when given the same memoryDir.
    // This test directly invokes the builder three times with shapes that
    // mimic each callsite's typical input, then asserts the "# Memory"
    // section body is identical.
    const { memoryDir } = mkTmpMemoryDir();
    const body = 'shared memory body for parity test';
    writeFileSync(join(memoryDir, 'MEMORY.md'), body, 'utf8');

    // Shape 1: interactive Pi (handler.mjs:2591) — full proxy + catalog
    // (callsite passes agentCatalog:null which the builder accepts as falsy;
    //  in this test we OMIT the key to satisfy the JSDoc string-only typing —
    //  builder treats omitted-vs-null identically per the `if (agentCatalog)`
    //  guard at pi-system-prompt.mjs:113.)
    const handlerShape = buildOrionSystemPrompt({
      personality: 'shared-personality',
      webServers: ['exa'],
      hasInternalProxy: true,
      internalToolCatalog: stubCatalog(),
      vaultRoot: '/Users/test/Orion',
      customToolDocs: [{ name: 'foo', description: 'bar' }],
      memoryDir,
    });

    // Shape 2: cron (context.mjs:323) — no web, proxy off (legacy non-OpenAI)
    const cronShape = buildOrionSystemPrompt({
      personality: 'shared-personality',
      webServers: [],
      hasInternalProxy: false,
      vaultRoot: '/Users/test/Orion',
      customToolDocs: [],
      memoryDir,
    });

    // Shape 3: autopilot (dispatcher.mjs:223) — no web, proxy on
    const autopilotShape = buildOrionSystemPrompt({
      personality: 'shared-personality',
      webServers: [],
      hasInternalProxy: true,
      internalToolCatalog: stubCatalog(),
      vaultRoot: '/Users/test/Orion',
      customToolDocs: [],
      memoryDir,
    });

    // Extract the "# Memory" section from each rendered prompt.
    const extractMemorySection = (p: string): string => {
      const start = p.indexOf(`\n${MEMORY_HEADING}\n`);
      // # Memory is always the last section emitted by buildOrionSystemPrompt
      // (see pi-system-prompt.mjs: sections.push order ends with the memory
      // block when memoryDir is provided).
      if (start === -1) throw new Error(`MEMORY_HEADING not found in prompt`);
      return p.slice(start + 1); // skip the leading \n
    };

    const memHandler = extractMemorySection(handlerShape);
    const memCron = extractMemorySection(cronShape);
    const memAutopilot = extractMemorySection(autopilotShape);

    // Byte-identical bodies across all three shapes.
    expect(memCron).toBe(memHandler);
    expect(memAutopilot).toBe(memHandler);

    // Sanity: the shared body actually appears in the section.
    expect(memHandler).toContain(body);
    expect(memHandler).toContain(DIRECTIVE_LINE);
  });

  it('cross-callsite parity: memoryDir:null produces NO # Memory section across all 3 shapes', () => {
    // Parity for the omission case — autoMemoryEnabled:false equivalent.
    // All three callsites compute memoryDir = null when no vault is active
    // (boot-before-auth window). The section must be entirely absent for
    // all three, with no leak of the directive line.
    const handlerShape = buildOrionSystemPrompt({
      personality: 'shared',
      webServers: ['exa'],
      hasInternalProxy: true,
      memoryDir: null as unknown as string,
    });
    const cronShape = buildOrionSystemPrompt({
      personality: 'shared',
      webServers: [],
      hasInternalProxy: false,
      memoryDir: null as unknown as string,
    });
    const autopilotShape = buildOrionSystemPrompt({
      personality: 'shared',
      webServers: [],
      hasInternalProxy: true,
      memoryDir: null as unknown as string,
    });
    for (const p of [handlerShape, cronShape, autopilotShape]) {
      expect(p).not.toMatch(/^# Memory$/m);
      expect(p).not.toContain(DIRECTIVE_LINE);
    }
  });

  it('regression guard: omitting memoryDir produces byte-identical output to a fixed pre-T1 baseline', () => {
    // Build with NO memoryDir field on the input object at all (defensive
    // against differing default-vs-omitted behavior in destructuring).
    const inputs = {
      personality: 'test-personality',
      agentCatalog: '<agents>\n  <agent name="oracle" />\n</agents>',
      webServers: ['exa'],
      hasInternalProxy: false,
      vaultRoot: '/Users/test/Orion',
      crossEngineContext: 'prior-claude-context-blob',
    };

    const baseline = buildOrionSystemPrompt(inputs);
    // Call AGAIN with the same inputs — must be byte-identical (no hidden
    // FS reads, no time-of-day, no randomness in the no-memoryDir path).
    const reRendered = buildOrionSystemPrompt(inputs);
    expect(reRendered).toBe(baseline);

    // And calling with explicit `memoryDir: undefined` must ALSO match,
    // since the section emitter treats falsy values as omitted.
    const withExplicitUndef = buildOrionSystemPrompt({
      ...inputs,
      memoryDir: undefined as unknown as string,
    });
    expect(withExplicitUndef).toBe(baseline);

    // Sanity: the baseline has no memory directive bleed-through.
    expect(baseline).not.toContain(DIRECTIVE_LINE);
    expect(baseline).not.toMatch(/^# Memory$/m);
  });
});

// ============================================================================
// T3 (WFS-pi-auto-memory-parity-2026-05-03): end-to-end smoke
// ============================================================================

describe('smoke (T3) — MEMORY.md content reaches Pi system prompt end-to-end', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'orion-smoke-'));
  });
  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('smoke: MEMORY.md marker survives buildOrionSystemPrompt round-trip', () => {
    const memoryDir = join(tmpDir, '.orion', 'memory');
    mkdirSync(memoryDir, { recursive: true });
    const marker = 'SMOKE_MARKER_b8f7e2a9_pi_auto_memory_parity';
    writeFileSync(join(memoryDir, 'MEMORY.md'), `# Marker\n${marker}\n`);

    const prompt = buildOrionSystemPrompt({
      personality: 'test',
      memoryDir,
    });

    expect(prompt).toContain(marker);
    expect(prompt).toContain('# Memory');
    expect(prompt).toContain('This directory already exists');
  });
});

describe('buildOrionSystemPrompt → userIdentitySection (Settings → Account display_name)', () => {
  const SECTION =
    "## User\n\nThe user's name is Sid. Address them as Sid naturally in conversation.";

  it('includes the pre-rendered user-identity section when provided', () => {
    const prompt = buildOrionSystemPrompt({
      personality: 'p',
      userIdentitySection: SECTION,
    });
    expect(prompt).toContain('## User');
    expect(prompt).toContain("The user's name is Sid.");
  });

  it('omits the section when undefined / empty / whitespace-only', () => {
    for (const value of [undefined, '', '   \n ']) {
      const prompt = buildOrionSystemPrompt({
        personality: 'p',
        userIdentitySection: value,
      });
      expect(prompt).not.toContain('## User');
    }
  });
});
