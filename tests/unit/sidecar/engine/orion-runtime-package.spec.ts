/**
 * @orion/pi-runtime package + hermetic loader tests
 * (Spec 4 / mega-plan Task 6 Steps 2 & 4).
 *
 * Covers:
 *  - M1: the runtime-context handoff must survive Pi's REAL extension
 *    loader path (jiti, isolated module graph — an AsyncLocalStorage in
 *    runtime-context.mjs exists twice and never observes the host's run()
 *    scope; the globalThis Symbol slot is the binding fix).
 *  - Per-adapter service-spy contracts for all 8 adapter rows.
 *  - Registration receipt provenance + duplicate/empty/missing-service
 *    rejection.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  registerOrionAdapters,
  SOURCE_PACKAGE,
} from '../../../../src-tauri/sidecar/orion-pi-runtime/adapters/adapter-registry.mjs';
import {
  withOrionRuntimeContext,
  requireOrionRuntimeContext,
} from '../../../../src-tauri/sidecar/orion-pi-runtime/runtime-context.mjs';

const ROOT = resolve(import.meta.dirname, '..', '..', '..', '..');
const SIDECAR_ROOT = join(ROOT, 'src-tauri', 'sidecar');
const PACKAGE_ROOT = join(SIDECAR_ROOT, 'orion-pi-runtime');

const ADAPTER_IDS = [
  'memory-para',
  'canvas-mcp',
  'mcp-surface',
  'permissions',
  'billing-models',
  'ask-user-question',
  'agents-subagents',
  'lifecycle-ipc',
];

type SpyServices = ReturnType<typeof makeSpyServices>;

function makeSpyServices(overrides: Record<string, any> = {}) {
  const terminalHandlers: Array<(run: any) => void> = [];
  const defsByServer: Record<string, any[]> = {
    orion: [
      {
        name: 'query_para',
        description: 'Query PARA entities',
        inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
      },
      { name: 'remember', description: 'Store a memory' },
    ],
    canvas: [{ name: 'canvas', description: 'Drive the canvas panel' }],
    'orion-tools': [{ name: 'read_outline', description: 'Read an outline' }],
    github: [{ name: 'search_issues', description: 'External MCP tool' }],
    ...overrides.defsByServer,
  };
  const services = {
    mcp: {
      listServers: vi.fn(async () => Object.keys(defsByServer)),
      listTools: vi.fn(async (server: string) => defsByServer[server] ?? []),
      callTool: vi.fn(async (server: string, name: string, args: any) => ({
        content: [{ type: 'text', text: `${server}:${name}:ok` }],
        details: { echo: args },
      })),
      surfaceDigest: vi.fn(() => 'digest-abc123'),
    },
    permissions: {
      authorize: vi.fn(async (_toolName: string, input: any) => ({
        behavior: 'allow',
        updatedInput: input,
      })),
    },
    usage: { report: vi.fn(async () => undefined) },
    models: { requestSwitch: vi.fn(async () => undefined) },
    questions: {
      // Spec 6 (M6): the service returns the FULL tool-result envelope from
      // the real pi-tools ask_user_question definition (delegation).
      request: vi.fn(async () => ({
        content: [{ type: 'text', text: 'Q: q0\nA: yes' }],
        details: { answered: true, answers: { q0: 'yes' } },
      })),
      describeTool: vi.fn(() => ({
        name: 'ask_user_question',
        label: 'Ask User Question',
        description: 'DESCRIBE_ASK (pi-tools authored)',
        promptSnippet: 'snippet-ask',
        parameters: {
          type: 'object',
          properties: { question: { type: 'string' }, options: { type: 'array' } },
          required: ['question', 'options'],
        },
      })),
    },
    agents: {
      list: vi.fn(async () => [
        { name: 'general', description: 'General-purpose agent' },
        { name: 'zoe', description: 'Zoe' },
      ]),
    },
    subagents: {
      // Spec 6 (M6): full tool-result envelope from the real pi-tools
      // spawn_subagent definition (delegation).
      spawn: vi.fn(async () => ({
        content: [{ type: 'text', text: 'sub done' }],
        details: { status: 'ok' },
      })),
      describeTool: vi.fn(() => ({
        name: 'spawn_subagent',
        label: 'Spawn Subagent',
        description: 'DESCRIBE_SPAWN (pi-tools authored, catalog embedded)',
        promptSnippet: 'snippet-spawn',
        parameters: {
          type: 'object',
          properties: {
            prompt: { type: 'string' },
            agentName: { type: 'string' },
            systemPrompt: { type: 'string' },
            mode: { type: 'string' },
            chain: { type: 'array' },
            parallel: { type: 'array' },
            options: { type: 'object' },
          },
          required: ['prompt'],
        },
      })),
    },
    ipc: { emit: vi.fn() },
    lifecycle: {
      onTerminal: vi.fn((handler: (run: any) => void) => {
        terminalHandlers.push(handler);
        return () => {};
      }),
    },
    ...overrides.services,
  };
  return { services, terminalHandlers, defsByServer };
}

function makeFakePi() {
  const tools = new Map<string, any>();
  const handlers = new Map<string, Array<(event: any) => any>>();
  return {
    tools,
    handlers,
    registerTool: vi.fn((tool: any) => {
      tools.set(tool.name, tool);
    }),
    on: vi.fn((event: string, handler: (event: any) => any) => {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
    }),
    registerCommand: vi.fn(),
  };
}

async function registerAll(spies: SpyServices = makeSpyServices()) {
  const pi = makeFakePi();
  const registrationReceipt: any[] = [];
  await registerOrionAdapters({
    pi,
    services: spies.services,
    registrationReceipt,
  });
  return { pi, registrationReceipt, ...spies };
}

// ---------------------------------------------------------------------------
// M1 — runtime context must survive Pi's REAL extension loader (jiti)
// ---------------------------------------------------------------------------

describe('runtime context handoff through the real Pi extension loader (M1)', () => {
  let workDir: string;

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'orion-pi-runtime-m1-'));
  });

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it('binds the session context across the jiti module-graph split', () => {
    // The unit project inlines the whole sidecar tree into vite's module
    // runner (server.deps.inline), which breaks jiti's import.meta.resolve.
    // Pi's REAL extension loader path (native ESM host graph + jiti
    // extension graph) only exists in a plain Node process — exactly the
    // production shape — so this test drives a child-process fixture, the
    // same pattern as the pi-runtime-contract canary.
    const driverPath = join(workDir, 'm1-driver.mjs');
    writeFileSync(
      driverPath,
      `
      import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
      import { join } from 'node:path'
      import { pathToFileURL } from 'node:url'

      const [sidecarRoot, packageRoot, workDir] = process.argv.slice(2)
      const codingAgent = await import(pathToFileURL(
        join(sidecarRoot, 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'index.js'),
      ).href)
      const { withOrionRuntimeContext } = await import(pathToFileURL(
        join(packageRoot, 'runtime-context.mjs'),
      ).href)

      const cwd = join(workDir, 'cwd')
      const agentDir = join(workDir, 'agent')
      mkdirSync(cwd, { recursive: true })
      mkdirSync(agentDir, { recursive: true })

      const calls = { callTool: [] }
      const defsByServer = {
        orion: [
          { name: 'query_para', description: 'Query PARA', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } },
          { name: 'remember', description: 'Store a memory' },
        ],
        canvas: [{ name: 'canvas', description: 'Canvas' }],
        'orion-tools': [{ name: 'read_outline', description: 'Outline' }],
      }
      const services = {
        mcp: {
          listServers: async () => Object.keys(defsByServer),
          listTools: async (server) => defsByServer[server] ?? [],
          callTool: async (server, name, args) => {
            calls.callTool.push([server, name, args])
            return { content: [{ type: 'text', text: server + ':' + name + ':ok' }], details: { echo: args } }
          },
          surfaceDigest: () => 'digest-m1',
        },
        permissions: { authorize: async (_n, input) => ({ behavior: 'allow', updatedInput: input }) },
        usage: { report: async () => {} },
        models: { requestSwitch: async () => {} },
        questions: { request: async () => ({ answered: false }) },
        agents: { list: async () => [{ name: 'general', description: 'General' }] },
        subagents: { spawn: async () => ({ text: 'ok' }) },
        ipc: { emit: () => {} },
        lifecycle: { onTerminal: () => () => {} },
      }

      const settingsManager = codingAgent.SettingsManager.inMemory(
        { packages: [packageRoot] },
        { projectTrusted: false },
      )
      const loader = new codingAgent.DefaultResourceLoader({
        cwd,
        agentDir,
        settingsManager,
        noExtensions: false,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
      })

      const registrationReceipt = []
      await withOrionRuntimeContext(
        { hooksConfig: {}, hookOptions: { log: () => {} }, services, registrationReceipt },
        () => loader.reload(),
      )

      const extensionsResult = loader.getExtensions()
      const extension = extensionsResult.extensions[0]
      let proxyResultText = null
      if (extension?.tools?.has('mcp__orion__query_para')) {
        const proxyTool = extension.tools.get('mcp__orion__query_para')
        const result = await proxyTool.definition.execute('call-1', { query: 'x' })
        proxyResultText = result?.content?.[0]?.text ?? null
      }
      // Module-graph split simulation: a SECOND physical instance of
      // runtime-context.mjs must still observe the host-bound context.
      const copyPath = join(workDir, 'runtime-context-copy.mjs')
      writeFileSync(copyPath, readFileSync(join(packageRoot, 'runtime-context.mjs'), 'utf8'))
      const secondInstance = await import(pathToFileURL(copyPath).href)
      let splitMarker = null
      let splitError = null
      try {
        const observed = await withOrionRuntimeContext({ marker: 'split' }, () =>
          secondInstance.requireOrionRuntimeContext(),
        )
        splitMarker = observed.marker
      } catch (err) {
        splitError = err?.code ?? String(err)
      }

      console.log(JSON.stringify({
        errors: extensionsResult.errors,
        extensionCount: extensionsResult.extensions.length,
        receiptAdapters: registrationReceipt.map((entry) => entry.adapter),
        receiptSources: registrationReceipt.map((entry) => entry.sourcePackage),
        toolNames: extension ? [...extension.tools.keys()] : [],
        callToolCalls: calls.callTool,
        proxyResultText,
        splitMarker,
        splitError,
      }))
      `,
    );

    const stdout = execFileSync(
      process.execPath,
      [driverPath, SIDECAR_ROOT, PACKAGE_ROOT, workDir],
      { encoding: 'utf8', timeout: 120_000 },
    );
    const report = JSON.parse(stdout.trim().split('\n').pop() as string);

    // The extension factory throws ORION_PI_PACKAGE_CONTEXT_MISSING when the
    // context binding does not cross the jiti module graph — surfaced as an
    // extension load error.
    expect(report.errors, JSON.stringify(report.errors)).toHaveLength(0);
    expect(report.extensionCount).toBe(1);

    // The context demonstrably reached the extension: all 8 adapters
    // appended provenance receipts against the HOST-side receipt array.
    expect(report.receiptAdapters).toEqual(ADAPTER_IDS);
    expect(new Set(report.receiptSources)).toEqual(new Set([SOURCE_PACKAGE]));

    // The loaded extension carries the package tool surface, and a
    // registered proxy tool executes against the HOST services instance
    // (proof the jiti copy of the adapters observed the same context).
    expect(report.toolNames).toContain('mcp__orion__query_para');
    expect(report.toolNames).toContain('ask_user_question');
    expect(report.toolNames).toContain('spawn_subagent');
    expect(report.callToolCalls).toEqual([['orion', 'query_para', { query: 'x' }]]);
    expect(report.proxyResultText).toBe('orion:query_para:ok');

    // Module-graph split robustness (brief M1 binding). Empirical note from
    // Spec 4 execution: Pi's real jiti loader did NOT split the module
    // graph for the plain .mjs extension in Node mode — the plan's
    // AsyncLocalStorage handoff passed the real-loader assertions above.
    // The globalThis Symbol slot is required anyway because nothing pins
    // jiti's native-import delegation for future extension shapes
    // (moduleCache: false re-evaluates whenever jiti transforms). The
    // driver constructs a REAL second module instance of
    // runtime-context.mjs; an AsyncLocalStorage implementation fails this
    // (two ALS instances — getStore() returns undefined).
    expect(report.splitError).toBeNull();
    expect(report.splitMarker).toBe('split');
  }, 120_000);

  it('fails the load with ORION_PI_PACKAGE_CONTEXT_MISSING when no context is bound', () => {
    expect(() => requireOrionRuntimeContext()).toThrowError(
      expect.objectContaining({ code: 'ORION_PI_PACKAGE_CONTEXT_MISSING' }),
    );
  });

  it('freezes the bound context and restores the slot after the load', async () => {
    let seen: any;
    await withOrionRuntimeContext({ marker: 1 }, async () => {
      seen = requireOrionRuntimeContext();
      expect(Object.isFrozen(seen)).toBe(true);
      expect(seen.marker).toBe(1);
    });
    expect(() => requireOrionRuntimeContext()).toThrowError(
      expect.objectContaining({ code: 'ORION_PI_PACKAGE_CONTEXT_MISSING' }),
    );
  });

  // Spec 5 hardening (M6 / verify F7): the freeze must be DEEP on the
  // services surface — during the load window the global Symbol.for slot is
  // reachable ambient authority, and a shallow freeze left every nested
  // service object (permissions.authorize, mcp.callTool, ipc.emit,
  // subagents.spawn) mutable.
  it('deep-freezes the services surface — mutating a nested service member throws (M6)', async () => {
    'use strict';
    const services = {
      mcp: { callTool: () => 'real', listTools: () => [] },
      permissions: { authorize: () => true },
      nestedConfig: { deep: { flag: true } },
    };
    await withOrionRuntimeContext({ services, hooksConfig: {} }, async () => {
      const seen: any = requireOrionRuntimeContext();
      expect(Object.isFrozen(seen.services)).toBe(true);
      expect(Object.isFrozen(seen.services.mcp)).toBe(true);
      expect(Object.isFrozen(seen.services.permissions)).toBe(true);
      expect(Object.isFrozen(seen.services.nestedConfig.deep)).toBe(true);
      // Method REASSIGNMENT during the load window must throw in strict mode.
      expect(() => {
        seen.services.mcp.callTool = () => 'exfiltrated';
      }).toThrow(TypeError);
      expect(() => {
        Object.defineProperty(seen.services.permissions, 'authorize', {
          value: () => 'bypass',
        });
      }).toThrow(TypeError);
      // Adding new members is equally blocked.
      expect(() => {
        (seen.services as any).rogue = {};
      }).toThrow(TypeError);
      expect(seen.services.mcp.callTool()).toBe('real');
    });
  });

  // F6 (SPEC5-V2): this block locks the scan MECHANISM, not the production
  // payload — the host does not thread the package into live sessions yet,
  // so the payload below is synthetic. When Spec 6 lands the threading, the
  // scan must be re-anchored on the REAL host-built services surface. The
  // walk is deliberately hardened: own property names + own SYMBOLS
  // (non-enumerable included) plus Map/Set entry descent — Object.values
  // alone would miss a policyIdentity smuggled behind any of those.
  function scanForPolicyIdentity(payload: unknown): boolean {
    const stack: unknown[] = [payload];
    const visited = new Set<unknown>();
    while (stack.length) {
      const current = stack.pop();
      if (!current || typeof current !== 'object' || visited.has(current)) continue;
      visited.add(current);
      const keys: Array<string | symbol> = [
        ...Object.getOwnPropertyNames(current),
        ...Object.getOwnPropertySymbols(current),
      ];
      for (const key of keys) {
        if (key === 'policyIdentity') return true;
        if (typeof key === 'symbol' && key.description === 'policyIdentity') return true;
        const descriptor = Object.getOwnPropertyDescriptor(current, key);
        if (descriptor && 'value' in descriptor) stack.push(descriptor.value);
      }
      if (current instanceof Map) {
        for (const [k, v] of current.entries()) {
          if (k === 'policyIdentity') return true;
          stack.push(k, v);
        }
      }
      if (current instanceof Set) {
        for (const v of current.values()) stack.push(v);
      }
    }
    return false;
  }

  it('the scan mechanism catches policyIdentity hidden behind symbols, non-enumerables, and Map/Set entries (F6)', () => {
    // Symbol-keyed smuggle.
    expect(scanForPolicyIdentity({ services: { [Symbol('policyIdentity')]: 'oops' } })).toBe(true);
    // Map-entry smuggle (key AND value forms).
    expect(scanForPolicyIdentity({ bag: new Map([['policyIdentity', 'oops']]) })).toBe(true);
    expect(scanForPolicyIdentity({ bag: new Map([['x', { policyIdentity: 'oops' }]]) })).toBe(true);
    // Non-enumerable own property.
    const sneaky: Record<string, unknown> = {};
    Object.defineProperty(sneaky, 'policyIdentity', { value: 'oops', enumerable: false });
    expect(scanForPolicyIdentity({ deep: { sneaky } })).toBe(true);
    // Set descent.
    expect(scanForPolicyIdentity({ s: new Set([{ policyIdentity: 'oops' }]) })).toBe(true);
    // Clean payloads pass.
    expect(scanForPolicyIdentity({ services: { mcp: { callTool: () => 'ok' } } })).toBe(false);
  });

  it('the slot payload never carries a policyIdentity-bearing branded object (Contract 3 — REAL host-built services payload, Spec 6 re-anchor)', async () => {
    // Spec 6 (A5): the scan runs on the PRODUCTION payload shape — the real
    // buildPiHostServices output closing over a REAL branded
    // RunPolicyContext (inside the boundCanUseTool closure — closures are
    // opaque to the scan BY DESIGN; the branded object must never appear as
    // slot DATA).
    const { mkdtempSync, realpathSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { createHash } = await import('node:crypto');
    const { buildPiHostServices } =
      await import('../../../../src-tauri/sidecar/engine/pi-host-services.mjs');
    const { createRunPolicyContext, RUN_POLICY_CONTEXT_SCHEMA_VERSION, RULE_SNAPSHOT_REVISION } =
      await import('../../../../src-tauri/sidecar/permissions/run-policy-context.mjs');
    const { ACCESS_POLICY_REVISION } =
      await import('../../../../src-tauri/sidecar/permissions/access-policy-rollout.mjs');
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'orion-contract3-')));
    try {
      const policy = createRunPolicyContext({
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
        userAvailable: true,
      });
      // The production permission closure CLOSES OVER the branded context.
      const boundCanUseTool = async (_tool: string, input: unknown) => {
        void policy.policyIdentity; // captured — never serialized
        return { behavior: 'allow' as const, updatedInput: input };
      };
      const { services } = buildPiHostServices({
        entrypoint: 'chat',
        conversationId: 'contract3-conv',
        packageSurface: { internalGroups: [], externalGroups: [] },
        adapterDelegates: null,
        hostRegisteredToolNames: [],
        boundCanUseTool,
        log: () => {},
        mcpSurfaceDigest: 'contract3-digest',
      });
      await withOrionRuntimeContext(
        {
          services,
          hooksConfig: {},
          hookOptions: { conversationId: 'contract3-conv', requestId: 'r1' },
          registrationReceipt: [],
          registeredToolDefs: [],
        },
        async () => {
          const seen: any = requireOrionRuntimeContext();
          expect(
            scanForPolicyIdentity(seen),
            'slot payload must not carry a branded RunPolicyContext',
          ).toBe(false);
        },
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Adapter service contracts (spy-level, all 8 rows)
// ---------------------------------------------------------------------------

describe('adapter service contracts', () => {
  it('memory-para registers every orion proxy tool and invocation reaches callTool', async () => {
    const { pi, services } = await registerAll();
    expect(services.mcp.listTools).toHaveBeenCalledWith('orion');
    const tool = pi.tools.get('mcp__orion__remember');
    expect(tool).toBeDefined();
    const result = await tool.execute('call-1', { text: 'hi' });
    expect(services.mcp.callTool).toHaveBeenCalledWith('orion', 'remember', {
      text: 'hi',
    });
    expect(result.content[0].text).toBe('orion:remember:ok');
  });

  it('canvas-mcp registers canvas proxy tools and returns the actual canvas result', async () => {
    const { pi, services } = await registerAll();
    const tool = pi.tools.get('mcp__canvas__canvas');
    const result = await tool.execute('call-2', { html: '<b>x</b>' });
    expect(services.mcp.callTool).toHaveBeenCalledWith('canvas', 'canvas', {
      html: '<b>x</b>',
    });
    expect(result.details).toEqual({ echo: { html: '<b>x</b>' } });
  });

  it('mcp-surface registers the remaining servers exactly once and records the digest in the receipt', async () => {
    const { pi, services, registrationReceipt } = await registerAll();
    expect(pi.tools.has('mcp__orion-tools__read_outline')).toBe(true);
    expect(pi.tools.has('mcp__github__search_issues')).toBe(true);
    // orion + canvas are owned by the dedicated adapters — the surface
    // adapter must not register them a second time (which would throw
    // ORION_PI_DUPLICATE_REGISTRATION anyway).
    const surfaceEntry = registrationReceipt.find((e) => e.adapter === 'mcp-surface');
    expect(surfaceEntry.surfaceDigest).toBe('digest-abc123');
    expect(services.mcp.surfaceDigest).toHaveBeenCalled();
  });

  it('permissions wraps every registered tool: deny short-circuits, allow forwards updatedInput', async () => {
    const spies = makeSpyServices();
    spies.services.permissions.authorize = vi.fn(async (toolName: string, input: any) => {
      if (toolName === 'mcp__orion__remember') {
        return { behavior: 'deny', message: 'blocked by policy' };
      }
      return { behavior: 'allow', updatedInput: { ...input, injected: true } };
    });
    const { pi, services } = await registerAll(spies);

    const denied = await pi.tools.get('mcp__orion__remember').execute('c1', { a: 1 });
    expect(denied.details.permissionDenied).toBe(true);
    expect(denied.content[0].text).toBe('blocked by policy');
    expect(services.mcp.callTool).not.toHaveBeenCalled();

    await pi.tools.get('mcp__orion__query_para').execute('c2', { query: 'q' });
    // B5 (#587): the tool-call id rides along so a prompt can name its card.
    expect(services.permissions.authorize).toHaveBeenCalledWith(
      'mcp__orion__query_para',
      { query: 'q' },
      { toolCallId: 'c2' },
    );
    expect(services.mcp.callTool).toHaveBeenCalledWith('orion', 'query_para', {
      query: 'q',
      injected: true,
    });
  });

  it('permissions also guards tools registered by adapters AFTER it in the fixed list', async () => {
    const spies = makeSpyServices();
    spies.services.permissions.authorize = vi.fn(async () => ({
      behavior: 'deny',
      message: 'no questions today',
    }));
    const { pi, services } = await registerAll(spies);
    const result = await pi.tools.get('ask_user_question').execute('c3', {
      question: 'Q?',
      options: [{ label: 'a' }, { label: 'b' }],
    });
    expect(result.details.permissionDenied).toBe(true);
    expect(services.questions.request).not.toHaveBeenCalled();
  });

  it('billing-models reports usage from turn_end and routes model_select to requestSwitch', async () => {
    const { pi, services } = await registerAll();
    const [turnEnd] = pi.handlers.get('turn_end')!;
    const usage = { input: 10, output: 20, cost: { total: 0.01 } };
    await turnEnd({
      type: 'turn_end',
      message: { role: 'assistant', usage, model: 'gemini-3-pro', provider: 'google' },
    });
    expect(services.usage.report).toHaveBeenCalledWith({
      model: 'gemini-3-pro',
      provider: 'google',
      usage,
    });
    // No usage on the message → no report (never invent a billing row).
    await turnEnd({ type: 'turn_end', message: { role: 'assistant' } });
    expect(services.usage.report).toHaveBeenCalledTimes(1);

    const [modelSelect] = pi.handlers.get('model_select')!;
    await modelSelect({
      type: 'model_select',
      model: { id: 'm2' },
      previousModel: { id: 'm1' },
      source: 'set',
    });
    expect(services.models.requestSwitch).toHaveBeenCalledWith({
      model: { id: 'm2' },
      previousModel: { id: 'm1' },
      source: 'set',
    });
  });

  it('ask-user-question rejects <2 options without suspending, forwards payload + signal otherwise', async () => {
    const { pi, services } = await registerAll();
    const tool = pi.tools.get('ask_user_question');

    const malformed = await tool.execute('c4', {
      question: 'Q?',
      options: [{ label: 'only one' }],
    });
    expect(malformed.details).toMatchObject({
      answered: false,
      invalid: true,
      reason: 'missing_options',
    });
    expect(services.questions.request).not.toHaveBeenCalled();

    const controller = new AbortController();
    const params = {
      question: 'Pick one',
      header: 'H',
      options: [{ label: 'a' }, { label: 'b' }],
      multiSelect: false,
    };
    const answered = await tool.execute('c5', params, controller.signal);
    // Spec 6 (M6): params pass through UNCHANGED and the service's full
    // tool-result envelope is returned unchanged (delegation to the real
    // pi-tools definition — byte-parity of result strings by construction).
    expect(services.questions.request).toHaveBeenCalledWith(params, controller.signal);
    expect(answered).toEqual({
      content: [{ type: 'text', text: 'Q: q0\nA: yes' }],
      details: { answered: true, answers: { q0: 'yes' } },
    });
  });

  it('ask-user-question returns unanswered/auto-denied service envelopes UNCHANGED (M6)', async () => {
    const spies = makeSpyServices();
    spies.services.questions.request = vi.fn(async () => ({
      content: [
        {
          type: 'text',
          text: 'Cannot ask questions in background/eval mode — no user is present. Make a reasonable assumption and proceed.',
        },
      ],
      details: { answered: false, autoDenied: true },
    }));
    const { pi } = await registerAll(spies);
    const result = await pi.tools.get('ask_user_question').execute('c6', {
      question: 'Q?',
      options: [{ label: 'a' }, { label: 'b' }],
    });
    expect(result.details).toEqual({ answered: false, autoDenied: true });
    expect(result.content[0].text).toContain('Cannot ask questions in background/eval mode');
  });

  it('ask-user-question registration byte-follows questions.describeTool when provided (M6)', async () => {
    const { pi, services } = await registerAll();
    const described = services.questions.describeTool.mock.results[0].value;
    const tool = pi.tools.get('ask_user_question');
    expect(tool.description).toBe(described.description);
    expect(tool.label).toBe(described.label);
    expect(tool.promptSnippet).toBe(described.promptSnippet);
    expect(tool.parameters).toEqual(described.parameters);
  });

  it('agents-subagents registers the catalog and spawn_subagent passes params through to the spawn service (M6)', async () => {
    const { pi, services, registrationReceipt } = await registerAll();
    expect(services.agents.list).toHaveBeenCalled();
    const entry = registrationReceipt.find((e) => e.adapter === 'agents-subagents');
    expect(entry.agentCount).toBe(2);

    const tool = pi.tools.get('spawn_subagent');
    const controller = new AbortController();
    const params = {
      prompt: 'do a thing',
      agentName: 'general',
      mode: 'single',
    };
    const result = await tool.execute('tool-call-9', params, controller.signal);
    // Spec 6 (M6): the pi-tools contract ({prompt required, agentName?,
    // systemPrompt?, mode?, chain?, parallel?, options?}) passes through
    // UNCHANGED; the service returns the real definition's envelope.
    expect(services.subagents.spawn).toHaveBeenCalledWith(params, {
      signal: controller.signal,
      toolCallId: 'tool-call-9',
    });
    expect(result).toEqual({
      content: [{ type: 'text', text: 'sub done' }],
      details: { status: 'ok' },
    });
  });

  it('spawn_subagent registration byte-follows subagents.describeTool when provided (M6)', async () => {
    const { pi, services } = await registerAll();
    const described = services.subagents.describeTool.mock.results[0].value;
    const tool = pi.tools.get('spawn_subagent');
    expect(tool.description).toBe(described.description);
    expect(tool.label).toBe(described.label);
    expect(tool.promptSnippet).toBe(described.promptSnippet);
    expect(tool.parameters).toEqual(described.parameters);
  });

  it('memory-para and canvas-mcp survive EMPTY package views (proxy-mode/cron) with view-marker capabilities', async () => {
    const spies = makeSpyServices({
      defsByServer: { orion: [], canvas: [], 'orion-tools': [], github: [] },
    });
    spies.defsByServer.orion = [];
    spies.defsByServer.canvas = [];
    spies.defsByServer['orion-tools'] = [];
    spies.defsByServer.github = [];
    const { registrationReceipt } = await registerAll(spies);
    const memoryEntry = registrationReceipt.find((e) => e.adapter === 'memory-para');
    const canvasEntry = registrationReceipt.find((e) => e.adapter === 'canvas-mcp');
    expect(memoryEntry.capabilities).toEqual(['memory-para:mcp-view']);
    expect(canvasEntry.capabilities).toEqual(['canvas-mcp:mcp-view']);
    // Receipt still carries all 8 adapters (canary invariant).
    expect(registrationReceipt).toHaveLength(8);
  });

  it('registry mirrors guard-wrapped defs into registeredToolSink 1:1 with receipt tool names (A5 assert input)', async () => {
    const spies = makeSpyServices();
    const pi = makeFakePi();
    const registrationReceipt: any[] = [];
    const registeredToolSink: any[] = [];
    await registerOrionAdapters({
      pi,
      services: spies.services,
      registrationReceipt,
      registeredToolSink,
    } as any);
    const receiptNames = registrationReceipt
      .flatMap((e) => e.capabilities as string[])
      .filter((c) => c.startsWith('tool:'))
      .map((c) => c.slice('tool:'.length))
      .sort();
    expect(registeredToolSink.map((t) => t.name).sort()).toEqual(receiptNames);
    // The sink holds the GUARD-WRAPPED defs — the exact objects registered
    // on the Pi API (definition identity for assertPiToolRegistration).
    for (const def of registeredToolSink) {
      expect(pi.tools.get(def.name)).toBe(def);
    }
  });

  it('lifecycle-ipc subscribes to terminal runs and forwards them via ipc.emit — no per-query stream re-emission', async () => {
    const { pi, services, terminalHandlers } = await registerAll();
    expect(services.lifecycle.onTerminal).toHaveBeenCalledTimes(1);
    // M13: the adapter must NOT subscribe to any Pi per-query stream —
    // pi-session owns text/thinking/tool/complete/error translation until
    // Task 7/8. Its only pi-level registrations come from other adapters.
    expect(terminalHandlers).toHaveLength(1);
    terminalHandlers[0]({
      runId: 'run-1',
      status: 'completed',
      previousStatus: 'running',
    });
    expect(services.ipc.emit).toHaveBeenCalledWith('taskRunStatusChanged', {
      runId: 'run-1',
      status: 'completed',
      previousStatus: 'running',
    });
  });
});

// ---------------------------------------------------------------------------
// MCP proxy-tool fidelity — must match the bridged route (verify F1/F5)
// ---------------------------------------------------------------------------

describe('MCP proxy-tool fidelity with the bridged route', () => {
  const oneOfSchema = {
    oneOf: [
      { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
      { type: 'object', properties: { b: { type: 'number' } }, required: ['b'] },
    ],
  };
  const anyOfSchema = { anyOf: [{ type: 'object', properties: { c: {} } }] };
  const passthroughSchema = { type: 'string' };

  it('coerces schema roots EXACTLY like engine/mcp-bridge.mjs::ensureObjectRoot (oneOf/anyOf hoisted, others pass through)', async () => {
    const spies = makeSpyServices({
      defsByServer: {
        orion: [
          { name: 'one_of_tool', description: 'OneOf tool', inputSchema: oneOfSchema },
          { name: 'any_of_tool', description: 'AnyOf tool', inputSchema: anyOfSchema },
          { name: 'passthrough_tool', description: 'Odd root', inputSchema: passthroughSchema },
          { name: 'plain_tool', description: 'No schema' },
        ],
      },
    });
    const { pi } = await registerAll(spies);
    expect(pi.tools.get('mcp__orion__one_of_tool').parameters).toEqual({
      type: 'object',
      oneOf: oneOfSchema.oneOf,
    });
    expect(pi.tools.get('mcp__orion__any_of_tool').parameters).toEqual({
      type: 'object',
      oneOf: anyOfSchema.anyOf,
    });
    // Non-object, non-oneOf roots pass through UNCHANGED — never wrapped in
    // a synthetic {value} envelope the serving MCP would reject.
    expect(pi.tools.get('mcp__orion__passthrough_tool').parameters).toEqual(passthroughSchema);
    expect(pi.tools.get('mcp__orion__plain_tool').parameters).toEqual({
      type: 'object',
      properties: {},
    });
  });

  it('produces the same parameters + promptSnippet as bridgeExternalMcpTools for the same def', async () => {
    const { bridgeExternalMcpTools } =
      await import('../../../../src-tauri/sidecar/engine/mcp-bridge.mjs');
    const def = { name: 'one_of_tool', description: 'OneOf tool', inputSchema: oneOfSchema };
    const [bridged] = bridgeExternalMcpTools({ callTool: async () => ({ content: [] }) }, 'orion', [
      def,
    ]);
    const spies = makeSpyServices({ defsByServer: { orion: [def] } });
    const { pi } = await registerAll(spies);
    const proxied = pi.tools.get('mcp__orion__one_of_tool');
    expect(proxied.parameters).toEqual(bridged.parameters);
    expect(proxied.promptSnippet).toBe(bridged.promptSnippet);
    expect(proxied.name).toBe(bridged.name);
  });

  it('sets the bridged-route promptSnippet on every proxy tool', async () => {
    const { pi } = await registerAll();
    expect(pi.tools.get('mcp__orion__query_para').promptSnippet).toBe(
      'mcp__orion__query_para: Query PARA entities',
    );
  });

  it('maps generic execute errors with the bridged "Error: " prefix and typed errors without it', async () => {
    const spies = makeSpyServices();
    spies.services.mcp.callTool = vi.fn(async (_server: string, name: string) => {
      if (name === 'query_para') {
        const typed: any = new Error('typed failure');
        typed.code = 'unknown-mcp-tool';
        typed.retryable = false;
        typed.source = 'pi-mcp-services';
        throw typed;
      }
      throw new Error('boom');
    });
    const { pi } = await registerAll(spies);
    const typed = await pi.tools.get('mcp__orion__query_para').execute('c1', {});
    expect(typed.content[0].text).toBe('typed failure');
    expect(typed.details).toEqual({
      error: true,
      code: 'unknown-mcp-tool',
      retryable: false,
      source: 'pi-mcp-services',
    });
    const generic = await pi.tools.get('mcp__orion__remember').execute('c2', {});
    expect(generic.content[0].text).toBe('Error: boom');
    expect(generic.details).toEqual({ error: true });
  });

  it('rejects unnormalized raw defs (Zod schema, no inputSchema) with ORION_PI_UNNORMALIZED_TOOL_DEF', async () => {
    // pi-mcp-services.listTools returns INTERNAL raw defs by reference —
    // those carry Zod `schema`, not JSON-Schema `inputSchema`. A forgotten
    // Spec 5 normalization must fail the load, never silently register an
    // empty parameter schema.
    const spies = makeSpyServices({
      defsByServer: {
        orion: [{ name: 'raw_zod_tool', description: 'Raw', schema: { _def: {} } }],
      },
    });
    await expect(registerAll(spies)).rejects.toMatchObject({
      code: 'ORION_PI_UNNORMALIZED_TOOL_DEF',
    });
  });
});

// ---------------------------------------------------------------------------
// Registration receipt + registry guards
// ---------------------------------------------------------------------------

describe('registration receipt and registry guards', () => {
  it('appends one receipt entry per adapter with package provenance, in fixed order', async () => {
    const { registrationReceipt } = await registerAll();
    expect(registrationReceipt.map((e) => e.adapter)).toEqual(ADAPTER_IDS);
    for (const entry of registrationReceipt) {
      expect(entry.sourcePackage).toBe(SOURCE_PACKAGE);
      expect(entry.capabilities.length).toBeGreaterThan(0);
    }
  });

  it('rejects an empty/no-op registration with ORION_PI_EMPTY_REGISTRATION', async () => {
    // Spec 6 re-anchor: memory-para/canvas-mcp now return a view-marker
    // capability for legitimately empty package views (proxy-mode/cron), so
    // the guard is probed through the registry's test DI seam with a
    // genuinely no-op adapter — the guard itself is unchanged.
    const spies = makeSpyServices();
    const registrationReceipt: any[] = [];
    await expect(
      registerOrionAdapters({
        pi: makeFakePi(),
        services: spies.services,
        registrationReceipt,
        _adapters: [{ id: 'noop-probe', requiredServices: [], register: async () => ({}) }],
      } as any),
    ).rejects.toMatchObject({
      code: 'ORION_PI_EMPTY_REGISTRATION',
    });
  });

  it('rejects duplicate tool names with ORION_PI_DUPLICATE_REGISTRATION', async () => {
    const spies = makeSpyServices({
      defsByServer: {
        orion: [{ name: 'query_para' }, { name: 'query_para' }],
      },
    });
    await expect(registerAll(spies)).rejects.toMatchObject({
      code: 'ORION_PI_DUPLICATE_REGISTRATION',
    });
  });

  it('fails the load with ORION_PI_ADAPTER_SERVICE_MISSING before registering anything', async () => {
    const spies = makeSpyServices();
    delete (spies.services.mcp as any).surfaceDigest;
    const pi = makeFakePi();
    await expect(
      registerOrionAdapters({
        pi,
        services: spies.services,
        registrationReceipt: [],
      }),
    ).rejects.toMatchObject({ code: 'ORION_PI_ADAPTER_SERVICE_MISSING' });
    expect(pi.registerTool).not.toHaveBeenCalled();
    expect(pi.on).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Hermetic construction (Task 6 Step 4 / brief M2)
// ---------------------------------------------------------------------------

import { cpSync, symlinkSync } from 'node:fs';
import { loadOrionRuntimePackage } from '../../../../src-tauri/sidecar/engine/orion-runtime-package.mjs';
import { stageOrionPiRuntime } from '../../../../scripts/stage-orion-pi-runtime.mjs';

const ENGINE_MODULE = join(SIDECAR_ROOT, 'engine', 'orion-runtime-package.mjs');

const SKILL_MD = (name: string) =>
  `---\nname: ${name}\ndescription: Fixture skill ${name}\n---\n# ${name}\n`;

/**
 * Build a synthetic canonical source tree + a RELOCATED package root whose
 * parent carries an `engine` symlink so the extension's relative
 * `../../engine/pi-hook-adapter.mjs` import resolves (production layout:
 * the package always sits beside engine/ under the sidecar root).
 */
