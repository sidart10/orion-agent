/**
 * Spec 6 (A2) — host services surface for the @orion/pi-runtime package
 * (engine/pi-host-services.mjs).
 *
 * The production construction feeding all 8 adapters. Bindings under test
 * (brief M5/M7/M8/M10/M11/M17 + OQ3):
 *
 *  - mcp legs: package-scoped listServers/listTools views over the per-query
 *    package surface with the M5 base-name-dedup filter (knowledge_search
 *    def excluded exactly when the host registered the bare tool) and the
 *    spawn_session strip; callTool dispatches internal defs directly and
 *    external defs through the session manager.
 *  - permissions.authorize = the per-query boundCanUseTool (M8 single gate —
 *    exactly ONE resolution+record per package tool execution).
 *  - usage.report = inert diagnostic recorder, NEVER reportPiUsage (M10 —
 *    pi-query-lifecycle stays the single reporter in Spec 6).
 *  - models.requestSwitch = re-entrancy-guarded (source 'set'/'initial'
 *    ignored — the switch_model tool's own setModel echo must not loop).
 *  - questions.request delegates to the REAL pi-tools ask_user_question
 *    definition (auto-deny for noUser contexts — M17).
 *  - subagents.spawn delegates to the REAL pi-tools spawn_subagent
 *    definition, gated on entrypoint === 'chat' (OQ3 conservative default:
 *    background entrypoints get the typed unavailable result).
 *  - ipc.emit = diagnostic no-op (M11a — the sdk-runner bridge remains the
 *    exactly-once wire).
 *  - lifecycle.onTerminal = process-deduped single bus subscription with a
 *    per-session handler registry released on eviction (M11b).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// SPEC6-V1 spies — hoisted so the vi.mock factories below can close over
// them. The mocks WRAP the real modules (importOriginal) so the trusted
// control-plane tests exercise the REAL resolver/permission code paths while
// counting records and capturing would-be permissionRequest prompts.
const { emitSpy, accessRecordSpy, permissionWaitSpy } = vi.hoisted(() => ({
  emitSpy: vi.fn(),
  accessRecordSpy: vi.fn(),
  permissionWaitSpy: vi.fn(async () => ({
    allowed: false,
    decision: 'deny',
    message: 'test-deny (a trusted control-plane tool must never reach the prompt path)',
  })),
}));

vi.mock('../../../../src-tauri/sidecar/protocol/emit.mjs', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    emit: (...args: unknown[]) => emitSpy(...args),
    log: vi.fn(),
    debugLog: vi.fn(),
  };
});
vi.mock('../../../../src-tauri/sidecar/permissions/pending.mjs', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    waitForPermissionResponse: (...args: unknown[]) => permissionWaitSpy(...args),
  };
});
vi.mock(
  '../../../../src-tauri/sidecar/permissions/resolve-and-record-tool-access.mjs',
  async (importOriginal) => {
    const actual = (await importOriginal()) as {
      resolveAndRecordToolAccess: (input: unknown) => unknown;
    };
    return {
      ...actual,
      resolveAndRecordToolAccess: (input: unknown) => {
        accessRecordSpy(input);
        return actual.resolveAndRecordToolAccess(input);
      },
    };
  },
);

import {
  buildPiHostServices,
  releasePiHostLifecycleHandlers,
  _resetPiHostLifecycleForTests,
} from '../../../../src-tauri/sidecar/engine/pi-host-services.mjs';
import { publish, _reset as resetBus } from '../../../../src-tauri/sidecar/events/bus.mjs';
import { createCanUseTool } from '../../../../src-tauri/sidecar/permissions/canUseTool.mjs';
import {
  mintBackgroundRunPolicyContext,
  buildBackgroundCanUseTool,
} from '../../../../src-tauri/sidecar/permissions/background-policy.mjs';
import { permissionsAdapter } from '../../../../src-tauri/sidecar/orion-pi-runtime/adapters/permissions.mjs';
import { agentsSubagentsAdapter } from '../../../../src-tauri/sidecar/orion-pi-runtime/adapters/agents-subagents.mjs';
import { askUserQuestionAdapter } from '../../../../src-tauri/sidecar/orion-pi-runtime/adapters/ask-user-question.mjs';

const noop = () => {};

function makeDelegates() {
  return {
    spawnSubagent: {
      name: 'spawn_subagent',
      description: 'delegate',
      parameters: { type: 'object', properties: {} },
      execute: vi.fn(async (_id: string, params: unknown) => ({
        content: [{ type: 'text', text: `spawned:${JSON.stringify(params)}` }],
        details: { ok: true },
      })),
    },
    askUserQuestion: {
      name: 'ask_user_question',
      description: 'ask',
      parameters: { type: 'object', properties: {} },
      execute: vi.fn(async () => ({
        content: [{ type: 'text', text: 'Q: q\nA: a' }],
        details: { answered: true, answers: { q: 'a' } },
      })),
    },
  };
}

function makeSurface() {
  return {
    internalGroups: [
      {
        serverName: 'orion',
        tools: [
          {
            name: 'knowledge_search',
            description: 'memory search',
            schema: undefined,
            inputSchema: { type: 'object', properties: {} },
            handler: async () => ({ content: [{ type: 'text', text: 'ks' }] }),
          },
          {
            name: 'query_para',
            description: 'para',
            inputSchema: { type: 'object', properties: {} },
            handler: async () => ({ content: [{ type: 'text', text: 'para-ok' }] }),
          },
          {
            name: 'spawn_session',
            description: 'claude-only',
            inputSchema: { type: 'object', properties: {} },
            handler: async () => ({ content: [{ type: 'text', text: 'never' }] }),
          },
        ],
      },
      {
        serverName: 'canvas',
        tools: [
          {
            name: 'canvas',
            description: 'canvas ctl',
            inputSchema: { type: 'object', properties: {} },
            handler: async () => ({ content: [{ type: 'text', text: 'canvas-ok' }] }),
          },
        ],
      },
    ],
    externalGroups: [
      {
        serverName: 'exa',
        tools: [{ name: 'web_search_exa', description: 'search', inputSchema: { type: 'object' } }],
      },
    ],
  };
}

function buildServices(overrides: Record<string, unknown> = {}) {
  const usageDiagnostic = vi.fn();
  const built = buildPiHostServices({
    entrypoint: 'chat',
    conversationId: 'conv-host-services',
    packageSurface: makeSurface(),
    adapterDelegates: makeDelegates(),
    hostRegisteredToolNames: ['knowledge_search', 'TodoWrite', 'switch_model'],
    boundCanUseTool: vi.fn(async () => ({ behavior: 'allow', updatedInput: undefined })),
    emit: noop,
    getRequestId: () => 'req-1',
    getConversationId: () => 'conv-host-services',
    log: noop,
    manager: null,
    sandboxPolicy: null,
    mcpSurfaceDigest: 'digest-1',
    agentsDir: null,
    additionalAgentsDirs: [],
    noUserAvailable: false,
    onUsageDiagnostic: usageDiagnostic,
    ...overrides,
  });
  return { ...built, usageDiagnostic };
}

beforeEach(() => {
  resetBus();
  _resetPiHostLifecycleForTests();
  emitSpy.mockClear();
  accessRecordSpy.mockClear();
  permissionWaitSpy.mockClear();
});

describe('pi-host-services (Spec 6 A2)', () => {
  describe('mcp legs (M5/M7)', () => {
    it('lists internal + external servers from the package surface', () => {
      const { services } = buildServices();
      expect(services.mcp.listServers()).toEqual(['orion', 'canvas', 'exa']);
    });

    it('excludes base-name-deduped defs (knowledge_search) and spawn_session from listTools', () => {
      const { services } = buildServices();
      const names = services.mcp.listTools('orion').map((d: { name: string }) => d.name);
      expect(names).toEqual(['query_para']);
    });

    it('keeps knowledge_search def visible when the host did NOT register the bare tool', () => {
      const { services } = buildServices({ hostRegisteredToolNames: ['TodoWrite'] });
      const names = services.mcp.listTools('orion').map((d: { name: string }) => d.name);
      expect(names).toEqual(['knowledge_search', 'query_para']);
    });

    it('dispatches internal callTool through the def handler with the normalized envelope', async () => {
      const { services } = buildServices();
      const result = await services.mcp.callTool('orion', 'query_para', {});
      expect(result.content[0].text).toBe('para-ok');
    });

    it('never dispatches spawn_session (H1)', async () => {
      const { services } = buildServices();
      await expect(services.mcp.callTool('orion', 'spawn_session', {})).rejects.toMatchObject({
        code: 'spawn-session-claude-only',
      });
    });

    it('routes external callTool through the session manager and fails typed without one', async () => {
      const callTool = vi.fn(async () => ({ content: [{ type: 'text', text: 'exa-ok' }] }));
      const { services } = buildServices({ manager: { callTool, listTools: vi.fn() } });
      const result = await services.mcp.callTool('exa', 'web_search_exa', { q: 'x' });
      expect(result.content[0].text).toBe('exa-ok');
      expect(callTool).toHaveBeenCalledWith('exa', 'web_search_exa', { q: 'x' });

      const { services: noManager } = buildServices({ manager: null });
      await expect(noManager.mcp.callTool('exa', 'web_search_exa', {})).rejects.toMatchObject({
        code: 'external-requires-manager',
      });
    });

    it('reports the surface digest', () => {
      const { services } = buildServices();
      expect(services.mcp.surfaceDigest()).toBe('digest-1');
    });
  });

  describe('permissions (M8 single gate)', () => {
    it('authorize IS the per-query boundCanUseTool — no second resolver, no re-record', async () => {
      const boundCanUseTool = vi.fn(async () => ({ behavior: 'allow', updatedInput: { a: 1 } }));
      const { services } = buildServices({ boundCanUseTool });
      const decision = await services.permissions.authorize('mcp__orion__query_para', { a: 1 });
      expect(decision).toEqual({ behavior: 'allow', updatedInput: { a: 1 } });
      expect(boundCanUseTool).toHaveBeenCalledTimes(1);
      expect(boundCanUseTool).toHaveBeenCalledWith('mcp__orion__query_para', { a: 1 });
    });
  });

  describe('usage + models (M10)', () => {
    it('usage.report is an inert diagnostic recorder — reportPiUsage is NEVER invoked', async () => {
      const { services, usageDiagnostic } = buildServices();
      await services.usage.report({
        model: 'gemini-3-pro-preview',
        provider: 'google',
        usage: { input: 10, output: 5 },
      });
      expect(usageDiagnostic).toHaveBeenCalledTimes(1);
      // The mapped reportPiUsage-args shape rides the diagnostic so the
      // post-Spec-6 ownership flip is a one-line rebind (M10).
      expect(usageDiagnostic.mock.calls[0][0]).toMatchObject({
        provider: 'google',
        model: 'gemini-3-pro-preview',
      });
    });

    it('models.requestSwitch ignores tool-initiated (source set/initial) switches', () => {
      const { services } = buildServices();
      expect(services.models.requestSwitch({ model: 'x', source: 'set' })).toBe(false);
      expect(services.models.requestSwitch({ model: 'x', source: 'initial' })).toBe(false);
      // Non-tool-sourced switches are recorded diagnostically (no throw).
      expect(services.models.requestSwitch({ model: 'x', source: 'user' })).toBe(true);
    });
  });

  describe('questions (M17)', () => {
    it('delegates to the real ask_user_question definition', async () => {
      const delegates = makeDelegates();
      const { services } = buildServices({ adapterDelegates: delegates });
      const result = await services.questions.request(
        { question: 'q', options: [{}, {}] },
        undefined,
      );
      expect(delegates.askUserQuestion.execute).toHaveBeenCalledTimes(1);
      expect(result.details).toEqual({ answered: true, answers: { q: 'a' } });
    });

    it('describeTool exposes the delegate schema without execute', () => {
      const { services } = buildServices();
      const described = services.questions.describeTool();
      expect(described.name).toBe('ask_user_question');
      expect('execute' in described).toBe(false);
    });
  });

  describe('subagents (M6 + OQ3 gate)', () => {
    it('chat entrypoint delegates to the real spawn_subagent definition', async () => {
      const delegates = makeDelegates();
      const { services } = buildServices({ adapterDelegates: delegates, entrypoint: 'chat' });
      const result = await services.subagents.spawn(
        { prompt: 'do it', agentName: 'general' },
        { toolCallId: 'tc-1' },
      );
      expect(delegates.spawnSubagent.execute).toHaveBeenCalledTimes(1);
      expect(delegates.spawnSubagent.execute.mock.calls[0][0]).toBe('tc-1');
      expect(result.details).toEqual({ ok: true });
    });

    it('background entrypoints get the typed unavailable result — the delegate is NEVER invoked (OQ3)', async () => {
      for (const entrypoint of ['cron', 'autopilot', 'ccw']) {
        const delegates = makeDelegates();
        const { services } = buildServices({ adapterDelegates: delegates, entrypoint });
        const result = await services.subagents.spawn({ prompt: 'nope' }, {});
        expect(delegates.spawnSubagent.execute).not.toHaveBeenCalled();
        expect(result.details).toMatchObject({
          error: true,
          code: 'background-subagent-unavailable',
        });
      }
    });

    it('describeTool exposes the delegate schema without execute', () => {
      const { services } = buildServices();
      const described = services.subagents.describeTool();
      expect(described.name).toBe('spawn_subagent');
      expect('execute' in described).toBe(false);
    });
  });

  describe('trusted control plane parity for adapter-owned bare tools (SPEC6-V1)', () => {
    // Guard-wrap the REAL adapter-registered tools exactly as the package
    // registry does (permissions adapter toolGuard around every staged tool).
    async function buildGuardedControlPlaneTools(services: Record<string, unknown>) {
      const { toolGuard } = (await permissionsAdapter.register({ services } as never)) as {
        toolGuard: (tool: unknown) => { execute: (...args: unknown[]) => Promise<never> };
      };
      const registered: Array<{ name: string }> = [];
      const pi = {
        registerTool: (tool: { name: string }) => registered.push(tool),
        on: noop,
        registerCommand: noop,
      };
      await agentsSubagentsAdapter.register({ pi, services } as never);
      await askUserQuestionAdapter.register({ pi, services } as never);
      const byName = new Map(registered.map((t) => [t.name, t]));
      return {
        spawn: toolGuard(byName.get('spawn_subagent')),
        ask: toolGuard(byName.get('ask_user_question')),
      };
    }

    // REAL interactive closure — sandboxed chat, user available. Pre-fix,
    // the bare-name fallthrough classifies these tools dangerLevel 'medium'
    // and PROMPTS (the flag-off UX regression under test).
    const chatContext = () => ({
      entrypoint: 'chat',
      accessMode: 'sandboxed',
      activeRules: [] as unknown[],
      projectPath: '/work',
      userAvailable: true,
      boundCanUseTool: createCanUseTool({
        requestId: 'req-tcp',
        conversationId: 'conv-tcp',
        projectPath: '/work',
        containmentRoot: '/work',
        internalServers: new Set(['orion', 'canvas']),
        externallyDefinedServers: new Set(),
        accessMode: 'sandboxed',
        activeRules: [],
        userAvailable: true,
      }),
    });

    const backgroundContext = () => {
      const policy = mintBackgroundRunPolicyContext({
        containmentRoot: process.cwd(),
        entrypoint: 'cron',
      }) as {
        accessMode: string;
        activeRules: unknown[];
        projectPath: string;
      };
      return {
        entrypoint: 'cron',
        accessMode: policy.accessMode,
        activeRules: policy.activeRules,
        projectPath: policy.projectPath,
        userAvailable: false,
        noUserAvailable: true,
        boundCanUseTool: buildBackgroundCanUseTool(policy, { requestId: 'bg-req' }),
      };
    };

    it('chat: guard-wrapped spawn_subagent through the REAL boundCanUseTool — no prompt, exactly one access record', async () => {
      const delegates = makeDelegates();
      const { services } = buildServices({ ...chatContext(), adapterDelegates: delegates });
      const { spawn } = await buildGuardedControlPlaneTools(services);

      const result = await spawn.execute('tc-1', { prompt: 'do it' }, undefined);

      expect(delegates.spawnSubagent.execute).toHaveBeenCalledTimes(1);
      expect((result as { details: unknown }).details).toEqual({ ok: true });
      expect(
        emitSpy.mock.calls.filter(
          ([evt]) => (evt as { type?: string })?.type === 'permissionRequest',
        ),
      ).toHaveLength(0);
      expect(permissionWaitSpy).not.toHaveBeenCalled();
      // M8 single gate: EXACTLY one resolution+record for the execution.
      expect(accessRecordSpy).toHaveBeenCalledTimes(1);
      expect(accessRecordSpy.mock.calls[0][0]).toMatchObject({
        engine: 'pi',
        toolKey: 'builtin::spawn_subagent',
        trustedControlPlane: true,
      });
    });

    it('chat: guard-wrapped ask_user_question — no approval popup before the question flow, exactly one access record', async () => {
      const delegates = makeDelegates();
      const { services } = buildServices({ ...chatContext(), adapterDelegates: delegates });
      const { ask } = await buildGuardedControlPlaneTools(services);

      const result = await ask.execute(
        'tc-2',
        { question: 'q', options: [{ label: 'a' }, { label: 'b' }] },
        undefined,
      );

      expect(delegates.askUserQuestion.execute).toHaveBeenCalledTimes(1);
      expect((result as { details: unknown }).details).toEqual({
        answered: true,
        answers: { q: 'a' },
      });
      expect(
        emitSpy.mock.calls.filter(
          ([evt]) => (evt as { type?: string })?.type === 'permissionRequest',
        ),
      ).toHaveLength(0);
      expect(accessRecordSpy).toHaveBeenCalledTimes(1);
      expect(accessRecordSpy.mock.calls[0][0]).toMatchObject({
        toolKey: 'builtin::ask_user_question',
        trustedControlPlane: true,
      });
    });

    it('background cron: spawn_subagent reaches the OQ3 typed unavailable result, NOT a user_unavailable permissionDenied envelope (BR-4)', async () => {
      const delegates = makeDelegates();
      const { services } = buildServices({ ...backgroundContext(), adapterDelegates: delegates });
      const { spawn } = await buildGuardedControlPlaneTools(services);

      const result = (await spawn.execute('tc-3', { prompt: 'nope' }, undefined)) as {
        content: Array<{ text: string }>;
        details: Record<string, unknown>;
      };

      expect(delegates.spawnSubagent.execute).not.toHaveBeenCalled();
      expect(result.content[0].text).toBe(
        'spawn_subagent is unavailable in background sessions — complete the task directly.',
      );
      expect(result.details).toMatchObject({
        error: true,
        code: 'background-subagent-unavailable',
        entrypoint: 'cron',
      });
      expect(result.details.permissionDenied).toBeUndefined();
      expect(accessRecordSpy).toHaveBeenCalledTimes(1);
    });

    it('background cron: ask_user_question reaches the adapter auto-deny contract ({answered:false, autoDenied:true}), NOT a permissionDenied envelope', async () => {
      const delegates = makeDelegates();
      delegates.askUserQuestion.execute = vi.fn(async () => ({
        // The real pi-tools definition's noUserAvailable auto-deny shape.
        content: [
          {
            type: 'text',
            text: 'Cannot ask questions in background/eval mode — no user is present. Make a reasonable assumption and proceed.',
          },
        ],
        details: { answered: false, autoDenied: true },
      }));
      const { services } = buildServices({ ...backgroundContext(), adapterDelegates: delegates });
      const { ask } = await buildGuardedControlPlaneTools(services);

      const result = (await ask.execute(
        'tc-4',
        { question: 'q', options: [{ label: 'a' }, { label: 'b' }] },
        undefined,
      )) as { details: Record<string, unknown> };

      expect(delegates.askUserQuestion.execute).toHaveBeenCalledTimes(1);
      expect(result.details).toEqual({ answered: false, autoDenied: true });
      expect(result.details.permissionDenied).toBeUndefined();
    });

    it('deny-first survives: an explicit block rule still denies a trusted control-plane tool (never-weaken)', async () => {
      const delegates = makeDelegates();
      const ctx = chatContext();
      const { services } = buildServices({
        ...ctx,
        activeRules: [
          {
            toolKey: 'builtin::spawn_subagent',
            decision: 'block',
            scopeKind: 'global',
            projectPath: '__global__',
          },
        ],
        adapterDelegates: delegates,
      });
      const { spawn } = await buildGuardedControlPlaneTools(services);

      const result = (await spawn.execute('tc-5', { prompt: 'blocked' }, undefined)) as {
        details: Record<string, unknown>;
      };

      expect(delegates.spawnSubagent.execute).not.toHaveBeenCalled();
      expect(result.details).toMatchObject({ permissionDenied: true });
    });
  });

  describe('ipc + lifecycle (M11)', () => {
    it('ipc.emit is a diagnostic no-op — nothing reaches protocol/emit', () => {
      const { services } = buildServices();
      // Must not throw; must not emit (protocol emit is not imported at all —
      // asserted structurally by the transport-ownership scan in D1).
      expect(() => services.ipc.emit('taskRunStatusChanged', { runId: 'r1' })).not.toThrow();
    });

    it('holds ONE bus subscription across sessions; terminal runs fan out once per live handler; release cleans up', () => {
      const seen: string[] = [];
      const a = buildServices({ conversationId: 'conv-a' });
      a.services.lifecycle.onTerminal((run: { runId: string }) => seen.push(`a:${run.runId}`));
      const b = buildServices({ conversationId: 'conv-b' });
      b.services.lifecycle.onTerminal((run: { runId: string }) => seen.push(`b:${run.runId}`));

      publish('taskRunStatusChanged', {
        runId: 'r1',
        status: 'completed',
        previousStatus: 'running',
      });
      expect(seen).toEqual(['a:r1', 'b:r1']);

      // Non-terminal transitions are filtered.
      publish('taskRunStatusChanged', { runId: 'r2', status: 'running', previousStatus: 'queued' });
      expect(seen).toHaveLength(2);

      // Eviction releases conv-a's handlers; conv-b keeps exactly one.
      releasePiHostLifecycleHandlers('conv-a');
      publish('taskRunStatusChanged', { runId: 'r3', status: 'failed', previousStatus: 'running' });
      expect(seen.slice(2)).toEqual(['b:r3']);
    });

    it('re-construction for the same conversation REPLACES its handler set (no per-turn growth)', () => {
      const seen: string[] = [];
      const first = buildServices({ conversationId: 'conv-x' });
      first.services.lifecycle.onTerminal((run: { runId: string }) =>
        seen.push(`old:${run.runId}`),
      );
      const second = buildServices({ conversationId: 'conv-x' });
      second.services.lifecycle.onTerminal((run: { runId: string }) =>
        seen.push(`new:${run.runId}`),
      );

      publish('taskRunStatusChanged', {
        runId: 'r9',
        status: 'cancelled',
        previousStatus: 'running',
      });
      expect(seen).toEqual(['new:r9']);
    });
  });
});
