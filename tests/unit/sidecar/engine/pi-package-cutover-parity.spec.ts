/**
 * Spec 6 (A1/A5) — before/after tool-surface parity oracle (brief M4).
 *
 * Proves the @orion/pi-runtime package cutover changes NOTHING about the
 * registered Pi tool-NAME surface: for a pinned context matrix, the set of
 * custom tool names produced by TODAY's host composition (buildPiCustomTools
 * → createOrionTools bridging) must be EXACTLY equal to the post-cutover
 * union of:
 *
 *   residue  — host-registered custom tools that no adapter covers (M5):
 *              bare knowledge_search, TodoWrite, switch_model, agents_list,
 *              agent_info, the compact `mcp` proxy tool — computed via
 *              buildPiCustomTools({ packageMode: true });
 *   package  — every `tool:<name>` capability in the adapter registration
 *              receipt produced by registerOrionAdapters over the host
 *              services surface (pi-host-services.mjs, A2), fed the SAME
 *              per-query package surface (M7 gates applied host-side).
 *
 * Matrix (binding minimum, brief M4): chat/standard, proxy-mode (OpenAI
 * Responses route), noUser/cron, capability-restricted. Base/sandbox tools
 * are built by pi-session identically on both sides and are out of scope
 * here (the custom-tool surface is the cutover's blast radius).
 *
 * Committed RED at A1 (AFTER column imports modules that land at A2/A5);
 * goes GREEN inside the A5 atomic-cutover commit. Permanent gate afterwards
 * (blocking-matrix listed at D1). Contract 8: never weaken — intentional
 * deltas must be encoded EXPLICITLY per row; the shipped count is zero.
 */

import { describe, it, expect, afterAll } from 'vitest';
import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

import { buildPiCustomTools } from '../../../../src-tauri/sidecar/engine/mcp-bridge.mjs';
import {
  createRunPolicyContext,
  RUN_POLICY_CONTEXT_SCHEMA_VERSION,
  RULE_SNAPSHOT_REVISION,
} from '../../../../src-tauri/sidecar/permissions/run-policy-context.mjs';
import { ACCESS_POLICY_REVISION } from '../../../../src-tauri/sidecar/permissions/access-policy-rollout.mjs';