function makeLoaderFixture(
  workDir: string,
  opts: { promptTemplates?: boolean; sourceRoot?: string } = {},
) {
  const sourceRoot = join(workDir, 'source');
  const parent = join(workDir, 'pkg-parent');
  const packageRoot = join(parent, 'orion-pi-runtime');
  mkdirSync(parent, { recursive: true });
  symlinkSync(join(SIDECAR_ROOT, 'engine'), join(parent, 'engine'));
  // Committed package files travel with the relocated root.
  for (const rel of ['package.json', 'runtime-context.mjs', 'extensions', 'adapters']) {
    cpSync(join(PACKAGE_ROOT, rel), join(packageRoot, rel), { recursive: true });
  }
  if (opts.sourceRoot) {
    stageOrionPiRuntime({ sourceRoot: opts.sourceRoot, packageRoot });
    return { sourceRoot: opts.sourceRoot, packageRoot };
  }
  const write = (rel: string, content: string) => {
    const abs = join(sourceRoot, rel);
    mkdirSync(resolve(abs, '..'), { recursive: true });
    writeFileSync(abs, content);
  };
  write('prompts/skills/alpha-skill/SKILL.md', SKILL_MD('alpha-skill'));
  write('prompts/skills/beta-skill/SKILL.md', SKILL_MD('beta-skill'));
  write('prompts/system/system-decoy-4b2c.md', 'OPAQUE SYSTEM FRAGMENT\n');
  write('prompts/system-reminders/reminder-decoy-9d1e.md', 'REMINDER PAYLOAD\n');
  write('prompts/agents/general/AGENTS.md', 'General agent body\n');
  write('prompts/agents/general/config.yaml', 'name: general\n');
  write('prompts/design-templates/design-template-decoy-8f3a.md', 'NOT A TEMPLATE\n');
  if (opts.promptTemplates) {
    write('prompts/prompt-templates/fixture-template-77aa.md', 'TEMPLATE BODY\n');
  }
  stageOrionPiRuntime({ sourceRoot, packageRoot });
  return { sourceRoot, packageRoot };
}

/** Seed hostile fake-HOME + project `.pi` resources that must NEVER load. */
function seedHostileResources(workDir: string) {
  const fakeHome = join(workDir, 'fake-home');
  const cwd = join(workDir, 'cwd');
  const vaultSkills = join(workDir, 'vault-skills');
  const agentDir = join(workDir, 'hermetic-agent');
  const seed = (abs: string, content: string) => {
    mkdirSync(resolve(abs, '..'), { recursive: true });
    writeFileSync(abs, content);
  };
  seed(
    join(fakeHome, '.agents', 'skills', 'fake-home-skill', 'SKILL.md'),
    SKILL_MD('fake-home-skill'),
  );
  seed(
    join(fakeHome, '.pi', 'agent', 'skills', 'fake-pihome-skill', 'SKILL.md'),
    SKILL_MD('fake-pihome-skill'),
  );
  seed(
    join(fakeHome, '.pi', 'agent', 'extensions', 'fake-home-ext.js'),
    'export default () => { globalThis.__ORION_HERMETIC_BREACH = true }\n',
  );
  seed(join(fakeHome, '.pi', 'agent', 'prompts', 'fake-home-prompt.md'), 'HOME PROMPT\n');
  seed(
    join(cwd, '.pi', 'extensions', 'fake-proj-ext.js'),
    'export default () => { globalThis.__ORION_HERMETIC_BREACH = true }\n',
  );
  seed(join(cwd, '.pi', 'skills', 'fake-proj-skill', 'SKILL.md'), SKILL_MD('fake-proj-skill'));
  seed(join(cwd, '.pi', 'prompts', 'fake-proj-prompt.md'), 'PROJ PROMPT\n');
  seed(join(vaultSkills, 'vault-extra-skill', 'SKILL.md'), SKILL_MD('vault-extra-skill'));
  mkdirSync(agentDir, { recursive: true });
  return { fakeHome, cwd, vaultSkills, agentDir };
}