const roots: string[] = [];
afterAll(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function makePolicy({ userAvailable = true } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orion-pi-cutover-parity-')));
  roots.push(root);
  return createRunPolicyContext({
    schemaVersion: RUN_POLICY_CONTEXT_SCHEMA_VERSION,
    processGeneration: 1,
    accessMode: 'sandboxed',
    workspaceRoot: root,
    containmentRoot: root,
    projectPath: root,
    ruleRevision: RULE_SNAPSHOT_REVISION,
    ruleGeneration: createHash('sha256').update('[]').update('\n').update('[]').digest('hex'),
    securityRevision: ACCESS_POLICY_REVISION,
    activeRules: [],
    pathGrants: [],
    userAvailable,
  });
}

const REPO_ROOT = resolve(process.cwd());
const AGENTS_DIR = join(REPO_ROOT, 'prompts', 'agents');

const noop = () => {};

interface MatrixRow {
  name: string;
  route: { engine: 'pi'; provider: string; modelId: string };
  sessionType?: string;
  noUserAvailable: boolean;
  userAvailable: boolean;
  withMemoryInvoke: boolean;
  capabilities: Record<string, unknown>;
  entrypoint: string;
  /**
   * Intentional before→after deltas, encoded EXPLICITLY (brief M4:
   * "Known intentional deltas must be encoded explicitly, count zero at
   * ship"). Shape: { added: string[], removed: string[] }.
   */
  intentionalDelta: { added: string[]; removed: string[] };
}

const MATRIX: MatrixRow[] = [
  {
    name: 'chat/standard (flatten route)',
    route: { engine: 'pi', provider: 'google', modelId: 'gemini-3-pro-preview' },
    sessionType: undefined,
    noUserAvailable: false,
    userAvailable: true,
    withMemoryInvoke: true,
    capabilities: {},
    entrypoint: 'chat',
    intentionalDelta: { added: [], removed: [] },
  },
  {
    name: 'proxy-mode (OpenAI Responses route)',
    route: { engine: 'pi', provider: 'openai', modelId: 'gpt-5.2' },
    sessionType: undefined,
    noUserAvailable: false,
    userAvailable: true,
    withMemoryInvoke: true,
    capabilities: {},
    entrypoint: 'chat',
    intentionalDelta: { added: [], removed: [] },
  },
  {
    name: 'noUser/cron',
    route: { engine: 'pi', provider: 'google', modelId: 'gemini-3-pro-preview' },
    sessionType: 'cron',
    noUserAvailable: true,
    userAvailable: false,
    withMemoryInvoke: false,
    capabilities: {},
    entrypoint: 'cron',
    intentionalDelta: { added: [], removed: [] },
  },
  {
    name: 'capability-restricted (read_only + code_exec disabled)',
    route: { engine: 'pi', provider: 'google', modelId: 'gemini-3-pro-preview' },
    sessionType: undefined,
    noUserAvailable: false,
    userAvailable: true,
    withMemoryInvoke: true,
    capabilities: { file_edit_mode: 'read_only', code_execution_mode: 'disabled' },
    entrypoint: 'chat',
    intentionalDelta: { added: [], removed: [] },
  },
];

/**
 * Host-fresh-path-shaped buildPiCustomTools args for a matrix row —
 * mirrors engine/pi-session-host.mjs::runPiEngineFresh's invocation
 * (verified against the live call site; drift there breaks parity HERE,
 * which is the point).
 */
function hostArgs(row: MatrixRow, policy: ReturnType<typeof createRunPolicyContext>) {
  const boundCanUseTool = async () => ({ behavior: 'allow' as const, updatedInput: undefined });
  return {
    _internalServerHint: ['orion', 'canvas', 'orion-tools'],
    needsComposio: true,
    conversationId: `parity_${row.entrypoint}`,
    requestId: `parity_req_${row.entrypoint}`,
    emit: noop,
    getRequestId: () => `parity_req_${row.entrypoint}`,
    getConversationId: () => `parity_${row.entrypoint}`,
    getRunPolicyContext: () => policy,
    getSubagentWriter: () => null,
    log: noop,
    memoryInvoke: row.withMemoryInvoke ? async () => [] : null,
    taskInvoke: null,
    cwd: policy.executionCwd,
    runPolicyContext: policy,
    route: row.route,
    effort: 'high',
    agentsDir: AGENTS_DIR,
    additionalAgentsDirs: [],
    mcpManager: null,
    capabilities: row.capabilities,
    sandboxPolicyOverride: undefined,
    sandboxEnabled: true,
    accessMode: policy.accessMode,
    securityProfileRevision: policy.securityRevision,
    activeRules: policy.activeRules,
    projectPath: policy.projectPath,
    userAvailable: row.userAvailable,
    commandPrefixBypass: [],
    deniedCommandPrefixes: [],
    pluginToolDefs: [],
    skillsPaths: [],
    subagentWriter: null,
    sessionType: row.sessionType,
    noUserAvailable: row.noUserAvailable,
    canUseTool: boundCanUseTool,
    sandboxPolicy: null,
    internalServers: new Set(['orion', 'canvas', 'orion-tools']),
    externallyDefinedServers: new Set<string>(),
    permissionMode: 'default',
    agentSlug: null,
    vaultRoot: null,
  };
}

function toolNames(tools: Array<{ name?: string }>): string[] {
  return tools.filter(Boolean).map((t) => t.name ?? '<unnamed>');
}

function sortedUnique(names: string[]): string[] {
  return [...names].sort();
}

describe('pi package cutover parity oracle (Spec 6 M4)', () => {
  describe("BEFORE snapshots — today's host composition is capturable", () => {
    for (const row of MATRIX) {
      it(`captures a non-empty custom-tool surface: ${row.name}`, async () => {
        const policy = makePolicy({ userAvailable: row.userAvailable });
        const before = await buildPiCustomTools(hostArgs(row, policy));
        const names = toolNames(before.tools);
        expect(names.length).toBeGreaterThan(0);
        // Duplicate names would make set-comparison lie.
        expect(new Set(names).size).toBe(names.length);
        // Sanity anchors for the row semantics (documented BEFORE truths):
        if (row.withMemoryInvoke) {
          expect(names).toContain('knowledge_search');
          expect(names).not.toContain('mcp__orion__knowledge_search');
        } else {
          expect(names).not.toContain('knowledge_search');
        }
        expect(names).toContain('spawn_subagent');
        expect(names).toContain('ask_user_question');
        expect(names).toContain('TodoWrite');
        const isProxyRoute = row.route.provider === 'openai';
        if (isProxyRoute) {
          // Proxy mode: internal groups hidden behind the compact proxy.
          expect(names).toContain('mcp');
          expect(names.some((n) => n.startsWith('mcp__orion__'))).toBe(false);
        } else {
          expect(names.some((n) => n.startsWith('mcp__orion__'))).toBe(true);
          expect(names.some((n) => n.startsWith('mcp__canvas__'))).toBe(true);
          expect(names.some((n) => n.startsWith('mcp__orion-tools__'))).toBe(true);
        }
      });
    }
  });

  describe('AFTER parity — residue + adapter receipt equals the BEFORE set', () => {
    for (const row of MATRIX) {
      it(`name-set equality: ${row.name}`, async () => {
        const policy = makePolicy({ userAvailable: row.userAvailable });

        // BEFORE — today's composition.
        const before = await buildPiCustomTools(hostArgs(row, policy));
        const beforeNames = toolNames(before.tools);

        // AFTER — residue via packageMode + adapter registration over the
        // host services surface. These seams land at A2 (pi-host-services)
        // and A5 (packageMode); until then this dynamic import is RED.
        const residue = await buildPiCustomTools({
          ...hostArgs(row, policy),
          packageMode: true,
        } as never);
        const residueNames = toolNames(residue.tools);

        // pathToFileURL + @vite-ignore keeps vite from failing the WHOLE
        // suite at transform time while pi-host-services.mjs does not exist
        // yet (A1 red state); after A2/A5 this resolves via native ESM (the
        // pi-tool-registration-real-package.spec.ts pattern).
        const hostServicesUrl = pathToFileURL(
          resolve(process.cwd(), 'src-tauri/sidecar/engine/pi-host-services.mjs'),
        ).href;
        const { buildPiHostServices } = await import(/* @vite-ignore */ hostServicesUrl);
        const { registerOrionAdapters } =
          await import('../../../../src-tauri/sidecar/orion-pi-runtime/adapters/adapter-registry.mjs');

        const { services } = buildPiHostServices({
          entrypoint: row.entrypoint,
          packageSurface: (residue as { packageSurface?: unknown }).packageSurface,
          adapterDelegates: (residue as { adapterDelegates?: unknown }).adapterDelegates,
          hostRegisteredToolNames: residueNames,
          boundCanUseTool: async () => ({ behavior: 'allow' as const, updatedInput: undefined }),
          emit: noop,
          getRequestId: () => 'parity_req',
          getConversationId: () => 'parity_conv',
          log: noop,
          manager: null,
          sandboxPolicy: null,
          mcpSurfaceDigest: 'parity-digest',
          agentsDir: AGENTS_DIR,
          additionalAgentsDirs: [],
          noUserAvailable: row.noUserAvailable,
          sessionRef: { current: null },
        });

        const registrationReceipt: Array<{
          adapter: string;
          capabilities: string[];
        }> = [];
        const registeredToolDefs: Array<{ name: string }> = [];
        const stubPi = {
          registerTool: noop,
          on: noop,
          registerCommand: noop,
        };
        await registerOrionAdapters({
          pi: stubPi,
          services,
          registrationReceipt,
          registeredToolSink: registeredToolDefs,
        } as never);

        const receiptNames = registrationReceipt.flatMap((entry) =>
          (entry.capabilities || [])
            .filter((c) => c.startsWith('tool:'))
            .map((c) => c.slice('tool:'.length)),
        );

        // The registered-def sink mirrors the receipt names 1:1 (A5 uses it
        // for assertPiToolRegistration definition identity).
        expect(sortedUnique(registeredToolDefs.map((d) => d.name))).toEqual(
          sortedUnique(receiptNames),
        );

        const afterNames = [...residueNames, ...receiptNames];
        // No overlap between residue and package columns.
        expect(new Set(afterNames).size).toBe(afterNames.length);

        const expectedAfter = new Set(beforeNames);
        for (const removed of row.intentionalDelta.removed) expectedAfter.delete(removed);
        for (const added of row.intentionalDelta.added) expectedAfter.add(added);

        expect(sortedUnique(afterNames)).toEqual(sortedUnique([...expectedAfter]));
      });
    }
  });

  it('ships with zero intentional deltas (brief M4 — M5/M6/M7 eliminate them)', () => {
    for (const row of MATRIX) {
      expect(row.intentionalDelta.added).toEqual([]);
      expect(row.intentionalDelta.removed).toEqual([]);
    }
  });
});