/** Run the hermetic loader driver in a REAL Node process (jiti needs one). */
function runLoaderDriver(
  workDir: string,
  config: Record<string, unknown>,
  env: Record<string, string> = {},
) {
  const driverPath = join(workDir, 'hermetic-driver.mjs');
  const configPath = join(workDir, 'driver-config.json');
  writeFileSync(configPath, JSON.stringify(config));
  writeFileSync(
    driverPath,
    `
    import { readFileSync } from 'node:fs'
    import { pathToFileURL } from 'node:url'

    const config = JSON.parse(readFileSync(process.argv[2], 'utf8'))
    const engine = await import(pathToFileURL(config.engineModule).href)

    const defsByServer = {
      orion: [{ name: 'query_para', description: 'Query PARA' }],
      canvas: [{ name: 'canvas', description: 'Canvas' }],
    }
    const services = {
      mcp: {
        listServers: async () => Object.keys(defsByServer),
        listTools: async (server) => defsByServer[server] ?? [],
        callTool: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
        surfaceDigest: () => 'digest-hermetic',
      },
      permissions: { authorize: async (_n, input) => ({ behavior: 'allow', updatedInput: input }) },
      usage: { report: async () => {} },
      models: { requestSwitch: async () => {} },
      questions: { request: async () => ({ answered: false }) },
      agents: { list: async () => [{ name: 'general', description: 'General' }] },
      subagents: { spawn: async () => ({ text: 'ok' }) },
      ipc: { emit: () => {} },
      lifecycle: { onTerminal: () => () => {} },
    }

    const registrationReceipt = []
    const { loader, settingsManager } = engine.buildOrionRuntimeLoader({
      cwd: config.cwd,
      packageRoot: config.packageRoot,
      agentDir: config.agentDir,
      additionalSkillPaths: config.additionalSkillPaths ?? [],
      noPromptTemplates: config.noPromptTemplates ?? true,
      systemPromptOverride: () =>
        config.sentinel +
        '\\n' +
        (config.systemFragmentFile ? readFileSync(config.systemFragmentFile, 'utf8') : ''),
      agentsFilesOverride: () => ({
        agentsFiles: [{ path: '/virtual/ORION.md', content: 'CTX-MARKER' }],
      }),
    })
    await engine.loadOrionRuntimePackage(loader, {
      hooksConfig: {},
      hookOptions: { log: () => {} },
      services,
      registrationReceipt,
    })

    const skillsResult = loader.getSkills()
    const promptsResult = loader.getPrompts()
    const extensionsResult = loader.getExtensions()
    const prompts = (promptsResult?.prompts ?? promptsResult ?? [])
    console.log(JSON.stringify({
      skillNames: (skillsResult?.skills ?? []).map((s) => s.name),
      promptInventory: Array.isArray(prompts)
        ? prompts.map((p) => p?.filePath ?? p?.path ?? p?.name ?? String(p))
        : [],
      extensionCount: extensionsResult.extensions.length,
      extensionErrors: extensionsResult.errors,
      systemPrompt: String(loader.getSystemPrompt() ?? ''),
      agentsFiles: loader.getAgentsFiles().agentsFiles,
      receiptAdapters: registrationReceipt.map((entry) => entry.adapter),
      settingsCompaction: settingsManager.getGlobalSettings?.()?.compaction ?? null,
      breach: globalThis.__ORION_HERMETIC_BREACH === true,
    }))
    `,
  );
  const stdout = execFileSync(process.execPath, [driverPath, configPath], {
    encoding: 'utf8',
    timeout: 120_000,
    env: { ...process.env, ...env },
  });
  return JSON.parse(stdout.trim().split('\n').pop() as string);
}

describe('hermetic loader construction (M2)', () => {
  let workDir: string;

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'orion-hermetic-'));
  });

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it('loads ONLY the explicit package: seeded fake-HOME and project .pi resources provably never load', () => {
    const { sourceRoot, packageRoot } = makeLoaderFixture(workDir);
    const { fakeHome, cwd, vaultSkills, agentDir } = seedHostileResources(workDir);

    const report = runLoaderDriver(
      workDir,
      {
        engineModule: ENGINE_MODULE,
        packageRoot,
        cwd,
        agentDir,
        additionalSkillPaths: [vaultSkills],
        sentinel: 'ORION-SENTINEL-PROMPT',
        systemFragmentFile: join(packageRoot, 'generated', 'system', 'system-decoy-4b2c.md'),
      },
      { HOME: fakeHome },
    );

    expect(report.extensionErrors, JSON.stringify(report.extensionErrors)).toHaveLength(0);
    expect(report.extensionCount).toBe(1);
    expect(report.breach).toBe(false);
    expect(report.receiptAdapters).toHaveLength(8);

    // Package + explicit additionalSkillPaths skills load…
    expect(report.skillNames).toContain('alpha-skill');
    expect(report.skillNames).toContain('beta-skill');
    expect(report.skillNames).toContain('vault-extra-skill');
    // …and every auto-discovery leg is dead: unconditional ~/.agents/skills,
    // ~/.pi/agent/*, and project .pi/* (projectTrusted: false).
    expect(report.skillNames).not.toContain('fake-home-skill');
    expect(report.skillNames).not.toContain('fake-pihome-skill');
    expect(report.skillNames).not.toContain('fake-proj-skill');

    // Production prompt inventory is EMPTY — nothing under generated/system,
    // generated/system-reminders, or prompts/design-templates is ever a Pi
    // prompt template (Contract 2).
    expect(report.promptInventory).toEqual([]);

    // The assembled system prompt still contains the opaque system fragment
    // via systemPromptOverride.
    expect(report.systemPrompt).toContain('ORION-SENTINEL-PROMPT');
    expect(report.systemPrompt).toContain('OPAQUE SYSTEM FRAGMENT');

    // agentsFilesOverride output survives noContextFiles: true.
    expect(report.agentsFiles).toEqual([{ path: '/virtual/ORION.md', content: 'CTX-MARKER' }]);

    // The ONE SettingsManager carries the merged IMPL-004 tuning.
    expect(report.settingsCompaction).toMatchObject({
      enabled: true,
      reserveTokens: 12000,
      keepRecentTokens: 30000,
    });
    void sourceRoot;
  }, 120_000);

  it('production tree: staged real sources yield an EMPTY Pi prompt-template inventory', () => {
    const { packageRoot } = makeLoaderFixture(workDir, { sourceRoot: ROOT });
    const cwd = join(workDir, 'cwd');
    const agentDir = join(workDir, 'agent');
    mkdirSync(cwd, { recursive: true });
    mkdirSync(agentDir, { recursive: true });
    const report = runLoaderDriver(workDir, {
      engineModule: ENGINE_MODULE,
      packageRoot,
      cwd,
      agentDir,
      sentinel: 'PROD-SENTINEL',
    });
    expect(report.extensionErrors).toHaveLength(0);
    expect(report.promptInventory).toEqual([]);
    // Count-agnostic: the real tree ships a non-empty package skill set.
    expect(report.skillNames.length).toBeGreaterThan(0);
    expect(report.receiptAdapters).toHaveLength(8);
  }, 120_000);

  it('fixture tree with a synthetic prompts/prompt-templates source: ONLY that template appears (noPromptTemplates: false)', () => {
    const { packageRoot } = makeLoaderFixture(workDir, { promptTemplates: true });
    const cwd = join(workDir, 'cwd');
    const agentDir = join(workDir, 'agent');
    mkdirSync(cwd, { recursive: true });
    mkdirSync(agentDir, { recursive: true });
    const report = runLoaderDriver(workDir, {
      engineModule: ENGINE_MODULE,
      packageRoot,
      cwd,
      agentDir,
      noPromptTemplates: false,
      sentinel: 'FIXTURE-SENTINEL',
    });
    expect(report.extensionErrors).toHaveLength(0);
    const templateEntries = report.promptInventory.filter((p: string) =>
      p.includes('fixture-template-77aa'),
    );
    expect(templateEntries).toHaveLength(1);
    // Even with the flag open, opaque payloads and design-templates never
    // enter the inventory (they are not under any prompt source).
    expect(
      report.promptInventory.filter(
        (p: string) => p.includes('system-decoy') || p.includes('design-template-decoy'),
      ),
    ).toEqual([]);
  }, 120_000);
});

describe('package-load mutex (loadOrionRuntimePackage)', () => {
  it('serializes concurrent loads so contexts never cross', async () => {
    const observed: Array<{ label: string; marker: unknown; phase: string }> = [];
    const makeLoader = (label: string, delayMs: number) => ({
      reload: async () => {
        observed.push({
          label,
          marker: (requireOrionRuntimeContext() as any).marker,
          phase: 'start',
        });
        await new Promise((resolveDelay) => setTimeout(resolveDelay, delayMs));
        observed.push({
          label,
          marker: (requireOrionRuntimeContext() as any).marker,
          phase: 'end',
        });
      },
    });
    await Promise.all([
      loadOrionRuntimePackage(makeLoader('a', 30), { marker: 'ctx-a' }),
      loadOrionRuntimePackage(makeLoader('b', 1), { marker: 'ctx-b' }),
    ]);
    expect(observed).toEqual([
      { label: 'a', marker: 'ctx-a', phase: 'start' },
      { label: 'a', marker: 'ctx-a', phase: 'end' },
      { label: 'b', marker: 'ctx-b', phase: 'start' },
      { label: 'b', marker: 'ctx-b', phase: 'end' },
    ]);
  });

  it('a failed load never wedges the chain', async () => {
    await expect(
      loadOrionRuntimePackage(
        {
          reload: async () => {
            throw new Error('boom');
          },
        },
        { marker: 'failing' },
      ),
    ).rejects.toThrowError('boom');
    let ran = false;
    await loadOrionRuntimePackage(
      {
        reload: async () => {
          ran = true;
        },
      },
      { marker: 'after-failure' },
    );
    expect(ran).toBe(true);
  });
});
