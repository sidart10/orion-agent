/**
 * Pi Query Lifecycle — error event shape (ISS-20260424-001 Tier 1)
 *
 * Tests that the empty-response error event emitted by runPiAgentQuery carries
 * the upstream Pi provider error fields expected by the Rust SidecarEvent::Error
 * contract (upstreamErrorMessage / upstreamErrorCode / provider / model).
 *
 * Sibling spec `pi-query-lifecycle-task-run.spec.ts` covers task_run persistence;
 * this file narrowly targets the error-payload shape so a future refactor that
 * breaks the field naming is caught immediately.
 */

import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => {
  const mockPiAgentQuery = vi.fn();
  const mockReportPiUsage = vi.fn().mockResolvedValue(undefined);
  const mockCreateRun = vi.fn();
  const mockUpdateStatus = vi.fn();
  const mockSetSessionId = vi.fn();
  const mockCompleteRun = vi.fn();
  const mockScheduleMemoryEnrichment = vi.fn();
  const mockRecordPiCompletedTurn = vi.fn().mockReturnValue('recorded');
  return {
    mockPiAgentQuery,
    mockReportPiUsage,
    mockCreateRun,
    mockUpdateStatus,
    mockSetSessionId,
    mockCompleteRun,
    mockScheduleMemoryEnrichment,
    mockRecordPiCompletedTurn,
  };
});

vi.mock('../../../../src-tauri/sidecar/engine/pi-session.mjs', () => ({
  piAgentQuery: mocks.mockPiAgentQuery,
}));

vi.mock('../../../../src-tauri/sidecar/tasks/runs.mjs', () => ({
  createRun: mocks.mockCreateRun,
  updateStatus: mocks.mockUpdateStatus,
  setSessionId: mocks.mockSetSessionId,
  completeRun: mocks.mockCompleteRun,
}));

vi.mock('../../../../src-tauri/sidecar/usage-reporter.mjs', () => ({
  reportPiUsage: mocks.mockReportPiUsage,
}));

vi.mock('../../../../src-tauri/sidecar/protocol/emit.mjs', () => ({
  log: vi.fn(),
  emit: vi.fn(),
}));

// pi-session-manager.mjs transitively imports @earendil-works/pi-coding-agent →
// pi-tui → stdin-buffer (EventEmitter), which fails to load under jsdom. We
// only need rollbackLastFailedTurn here, so stub the whole module.
vi.mock('../../../../src-tauri/sidecar/engine/pi-session-manager.mjs', () => ({
  rollbackLastFailedTurn: vi.fn(),
  buildCrossEngineContext: vi.fn((turns: unknown[]) => JSON.stringify(turns)),
}));

// pi-events.mjs imports tasks/message-log.mjs which is irrelevant for these
// lifecycle-event-shape tests. Stub the only export we touch.
vi.mock('../../../../src-tauri/sidecar/engine/pi-events.mjs', () => ({
  clearTaskRunAccumulator: vi.fn(),
}));
vi.mock('../../../../src-tauri/sidecar/query/memory-enrichment.mjs', () => ({
  scheduleMemoryEnrichment: (...a: unknown[]) =>
    mocks.mockScheduleMemoryEnrichment(...(a as [])),
}));

vi.mock('../../../../src-tauri/sidecar/query/conversation-context.mjs', () => ({
  recordPiCompletedTurn: (...args: unknown[]) =>
    mocks.mockRecordPiCompletedTurn(...args),
}));

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function projectSwitchOperationKey(conversationId: string, expectedRuntimeSessionId: string): string {
  return sha256(JSON.stringify({
    schema: 'orion.pi-project-switch.operation-key',
    version: 1,
    conversationId,
    expectedRuntimeSessionId,
  }));
}

import { runPiAgentQuery } from '../../../../src-tauri/sidecar/engine/pi-query-lifecycle.mjs';
import { PiOAuthError } from '../../../../src-tauri/sidecar/engine/pi-errors.mjs';

const RUN_POLICY_CONTEXT = Object.freeze({ policyIdentity: 'policy-ctx-1' });

// Full param type lives in JSDoc only; loose any at call sites keeps the spec
// decoupled from JSDoc churn.
function baseParams(overrides: Record<string, unknown> = {}): any {
  return {
    route: { provider: 'google', modelId: 'gemini-3.1-pro-preview' },
    prompt: 'hello',
    emit: vi.fn(),
    id: 'req_test_err_001',
    options: { conversationId: 'conv_test_err_001' },
    runPolicyContext: RUN_POLICY_CONTEXT,
    securityFingerprint: 'security-fingerprint-1',
    startTime: performance.now(),
    setActiveQuery: vi.fn(),
    deleteActiveQuery: vi.fn(),
    generateTitle: vi.fn().mockResolvedValue(undefined),
    checkBalanceWarning: vi.fn(),
    getTurnCount: vi.fn().mockReturnValue(1),
    getAndIncrementTurn: vi.fn(),
    langfuseDeps: { enabled: false, startObservation: null },
    ...overrides,
  };
}

const emptyTextResult = {
  text: '',
  thinking: '',
  cancelled: false,
  usage: { inputTokens: 0, outputTokens: 0 },
  cost: { totalUsd: 0 },
  piStopReason: 'error',
};

describe('runPiAgentQuery — error event shape (ISS-20260424-001 Tier 1)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('forwards the exact immutable policy context into piAgentQuery', async () => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      ...emptyTextResult,
      text: 'ok',
      piStopReason: 'stop',
    });
    await runPiAgentQuery(baseParams());
    expect(mocks.mockPiAgentQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        runPolicyContext: RUN_POLICY_CONTEXT,
        securityFingerprint: 'security-fingerprint-1',
      }),
    );
  });

  it('empty-response + upstream errorMessage → error event carries all four camelCase fields', async () => {
    const upstreamErr =
      'Invalid JSON payload received. Unknown name "$ref" at \'tools[0].function_declarations[3].parameters\'';
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      ...emptyTextResult,
      errorMessage: upstreamErr,
      errorCode: 'PROVIDER_ERROR',
    });

    const emit = vi.fn();
    await runPiAgentQuery(baseParams({ emit }));

    // Find the error event emitted on the empty-result path.
    const errorCalls = emit.mock.calls
      .map((c: unknown[]) => c[0] as any)
      .filter((e: any) => e?.type === 'error');

    expect(errorCalls).toHaveLength(1);
    const errEvt = errorCalls[0];

    expect(errEvt.code).toBe('PROVIDER_ERROR');
    expect(errEvt.recoverable).toBe(true);
    expect(typeof errEvt.message).toBe('string');
    expect(errEvt.message).toContain(upstreamErr);

    // Four new camelCase fields — match the Rust SidecarEvent::Error serde contract.
    expect(errEvt.upstreamErrorMessage).toBe(upstreamErr);
    expect(errEvt.upstreamErrorCode).toBe('PROVIDER_ERROR');
    expect(errEvt.provider).toBe('google');
    expect(errEvt.model).toBe('gemini-3.1-pro-preview');
  });

  it('Task 9: a thrown typed auth error surfaces a provider-aware message; `diagnostic` stays a struct (never a string)', async () => {
    // A credential-shaped raw message must be scrubbed AND replaced by the
    // friendly provider-aware diagnostic (surfaced as the string `message`).
    mocks.mockPiAgentQuery.mockRejectedValueOnce(
      new PiOAuthError('token exchange rejected: Bearer abc.def.ghi'),
    );

    const emit = vi.fn();
    await runPiAgentQuery(baseParams({ emit }));

    const errorCalls = emit.mock.calls
      .map((c: unknown[]) => c[0] as any)
      .filter((e: any) => e?.type === 'error');
    expect(errorCalls).toHaveLength(1);
    const errEvt = errorCalls[0];

    expect(errEvt.code).toBe('PI_OAUTH_FAILURE');
    // Provider-aware, scrubbed diagnostic in the STRING `message` field.
    expect(errEvt.message).toContain('google'); // route.provider
    expect(errEvt.message.toLowerCase()).toContain('reconnect');
    expect(errEvt.message).not.toContain('abc.def.ghi');
    // WIRE CONTRACT (regression guard): Rust deserializes `diagnostic` as
    // Option<ToolSurfaceDiagnostic> (a STRUCT). It must be an object or absent —
    // NEVER a string, or SidecarEvent::Error fails to parse and manager.rs drops
    // the entire error event (the turn would hang with no error surfaced).
    expect(typeof errEvt.diagnostic).not.toBe('string');
  });

  it('empty-response without upstream errorMessage → falls back to EMPTY_QUERY_RESULT code but keeps provider/model', async () => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      ...emptyTextResult,
      errorMessage: null,
      errorCode: null,
    });

    const emit = vi.fn();
    await runPiAgentQuery(baseParams({ emit }));

    const errorCalls = emit.mock.calls
      .map((c: unknown[]) => c[0] as any)
      .filter((e: any) => e?.type === 'error');

    expect(errorCalls).toHaveLength(1);
    const errEvt = errorCalls[0];

    // Legacy fallback code preserved when provider gave us nothing to surface.
    expect(errEvt.code).toBe('EMPTY_QUERY_RESULT');
    expect(errEvt.upstreamErrorMessage).toBeNull();
    expect(errEvt.upstreamErrorCode).toBeNull();
    // Provider/model are always populated on the Pi path (from route).
    expect(errEvt.provider).toBe('google');
    expect(errEvt.model).toBe('gemini-3.1-pro-preview');
  });

  it('does not relabel or complete an already-emitted tool-surface mismatch', async () => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      ...emptyTextResult,
      errorMessage: 'Orion could not safely register its tool surface.',
      errorCode: 'PI_TOOL_SURFACE_MISMATCH',
      diagnostic: {
        registrationVersion: 1,
        expectedToolCount: 3,
        registeredToolCount: 0,
        activeToolCount: 0,
        sdkToolCount: 0,
        toolNameFingerprint: 'abc123',
        toolNames: ['read', 'mcp__orion__query_para'],
        cacheReuse: false,
      },
    });

    const emit = vi.fn();
    const result = await runPiAgentQuery(baseParams({ emit }));
    const events = emit.mock.calls.map((call: unknown[]) => call[0] as any);

    expect(events.filter((event: any) => event?.type === 'error')).toHaveLength(0);
    expect(events.filter((event: any) => event?.type === 'complete')).toHaveLength(0);
    expect(mocks.mockReportPiUsage).not.toHaveBeenCalled();
    expect(result?.errorCode).toBe('PI_TOOL_SURFACE_MISMATCH');
    expect(result?.diagnostic?.toolNameFingerprint).toBe('abc123');
  });

  it('does not relabel or complete a contained Codex route', async () => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      ...emptyTextResult,
      errorMessage: 'OpenAI Codex subscription models are temporarily unavailable.',
      errorCode: 'CODEX_ROUTE_CONTAINED',
    });

    const emit = vi.fn();
    const result = await runPiAgentQuery(baseParams({ emit }));
    const events = emit.mock.calls.map((call: unknown[]) => call[0] as any);

    expect(events.filter((event: any) => event?.type === 'error')).toHaveLength(0);
    expect(events.filter((event: any) => event?.type === 'complete')).toHaveLength(0);
    expect(mocks.mockReportPiUsage).not.toHaveBeenCalled();
    expect(result?.errorCode).toBe('CODEX_ROUTE_CONTAINED');
  });

  it.each([
    'PI_TOOL_REGISTRATION_INVALID',
    'PI_TOOL_REGISTRATION_DUPLICATE',
    'PI_TOOL_REGISTRATION_EMPTY',
    'PI_TOOL_SURFACE_MISMATCH',
  ])('treats %s as one pre-provider terminal failure', async (errorCode) => {
    mocks.mockPiAgentQuery.mockResolvedValue({
      engine: 'pi-agent',
      provider: 'google',
      modelId: 'gemini-3.1-pro-preview',
      text: '',
      thinking: '',
      cancelled: false,
      error: 'registration failed',
      errorCode,
      diagnostic: null,
      usage: null,
      cost: null,
    });
    const params = baseParams({
      generateTitle: vi.fn(),
      checkBalanceWarning: vi.fn(),
    });

    const result = await runPiAgentQuery(params);
    const events = params.emit.mock.calls.map((call: any[]) => call[0]);

    // piAgentQuery owns the one typed error event; this mocked result verifies
    // the lifecycle does not emit a contradictory second error.
    expect(events.filter((event: any) => event?.type === 'error')).toHaveLength(0);
    expect(events.filter((event: any) => event?.type === 'complete')).toHaveLength(0);
    expect(events.filter((event: any) => event?.type === 'usageUpdate')).toHaveLength(0);
    expect(params.generateTitle).not.toHaveBeenCalled();
    expect(params.checkBalanceWarning).not.toHaveBeenCalled();
    expect(mocks.mockReportPiUsage).not.toHaveBeenCalled();
    expect(result?.errorCode).toBe(errorCode);
  });

  it('empty-response with a visible canvas artifact completes without EMPTY_QUERY_RESULT', async () => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      ...emptyTextResult,
      piStopReason: 'stop',
      errorMessage: null,
      errorCode: null,
      visibleArtifactCount: 1,
      visibleArtifact: {
        toolName: 'mcp__canvas__canvas',
        action: 'html_artifact',
        title: 'Orion vs competitors',
        contentLength: 4096,
      },
    });

    const emit = vi.fn();
    const result = await runPiAgentQuery(baseParams({ emit }));

    const events = emit.mock.calls.map((c: unknown[]) => c[0] as any);
    expect(events.filter((e: any) => e?.type === 'error')).toHaveLength(0);

    const complete = events.find((e: any) => e?.type === 'complete');
    expect(complete).toBeTruthy();
    expect(complete.stopReason).toBe('endTurn');
    expect(result?.responseText).toBe('');
    expect(result?.visibleArtifactCount).toBe(1);
    expect(result?.visibleArtifact?.action).toBe('html_artifact');
  });

  // WS-B.2 — a reasoning model ending a turn with thinking but no text is a
  // clean success, not EMPTY_QUERY_RESULT.
  it('thinking-only success (thinkingOnly flag) completes without EMPTY_QUERY_RESULT', async () => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      ...emptyTextResult,
      thinking: 'Let me reason through this step by step...',
      piStopReason: 'stop',
      errorMessage: null,
      errorCode: null,
      thinkingOnly: true,
    });

    const emit = vi.fn();
    await runPiAgentQuery(baseParams({ emit }));

    const events = emit.mock.calls.map((c: unknown[]) => c[0] as any);
    expect(events.filter((e: any) => e?.type === 'error')).toHaveLength(0);
    expect(events.find((e: any) => e?.type === 'complete')).toBeTruthy();
  });

  // WS-B.2 — the fallback re-derivation also fires when pi-session predates the
  // flag (thinking present + clean stop + no error), but a REAL provider error
  // with thinking must STILL surface as an error (don't mask failures).
  it('thinking present + stopReason=error + errorMessage → still emits an error', async () => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      ...emptyTextResult,
      thinking: 'partial reasoning before the provider failed',
      piStopReason: 'error',
      errorMessage: 'xAI auth failure (401)',
      errorCode: 'AUTH_ERROR',
    });

    const emit = vi.fn();
    await runPiAgentQuery(baseParams({ emit }));

    const errorCalls = emit.mock.calls
      .map((c: unknown[]) => c[0] as any)
      .filter((e: any) => e?.type === 'error');
    expect(errorCalls).toHaveLength(1);
    expect(errorCalls[0].message).toContain('xAI auth failure (401)');
  });

  it('happy path — runPiAgentQuery emits no error event', async () => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      text: 'hello from Pi',
      thinking: '',
      cancelled: false,
      usage: { inputTokens: 10, outputTokens: 20 },
      cost: { totalUsd: 0.001 },
      piStopReason: 'stop',
      errorMessage: null,
      errorCode: null,
    });

    const emit = vi.fn();
    await runPiAgentQuery(baseParams({ emit }));

    const errorCalls = emit.mock.calls
      .map((c: unknown[]) => c[0] as any)
      .filter((e: any) => e?.type === 'error');
    expect(errorCalls).toHaveLength(0);
  });
});

describe('runPiAgentQuery — canonical Pi conversation mirror (Spec 9 Task 8B.1)', () => {
  const interactiveOverrides = {
    traceContext: { entrypoint: 'chat' },
    runPolicyContext: { ...RUN_POLICY_CONTEXT, userAvailable: true },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockRecordPiCompletedTurn.mockReturnValue('recorded');
  });

  it('records one successful interactive turn with correlated user-visible tools before complete', async () => {
    mocks.mockPiAgentQuery.mockImplementationOnce(async ({ emit }: any) => {
      emit({ type: 'toolStart', id: 'req_test_err_001', toolId: 'tool-1', name: 'Read', input: { secret: 'not persisted' } });
      emit({ type: 'toolComplete', id: 'req_test_err_001', toolId: 'tool-1', result: 'file contents sk-secretvalue', isError: false });
      emit({ type: 'toolStarting', id: 'req_test_err_001', toolId: 'retry-1', name: '__pi_retry__' });
      emit({ type: 'toolComplete', id: 'req_test_err_001', toolId: 'orphan', result: 'ignored', isError: true });
      return {
        text: 'answer from Pi',
        thinking: '',
        cancelled: false,
        usage: { inputTokens: 2, outputTokens: 3 },
        cost: { totalUsd: 0 },
        piStopReason: 'stop',
        runtimeSessionId: 'pi-real-session-1',
        errorMessage: null,
        errorCode: null,
      };
    });
    const params = baseParams(interactiveOverrides);

    await runPiAgentQuery(params);

    expect(mocks.mockRecordPiCompletedTurn).toHaveBeenCalledTimes(1);
    expect(mocks.mockRecordPiCompletedTurn).toHaveBeenCalledWith({
      conversationId: 'conv_test_err_001',
      requestId: 'req_test_err_001',
      runtimeSessionId: 'pi-real-session-1',
      userContent: 'hello',
      assistantContent: 'answer from Pi',
      projectSwitchCanonicalTransition: null,
      toolUses: [{ name: 'Read', result: 'file contents sk-[redacted]', isError: false }],
    });
    const completeOrder = (params.emit as ReturnType<typeof vi.fn>).mock.invocationCallOrder[
      (params.emit as ReturnType<typeof vi.fn>).mock.calls.findIndex((call: any[]) => call[0]?.type === 'complete')
    ];
    expect(mocks.mockRecordPiCompletedTurn.mock.invocationCallOrder[0]).toBeLessThan(completeOrder);
    expect(mocks.mockPiAgentQuery.mock.calls[0][0].emit).not.toBe(params.emit);
    expect((params.emit as ReturnType<typeof vi.fn>).mock.calls.map((call: any[]) => call[0])).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'toolStart', toolId: 'tool-1' }),
        expect.objectContaining({ type: 'toolComplete', toolId: 'tool-1' }),
      ]),
    );
  });

  it('preserves IPC identity/order while rendering structured, false, zero, and bounded cyclic results', async () => {
    const circular: any = { status: 1 };
    circular.metadata = circular;
    let accessed = 0;
    const huge: Record<string, unknown> = {};
    Object.defineProperty(huge, 'error', {
      enumerable: true,
      get() {
        throw new Error('nope');
      },
    });
    for (let index = 0; index < 2_000; index += 1) {
      Object.defineProperty(huge, `k${String(index).padStart(4, '0')}`, {
        enumerable: true,
        get() {
          accessed += 1;
          return index;
        },
      });
    }
    let ownKeysCalls = 0;
    let descriptorCalls = 0;
    const unboundedProxy = new Proxy(huge, {
      ownKeys(target) {
        ownKeysCalls += 1;
        return Reflect.ownKeys(target);
      },
      getOwnPropertyDescriptor(target, key) {
        descriptorCalls += 1;
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    });
    let inputPropertyReads = 0;
    const proxiedInput = new Proxy({ file_path: '/tmp/should-not-read.ts' }, {
      get(target, key, receiver) {
        inputPropertyReads += 1;
        return Reflect.get(target, key, receiver);
      },
    });
    let sparseGuardReads = 0;
    const sparseContent: any[] = new Array(10_000_000);
    const nonTextBlock = Object.freeze({ type: 'image', data: 'ignored' });
    for (let index = 0; index < 999; index += 1) sparseContent[index] = nonTextBlock;
    sparseContent[999] = { type: 'text', text: 'bounded sparse' };
    Object.defineProperty(sparseContent, '1000', {
      configurable: true,
      enumerable: true,
      get() {
        sparseGuardReads += 1;
        throw new Error('content traversal exceeded its inspected-entry bound');
      },
    });
    let contentProxyGets = 0;
    let contentProxyOwnKeys = 0;
    const proxiedContent = new Proxy([{ type: 'text', text: 'must not read' }], {
      get(target, key, receiver) {
        contentProxyGets += 1;
        return Reflect.get(target, key, receiver);
      },
      ownKeys(target) {
        contentProxyOwnKeys += 1;
        return Reflect.ownKeys(target);
      },
    });
    const toolEvents = [
      { type: 'toolStart', id: 'req_test_err_001', toolId: 'read', name: 'Read', input: { file_path: '/tmp/sk-abc123DEF456ghi789/a.ts' } },
      { type: 'toolComplete', id: 'req_test_err_001', toolId: 'read', result: { status: 2, metadata: { token: 'sk-secretvalue' } }, isError: false },
      { type: 'toolStart', id: 'req_test_err_001', toolId: 'path-boundary', name: 'Read', input: { file_path: `${'x'.repeat(1_990)}sk-supersecretvalue${'z'.repeat(100_000)}` } },
      { type: 'toolComplete', id: 'req_test_err_001', toolId: 'path-boundary', result: 'bounded path', isError: false },
      { type: 'toolStart', id: 'req_test_err_001', toolId: 'proxy-input', name: 'Read', input: proxiedInput },
      { type: 'toolComplete', id: 'req_test_err_001', toolId: 'proxy-input', result: 'not-file-evidence', isError: false },
      { type: 'toolStart', id: 'req_test_err_001', toolId: 'false', name: 'Check', input: {} },
      { type: 'toolComplete', id: 'req_test_err_001', toolId: 'false', result: false, isError: false },
      { type: 'toolStart', id: 'req_test_err_001', toolId: 'zero', name: 'Count', input: {} },
      { type: 'toolComplete', id: 'req_test_err_001', toolId: 'zero', result: 0, isError: false },
      { type: 'toolStart', id: 'req_test_err_001', toolId: 'content', name: 'MCP', input: {} },
      { type: 'toolComplete', id: 'req_test_err_001', toolId: 'content', result: { content: [{ type: 'text', text: 'inner text' }] }, isError: false },
      { type: 'toolStart', id: 'req_test_err_001', toolId: 'sparse-content', name: 'SparseContent', input: {} },
      { type: 'toolComplete', id: 'req_test_err_001', toolId: 'sparse-content', result: { content: sparseContent }, isError: false },
      { type: 'toolStart', id: 'req_test_err_001', toolId: 'proxy-content', name: 'ProxyContent', input: {} },
      { type: 'toolComplete', id: 'req_test_err_001', toolId: 'proxy-content', result: { content: proxiedContent }, isError: false },
      { type: 'toolStart', id: 'req_test_err_001', toolId: 'content-boundary', name: 'ContentBoundary', input: {} },
      { type: 'toolComplete', id: 'req_test_err_001', toolId: 'content-boundary', result: { content: [
        { type: 'text', text: 'x'.repeat(990) },
        { type: 'text', text: 'sk-supersecretvalue' },
      ] }, isError: false },
      { type: 'toolStart', id: 'req_test_err_001', toolId: 'cycle', name: 'Graph', input: {} },
      { type: 'toolComplete', id: 'req_test_err_001', toolId: 'cycle', result: circular, isError: false },
      { type: 'toolStart', id: 'req_test_err_001', toolId: 'huge', name: 'Huge', input: {} },
      { type: 'toolComplete', id: 'req_test_err_001', toolId: 'huge', result: huge, isError: false },
      { type: 'toolStart', id: 'req_test_err_001', toolId: 'proxy', name: 'Proxy', input: {} },
      { type: 'toolComplete', id: 'req_test_err_001', toolId: 'proxy', result: unboundedProxy, isError: false },
      { type: 'toolStart', id: 'req_test_err_001', toolId: 'boundary', name: 'Boundary', input: {} },
      { type: 'toolComplete', id: 'req_test_err_001', toolId: 'boundary', result: `${'x'.repeat(990)}sk-supersecretvalue`, isError: false },
      { type: 'toolStart', id: 'req_test_err_001', toolId: 'bigint', name: 'Big', input: {} },
      { type: 'toolComplete', id: 'req_test_err_001', toolId: 'bigint', result: { count: 12n, total: Number.NaN }, isError: false },
    ];
    mocks.mockPiAgentQuery.mockImplementationOnce(async ({ emit }: any) => {
      for (const event of toolEvents) emit(event);
      return {
        text: 'done', thinking: '', cancelled: false,
        usage: { inputTokens: 1, outputTokens: 1 }, cost: { totalUsd: 0 },
        piStopReason: 'stop', runtimeSessionId: 'pi-render-1',
        errorMessage: null, errorCode: null,
      };
    });
    const params = baseParams(interactiveOverrides);

    await runPiAgentQuery(params);

    const forwardedTools = params.emit.mock.calls
      .map((call: any[]) => call[0])
      .filter((event: any) => event.type === 'toolStart' || event.type === 'toolComplete');
    expect(forwardedTools).toEqual(toolEvents);
    forwardedTools.forEach((event: any, index: number) => expect(event).toBe(toolEvents[index]));
    const recorded = mocks.mockRecordPiCompletedTurn.mock.calls[0][0];
    expect(recorded.filesTouched).toEqual(expect.arrayContaining([{
      path: '/tmp/sk-[redacted]/a.ts',
      tool: 'Read',
    }]));
    expect(recorded.toolUses).toEqual(expect.arrayContaining([
      { name: 'Read', result: '{"metadata":{"token":"sk-[redacted]"},"status":2}', isError: false },
      { name: 'Check', result: 'false', isError: false },
      { name: 'Count', result: '0', isError: false },
      { name: 'MCP', result: 'inner text', isError: false },
      { name: 'SparseContent', result: 'bounded sparse', isError: false },
      { name: 'ProxyContent', result: '{"content":"[Proxy]"}', isError: false },
      { name: 'Graph', result: '{"metadata":"[Circular]","status":1}', isError: false },
      { name: 'Proxy', result: '"[Proxy]"', isError: false },
      { name: 'Big', result: '{"count":"[Unsupported bigint]","total":"NaN"}', isError: false },
    ]));
    const hugeResult = recorded.toolUses.find((tool: any) => tool.name === 'Huge').result;
    expect(hugeResult).toBe('{"error":"[Unreadable]"}');
    expect(accessed).toBe(0);
    expect(ownKeysCalls).toBe(0);
    expect(descriptorCalls).toBe(0);
    expect(inputPropertyReads).toBe(0);
    expect(sparseGuardReads).toBe(0);
    expect(contentProxyGets).toBe(0);
    expect(contentProxyOwnKeys).toBe(0);
    const boundaryResult = recorded.toolUses.find((tool: any) => tool.name === 'Boundary').result;
    expect(boundaryResult).toHaveLength(1_000);
    expect(boundaryResult.endsWith('sk-[redact')).toBe(true);
    expect(boundaryResult).not.toContain('supersecretvalue');
    const contentBoundaryResult = recorded.toolUses.find((tool: any) => tool.name === 'ContentBoundary').result;
    expect(contentBoundaryResult).toHaveLength(1_000);
    expect(contentBoundaryResult.endsWith('sk-[redac')).toBe(true);
    expect(contentBoundaryResult).not.toContain('supersecretvalue');
    const boundaryPath = recorded.filesTouched.find((file: any) => file.path.startsWith('x'))?.path;
    expect(boundaryPath).toHaveLength(2_000);
    expect(boundaryPath.endsWith('sk-[redact')).toBe(true);
    expect(boundaryPath).not.toContain('supersecretvalue');
  });

  it.each([
    ['artifact-only', { text: '', thinking: '', visibleArtifactCount: 1, visibleArtifact: { action: 'html_artifact' } }],
    ['thinking-only', { text: '', thinking: 'reasoned', thinkingOnly: true }],
  ])('records a successful interactive %s result', async (_label, shape) => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      ...shape,
      cancelled: false,
      usage: { inputTokens: 1, outputTokens: 1 },
      cost: { totalUsd: 0 },
      piStopReason: 'stop',
      runtimeSessionId: 'pi-nontext-1',
      errorMessage: null,
      errorCode: null,
    });

    await runPiAgentQuery(baseParams(interactiveOverrides));

    expect(mocks.mockRecordPiCompletedTurn).toHaveBeenCalledTimes(1);
    expect(mocks.mockRecordPiCompletedTurn).toHaveBeenCalledWith(
      expect.objectContaining({ assistantContent: '', runtimeSessionId: 'pi-nontext-1' }),
    );
  });

  it('prefers finalized pi-session terminal summaries and keeps the event collector as fallback', async () => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      text: 'done', thinking: '', cancelled: false,
      usage: { inputTokens: 1, outputTokens: 1 }, cost: { totalUsd: 0 },
      piStopReason: 'stop', runtimeSessionId: 'pi-summary-1',
      errorMessage: null, errorCode: null,
      terminalToolSummaries: [
        { name: 'write', input: { path: '/tmp/out.ts' }, result: { ok: true }, isError: false },
      ],
    });

    await runPiAgentQuery(baseParams(interactiveOverrides));

    expect(mocks.mockRecordPiCompletedTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        toolUses: [{ name: 'write', result: '{"ok":true}', isError: false }],
        filesTouched: [{ path: '/tmp/out.ts', tool: 'write' }],
      }),
    );
  });

  it('uses collector fallback without evaluating an accessor-backed finalized summary property', async () => {
    let summaryGetterCalls = 0;
    mocks.mockPiAgentQuery.mockImplementationOnce(async ({ emit }: any) => {
      emit({ type: 'toolStart', toolId: 'fallback', name: 'Check', input: {} });
      emit({ type: 'toolComplete', toolId: 'fallback', result: false, isError: false });
      const result: any = {
        text: 'done', thinking: '', cancelled: false,
        usage: { inputTokens: 1, outputTokens: 1 }, cost: { totalUsd: 0 },
        piStopReason: 'stop', runtimeSessionId: 'pi-accessor-summary',
        errorMessage: null, errorCode: null,
      };
      Object.defineProperty(result, 'terminalToolSummaries', {
        enumerable: true,
        get() {
          summaryGetterCalls += 1;
          throw new Error('must not evaluate finalized summary accessor');
        },
      });
      return result;
    });

    await runPiAgentQuery(baseParams(interactiveOverrides));

    expect(summaryGetterCalls).toBe(0);
    expect(mocks.mockRecordPiCompletedTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        toolUses: [{ name: 'Check', result: 'false', isError: false }],
      }),
    );
  });

  it('rejects proxied finalized summaries without traps and deterministically falls back', async () => {
    let proxyGets = 0;
    let proxyOwnKeys = 0;
    const proxiedSummaries = new Proxy([
      { name: 'Secret', result: 'must not inspect', isError: false },
    ], {
      get(target, key, receiver) {
        proxyGets += 1;
        return Reflect.get(target, key, receiver);
      },
      ownKeys(target) {
        proxyOwnKeys += 1;
        return Reflect.ownKeys(target);
      },
    });
    mocks.mockPiAgentQuery.mockImplementationOnce(async ({ emit }: any) => {
      emit({ type: 'toolStart', toolId: 'fallback-proxy', name: 'Count', input: {} });
      emit({ type: 'toolComplete', toolId: 'fallback-proxy', result: 0, isError: false });
      return {
        text: 'done', thinking: '', cancelled: false,
        usage: { inputTokens: 1, outputTokens: 1 }, cost: { totalUsd: 0 },
        piStopReason: 'stop', runtimeSessionId: 'pi-proxy-summary',
        errorMessage: null, errorCode: null,
        terminalToolSummaries: proxiedSummaries,
      };
    });

    await runPiAgentQuery(baseParams(interactiveOverrides));

    expect(proxyGets).toBe(0);
    expect(proxyOwnKeys).toBe(0);
    expect(mocks.mockRecordPiCompletedTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        toolUses: [{ name: 'Count', result: '0', isError: false }],
      }),
    );
  });

  it('visits only the first 100 finalized summary indices and never uses a custom iterator', async () => {
    let iteratorCalls = 0;
    let summaryAccessorReads = 0;
    let guardReads = 0;
    const summaries: any[] = new Array(10_000_000);
    summaries[0] = { name: 'First', result: 1, isError: false };
    summaries[99] = { name: 'Hundredth', result: 100, isError: false };
    Object.defineProperty(summaries, '50', {
      configurable: true,
      enumerable: true,
      get() {
        summaryAccessorReads += 1;
        throw new Error('summary index accessors must not run');
      },
    });
    Object.defineProperty(summaries, '100', {
      configurable: true,
      enumerable: true,
      get() {
        guardReads += 1;
        throw new Error('summary traversal exceeded 100 indices');
      },
    });
    Object.defineProperty(summaries, Symbol.iterator, {
      configurable: true,
      value() {
        iteratorCalls += 1;
        throw new Error('custom summary iterator must not run');
      },
    });
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      text: 'done', thinking: '', cancelled: false,
      usage: { inputTokens: 1, outputTokens: 1 }, cost: { totalUsd: 0 },
      piStopReason: 'stop', runtimeSessionId: 'pi-sparse-summary',
      errorMessage: null, errorCode: null,
      terminalToolSummaries: summaries,
    });

    await runPiAgentQuery(baseParams(interactiveOverrides));

    expect(iteratorCalls).toBe(0);
    expect(summaryAccessorReads).toBe(0);
    expect(guardReads).toBe(0);
    expect(mocks.mockRecordPiCompletedTurn.mock.calls[0][0].toolUses).toEqual([
      { name: 'First', result: '1', isError: false },
      { name: 'Hundredth', result: '100', isError: false },
    ]);
  });

  it('renders generic arrays and object accessors through data descriptors only', async () => {
    let iteratorCalls = 0;
    let arrayGetterCalls = 0;
    let objectGetterCalls = 0;
    const genericArray: any[] = new Array(4);
    genericArray[0] = false;
    Object.defineProperty(genericArray, '1', {
      configurable: true,
      enumerable: true,
      get() {
        arrayGetterCalls += 1;
        return 'secret';
      },
    });
    genericArray[3] = 0;
    Object.defineProperty(genericArray, Symbol.iterator, {
      configurable: true,
      value() {
        iteratorCalls += 1;
        throw new Error('generic array iterator must not run');
      },
    });
    const genericObject: any = { status: 1 };
    Object.defineProperty(genericObject, 'error', {
      enumerable: true,
      get() {
        objectGetterCalls += 1;
        return 'sk-never-read';
      },
    });
    const hugeKeyObject = { ['k'.repeat(10_000)]: 'bounded key value' };
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      text: 'done', thinking: '', cancelled: false,
      usage: { inputTokens: 1, outputTokens: 1 }, cost: { totalUsd: 0 },
      piStopReason: 'stop', runtimeSessionId: 'pi-descriptor-values',
      errorMessage: null, errorCode: null,
      terminalToolSummaries: [
        { name: 'Array', result: genericArray, isError: false },
        { name: 'Object', result: genericObject, isError: false },
        { name: 'ObjectAgain', result: genericObject, isError: false },
        { name: 'HugeKey', result: hugeKeyObject, isError: false },
        { name: 'HugeKeyAgain', result: hugeKeyObject, isError: false },
      ],
    });

    await runPiAgentQuery(baseParams(interactiveOverrides));

    expect(iteratorCalls).toBe(0);
    expect(arrayGetterCalls).toBe(0);
    expect(objectGetterCalls).toBe(0);
    const toolUses = mocks.mockRecordPiCompletedTurn.mock.calls[0][0].toolUses;
    expect(toolUses.slice(0, 3)).toEqual([
      {
        name: 'Array',
        result: '[false,"[Unreadable]","[undefined]",0]',
        isError: false,
      },
      {
        name: 'Object',
        result: '{"error":"[Unreadable]","status":1}',
        isError: false,
      },
      {
        name: 'ObjectAgain',
        result: '{"error":"[Unreadable]","status":1}',
        isError: false,
      },
    ]);
    const hugeKey = toolUses.find((tool: any) => tool.name === 'HugeKey').result;
    const hugeKeyAgain = toolUses.find((tool: any) => tool.name === 'HugeKeyAgain').result;
    expect(hugeKeyAgain).toBe(hugeKey);
    expect(hugeKey).toBe('"[Unsupported object]"');
  });

  it('uses fixed descriptor probes for a 500k-key ordinary object and never exposes a late key', async () => {
    const oversizedObject: Record<string, unknown> = { status: 1 };
    for (let index = 0; index < 499_998; index += 1) {
      oversizedObject[`k${index}`] = index;
    }
    let lateSecretReads = 0;
    Object.defineProperty(oversizedObject, 'lateSecret', {
      enumerable: true,
      get() {
        lateSecretReads += 1;
        return 'sk-must-never-be-read';
      },
    });
    const descriptorSpy = vi.spyOn(Object, 'getOwnPropertyDescriptor');
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      text: 'done', thinking: '', cancelled: false,
      usage: { inputTokens: 1, outputTokens: 1 }, cost: { totalUsd: 0 },
      piStopReason: 'stop', runtimeSessionId: 'pi-fixed-object-probes',
      errorMessage: null, errorCode: null,
      terminalToolSummaries: [
        { name: 'OversizedObject', result: oversizedObject, isError: false },
      ],
    });

    await runPiAgentQuery(baseParams(interactiveOverrides));

    expect(lateSecretReads).toBe(0);
    expect(descriptorSpy.mock.calls.length).toBeLessThan(150);
    expect(mocks.mockRecordPiCompletedTurn.mock.calls[0][0].toolUses).toEqual([
      { name: 'OversizedObject', result: '{"status":1}', isError: false },
    ]);
  });

  it('forwards proxy events by identity without inspection and caps collector evidence at 100', async () => {
    let proxyGets = 0;
    let proxyOwnKeys = 0;
    let accessorEventReads = 0;
    const proxiedEvent = new Proxy({
      type: 'toolStart', toolId: 'proxy-event', name: 'Secret', input: {},
    }, {
      get(target, key, receiver) {
        proxyGets += 1;
        return Reflect.get(target, key, receiver);
      },
      ownKeys(target) {
        proxyOwnKeys += 1;
        return Reflect.ownKeys(target);
      },
    });
    const accessorEvent: any = {};
    Object.defineProperty(accessorEvent, 'type', {
      enumerable: true,
      get() {
        accessorEventReads += 1;
        throw new Error('event accessor must not run');
      },
    });
    mocks.mockPiAgentQuery.mockImplementationOnce(async ({ emit }: any) => {
      emit(proxiedEvent);
      emit(accessorEvent);
      for (let index = 0; index < 105; index += 1) {
        emit({ type: 'toolStart', toolId: `bounded-${index}`, name: `Tool${index}`, input: {} });
      }
      for (let index = 0; index < 105; index += 1) {
        emit({ type: 'toolComplete', toolId: `bounded-${index}`, result: index, isError: false });
      }
      return {
        text: 'done', thinking: '', cancelled: false,
        usage: { inputTokens: 1, outputTokens: 1 }, cost: { totalUsd: 0 },
        piStopReason: 'stop', runtimeSessionId: 'pi-bounded-collector',
        errorMessage: null, errorCode: null,
      };
    });
    const params = baseParams(interactiveOverrides);

    await runPiAgentQuery(params);

    expect(params.emit.mock.calls.some((call: any[]) => call[0] === proxiedEvent)).toBe(true);
    expect(params.emit.mock.calls.some((call: any[]) => call[0] === accessorEvent)).toBe(true);
    expect(proxyGets).toBe(0);
    expect(proxyOwnKeys).toBe(0);
    expect(accessorEventReads).toBe(0);
    const toolUses = mocks.mockRecordPiCompletedTurn.mock.calls[0][0].toolUses;
    expect(toolUses).toHaveLength(100);
    expect(toolUses[0]).toEqual({ name: 'Tool0', result: '0', isError: false });
    expect(toolUses.at(-1)).toEqual({ name: 'Tool99', result: '99', isError: false });
  });

  it('uses the actual cached AgentSession id when options agree and the reuse result is null', async () => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      text: 'cached answer',
      thinking: '',
      cancelled: false,
      usage: { inputTokens: 1, outputTokens: 1 },
      cost: { totalUsd: 0 },
      piStopReason: 'stop',
      runtimeSessionId: null,
      errorMessage: null,
      errorCode: null,
    });
    const params = baseParams({
      ...interactiveOverrides,
      options: {
        conversationId: 'conv_test_err_001',
        runtimeSessionId: 'pi-cached-real-9',
      },
      existingSession: { sessionManager: { sessionId: 'pi-cached-real-9' } },
    });
    await runPiAgentQuery(params);

    expect(mocks.mockRecordPiCompletedTurn).toHaveBeenCalledWith(
      expect.objectContaining({ runtimeSessionId: 'pi-cached-real-9' }),
    );
    expect(params.emit.mock.calls
      .map((call: any[]) => call[0])
      .find((event: any) => event.type === 'complete')).toMatchObject({
        runtimeSessionId: 'pi-cached-real-9',
      });
  });

  it('accepts a cached turn only when actual, option, and result runtime ids all agree', async () => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      text: 'cached answer', thinking: '', cancelled: false,
      usage: { inputTokens: 1, outputTokens: 1 }, cost: { totalUsd: 0 },
      piStopReason: 'stop', runtimeSessionId: 'pi-cached-agree',
      errorMessage: null, errorCode: null,
    });
    const params = baseParams({
      ...interactiveOverrides,
      options: {
        conversationId: 'conv_test_err_001',
        runtimeSessionId: 'pi-cached-agree',
      },
      existingSession: { sessionManager: { sessionId: 'pi-cached-agree' } },
    });

    await runPiAgentQuery(params);

    expect(mocks.mockRecordPiCompletedTurn).toHaveBeenCalledWith(
      expect.objectContaining({ runtimeSessionId: 'pi-cached-agree' }),
    );
    expect(params.emit.mock.calls
      .map((call: any[]) => call[0])
      .find((event: any) => event.type === 'complete')?.runtimeSessionId).toBe('pi-cached-agree');
  });

  it('uses the actual cached id on the empty-result terminal complete when the reuse result id is null', async () => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      ...emptyTextResult,
      runtimeSessionId: null,
      errorMessage: null,
      errorCode: null,
    });
    const params = baseParams({
      ...interactiveOverrides,
      options: {
        conversationId: 'conv_test_err_001',
        runtimeSessionId: 'pi-cached-empty',
      },
      existingSession: { sessionManager: { sessionId: 'pi-cached-empty' } },
    });

    await runPiAgentQuery(params);

    expect(params.emit.mock.calls
      .map((call: any[]) => call[0])
      .find((event: any) => event.type === 'complete')).toMatchObject({
        runtimeSessionId: 'pi-cached-empty',
        stopReason: 'error',
      });
    expect(mocks.mockRecordPiCompletedTurn).not.toHaveBeenCalled();
  });

  it('binds the first legacy-converted turn to the fresh Pi runtime and snapshots it while retaining legacy forensic metadata', async () => {
    const actualContext = await vi.importActual<any>(
      '../../../../src-tauri/sidecar/query/conversation-context.mjs',
    );
    const root = mkdtempSync(join(tmpdir(), 'orion-legacy-pi-binding-'));
    const contextDir = join(root, 'context');
    mkdirSync(contextDir);
    actualContext._reset();
    actualContext._configure({ contextDir, debounceMs: 60_000 });
    mocks.mockRecordPiCompletedTurn.mockImplementationOnce((input: unknown) =>
      actualContext.recordPiCompletedTurn(input));
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      text: 'converted answer',
      thinking: '',
      cancelled: false,
      usage: { inputTokens: 1, outputTokens: 1 },
      cost: { totalUsd: 0 },
      piStopReason: 'stop',
      runtimeSessionId: 'pi-converted-new-1',
      errorMessage: null,
      errorCode: null,
    });
    const params = baseParams({
      ...interactiveOverrides,
      options: {
        conversationId: 'conv_test_err_001',
        runtimeSessionId: 'sdk-legacy-old-4',
        runtimeKind: 'legacy',
        legacySdkSessionId: 'sdk-legacy-old-4',
      },
    });

    try {
      await runPiAgentQuery(params);
      const snapshot = await actualContext.snapshotPiConversationContext(
        'conv_test_err_001',
        { expectedRuntimeSessionId: 'pi-converted-new-1' },
      );
      const complete = params.emit.mock.calls
        .map((call: any[]) => call[0])
        .find((event: any) => event.type === 'complete');

      expect(snapshot.runtimeSessionId).toBe('pi-converted-new-1');
      expect(snapshot.turns.map((turn: any) => turn.content)).toEqual([
        'hello',
        'converted answer',
      ]);
      expect(complete).toMatchObject({
        runtimeSessionId: 'pi-converted-new-1',
        runtimeKind: 'legacy',
        legacySdkSessionId: 'sdk-legacy-old-4',
      });
    } finally {
      actualContext._reset();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('converts an exact production true-merge seed into a strict mirror and snapshot on first Pi completion', async () => {
    const actualContext = await vi.importActual<any>(
      '../../../../src-tauri/sidecar/query/conversation-context.mjs',
    );
    const root = mkdtempSync(join(tmpdir(), 'orion-lineage-pi-binding-'));
    const contextDir = join(root, 'context');
    mkdirSync(contextDir);
    const lineageTurns = [
      { role: 'assistant', content: 'leading merge assistant' },
      { role: 'user', content: 'merge user one' },
      { role: 'user', content: 'merge trailing user' },
    ];
    writeFileSync(join(contextDir, 'conv_test_err_001.json'), JSON.stringify({
      turns: lineageTurns,
      lineageReceipt: { schemaVersion: 1, source: 'rust-true-merge' },
    }));
    actualContext._reset();
    actualContext._configure({ contextDir, debounceMs: 60_000 });
    mocks.mockRecordPiCompletedTurn.mockImplementationOnce((input: unknown) =>
      actualContext.recordPiCompletedTurn(input));
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      text: 'answer after merge', thinking: '', cancelled: false,
      usage: { inputTokens: 1, outputTokens: 1 }, cost: { totalUsd: 0 },
      piStopReason: 'stop', runtimeSessionId: 'pi-lineage-new-1',
      errorMessage: null, errorCode: null,
    });

    try {
      await runPiAgentQuery(baseParams(interactiveOverrides));
      const snapshot = await actualContext.snapshotPiConversationContext(
        'conv_test_err_001',
        { expectedRuntimeSessionId: 'pi-lineage-new-1' },
      );

      expect(snapshot.turns).toEqual([
        ...lineageTurns,
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: 'answer after merge' },
      ]);
      expect(actualContext._getContext('conv_test_err_001').piMirror).toMatchObject({
        owner: 'pi',
        runtimeSessionId: 'pi-lineage-new-1',
        committedRequests: [
          expect.objectContaining({ requestId: 'req_test_err_001' }),
        ],
      });
    } finally {
      actualContext._reset();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('atomically transitions the canonical Pi mirror onto the adopted runtime on the first successful post-switch turn, then uses normal turns afterward', async () => {
    const actualContext = await vi.importActual<any>(
      '../../../../src-tauri/sidecar/query/conversation-context.mjs',
    );
    const root = mkdtempSync(join(tmpdir(), 'orion-project-switch-transition-'));
    const contextDir = join(root, 'context');
    mkdirSync(contextDir);
    actualContext._reset();
    actualContext._configure({ contextDir, debounceMs: 60_000 });
    actualContext.recordPiCompletedTurn({
      conversationId: 'conv_test_err_001',
      requestId: 'request_old',
      runtimeSessionId: 'pi-runtime-old',
      userContent: 'before switch',
      assistantContent: 'before answer',
    });
    await actualContext.flushAll();
    mocks.mockRecordPiCompletedTurn.mockImplementation((input: unknown) =>
      actualContext.recordPiCompletedTurn(input));
    mocks.mockPiAgentQuery
      .mockResolvedValueOnce({
        text: 'after switch',
        thinking: '',
        cancelled: false,
        usage: { inputTokens: 1, outputTokens: 1 },
        cost: { totalUsd: 0 },
        piStopReason: 'stop',
        runtimeSessionId: 'pi-runtime-adopted',
        errorMessage: null,
        errorCode: null,
      })
      .mockResolvedValueOnce({
        text: 'second adopted turn',
        thinking: '',
        cancelled: false,
        usage: { inputTokens: 1, outputTokens: 1 },
        cost: { totalUsd: 0 },
        piStopReason: 'stop',
        runtimeSessionId: 'pi-runtime-adopted',
        errorMessage: null,
        errorCode: null,
      });

    try {
      const strictOldSnapshot = actualContext.snapshotPiConversationContextSync(
        'conv_test_err_001',
        { expectedRuntimeSessionId: 'pi-runtime-old' },
      );
      await runPiAgentQuery(baseParams({
        ...interactiveOverrides,
        projectSwitchCanonicalTransition: {
          schema: 'orion.pi-project-switch.canonical-transition-input',
          version: 1,
          operationKey: projectSwitchOperationKey('conv_test_err_001', 'pi-runtime-old'),
          expectedRuntimeSessionId: 'pi-runtime-old',
          adoptedRuntimeSessionId: 'pi-runtime-adopted',
          turnCount: strictOldSnapshot.turnCount,
          turnsSha256: strictOldSnapshot.turnsSha256,
          seedPayloadSha256: strictOldSnapshot.seedPayloadSha256,
        },
      }));

      const adoptedSnapshot = await actualContext.snapshotPiConversationContext(
        'conv_test_err_001',
        { expectedRuntimeSessionId: 'pi-runtime-adopted' },
      );
      expect(adoptedSnapshot.runtimeSessionId).toBe('pi-runtime-adopted');
      expect(adoptedSnapshot.turnCount).toBe(4);
      expect(adoptedSnapshot.turns.map((turn: any) => turn.content)).toEqual([
        'before switch',
        'before answer',
        'hello',
        'after switch',
      ]);

      await runPiAgentQuery(baseParams({
        ...interactiveOverrides,
        id: 'req_test_err_002',
        options: { conversationId: 'conv_test_err_001', runtimeSessionId: 'pi-runtime-adopted' },
      }));

      const secondSnapshot = await actualContext.snapshotPiConversationContext(
        'conv_test_err_001',
        { expectedRuntimeSessionId: 'pi-runtime-adopted' },
      );
      expect(secondSnapshot.turnCount).toBe(6);
      expect(secondSnapshot.turns.map((turn: any) => turn.content)).toEqual([
        'before switch',
        'before answer',
        'hello',
        'after switch',
        'hello',
        'second adopted turn',
      ]);
    } finally {
      actualContext._reset();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('ignores stale options metadata on a fresh result that has no Pi runtime id', async () => {
    const result = {
      text: 'answer',
      thinking: '',
      cancelled: false,
      usage: { inputTokens: 1, outputTokens: 1 },
      cost: { totalUsd: 0 },
      piStopReason: 'stop',
      runtimeSessionId: null,
      errorMessage: null,
      errorCode: null,
    };
    mocks.mockPiAgentQuery.mockResolvedValueOnce(result);
    const params = baseParams({
      ...interactiveOverrides,
      options: { conversationId: 'conv_test_err_001', runtimeSessionId: 'stale-option-id' },
    });
    await runPiAgentQuery(params);
    expect(mocks.mockRecordPiCompletedTurn).toHaveBeenLastCalledWith(
      expect.objectContaining({ runtimeSessionId: null }),
    );
    expect(params.emit.mock.calls
      .map((call: any[]) => call[0])
      .find((event: any) => event.type === 'complete')?.runtimeSessionId).toBeNull();
  });

  it.each([
    ['actual versus option', 'cached-actual', 'cached-option', null],
    ['actual versus result', 'cached-actual', 'cached-actual', 'cached-result'],
    ['huge result id', 'cached-actual', 'cached-actual', 'x'.repeat(100_000)],
    ['missing actual manager id', null, 'cached-option', 'cached-option'],
  ])('fails cached runtime reconciliation closed for %s', async (
    _label,
    actualRuntimeSessionId,
    optionRuntimeSessionId,
    resultRuntimeSessionId,
  ) => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      text: 'answer', thinking: '', cancelled: false,
      usage: { inputTokens: 1, outputTokens: 1 }, cost: { totalUsd: 0 },
      piStopReason: 'stop', runtimeSessionId: resultRuntimeSessionId,
      errorMessage: null, errorCode: null,
    });
    const params = baseParams({
      ...interactiveOverrides,
      existingSession: {
        sessionManager: actualRuntimeSessionId
          ? { sessionId: actualRuntimeSessionId }
          : {},
      },
      options: {
        conversationId: 'conv_test_err_001',
        runtimeSessionId: optionRuntimeSessionId,
      },
    });

    await runPiAgentQuery(params);

    expect(mocks.mockRecordPiCompletedTurn).toHaveBeenLastCalledWith(
      expect.objectContaining({ runtimeSessionId: null }),
    );
    expect(params.emit.mock.calls
      .map((call: any[]) => call[0])
      .find((event: any) => event.type === 'complete')?.runtimeSessionId).toBeNull();
  });

  it('does not invoke runtime-id accessors or Proxy traps while failing cached binding closed', async () => {
    let sessionAccessorReads = 0;
    let optionAccessorReads = 0;
    let resultAccessorReads = 0;
    let proxyReads = 0;
    const existingSession: Record<string, unknown> = {};
    Object.defineProperty(existingSession, 'sessionManager', {
      enumerable: true,
      get() {
        sessionAccessorReads += 1;
        return { sessionId: 'must-not-read' };
      },
    });
    const options: Record<string, unknown> = { conversationId: 'conv_test_err_001' };
    Object.defineProperty(options, 'runtimeSessionId', {
      enumerable: true,
      get() {
        optionAccessorReads += 1;
        return 'must-not-read';
      },
    });
    const result: Record<string, unknown> = {
      text: 'answer', thinking: '', cancelled: false,
      usage: { inputTokens: 1, outputTokens: 1 }, cost: { totalUsd: 0 },
      piStopReason: 'stop', errorMessage: null, errorCode: null,
    };
    Object.defineProperty(result, 'runtimeSessionId', {
      enumerable: true,
      get() {
        resultAccessorReads += 1;
        return 'must-not-read';
      },
    });
    const proxiedSession = new Proxy(existingSession, {
      get(target, key, receiver) {
        proxyReads += 1;
        return Reflect.get(target, key, receiver);
      },
    });
    mocks.mockPiAgentQuery.mockResolvedValueOnce(result);
    const params = baseParams({
      ...interactiveOverrides,
      existingSession: proxiedSession,
      options,
    });

    await runPiAgentQuery(params);

    expect(mocks.mockRecordPiCompletedTurn).toHaveBeenCalledWith(
      expect.objectContaining({ runtimeSessionId: null }),
    );
    expect(params.emit.mock.calls
      .map((call: any[]) => call[0])
      .find((event: any) => event.type === 'complete')?.runtimeSessionId).toBeNull();
    expect(sessionAccessorReads).toBe(0);
    expect(optionAccessorReads).toBe(0);
    expect(resultAccessorReads).toBe(0);
    expect(proxyReads).toBe(0);
  });

  it('keeps a successful provider terminal result successful when mirroring fails closed', async () => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      text: 'answer survives',
      thinking: '',
      cancelled: false,
      usage: { inputTokens: 1, outputTokens: 1 },
      cost: { totalUsd: 0 },
      piStopReason: 'stop',
      runtimeSessionId: null,
      errorMessage: null,
      errorCode: null,
    });
    mocks.mockRecordPiCompletedTurn.mockImplementationOnce(() => {
      throw new Error('Pi runtime session id is required');
    });
    const params = baseParams(interactiveOverrides);

    const result = await runPiAgentQuery(params);

    expect(mocks.mockRecordPiCompletedTurn).toHaveBeenCalledWith(
      expect.objectContaining({ runtimeSessionId: null }),
    );
    expect(result?.responseText).toBe('answer survives');
    expect((params.emit as ReturnType<typeof vi.fn>).mock.calls.map((call: any[]) => call[0])).toContainEqual(
      expect.objectContaining({ type: 'complete', stopReason: 'endTurn' }),
    );
  });

  it('does not release the prepared receipt when a post-acceptance canonical transition fails closed', async () => {
    const preflight = vi.fn(() => true);
    const promptResolved = vi.fn(() => true);
    const releaseBeforeAcceptance = vi.fn(() => false);
    mocks.mockPiAgentQuery.mockImplementationOnce(async (input: any) => {
      input.projectSwitchPreflightResult?.(true);
      input.projectSwitchPromptResolved?.();
      return {
        text: 'answer requires canonical transition',
        thinking: '',
        cancelled: false,
        usage: { inputTokens: 1, outputTokens: 1 },
        cost: { totalUsd: 0 },
        piStopReason: 'stop',
        runtimeSessionId: 'pi-runtime-adopted',
        errorMessage: null,
        errorCode: null,
      };
    });
    mocks.mockRecordPiCompletedTurn.mockImplementationOnce(() => {
      throw new Error('canonical transition rejected');
    });
    const params = baseParams({
      ...interactiveOverrides,
      projectSwitchPreflightResult: preflight,
      projectSwitchPromptResolved: promptResolved,
      projectSwitchReleaseBeforeAcceptance: releaseBeforeAcceptance,
      projectSwitchCanonicalTransition: {
        schema: 'orion.pi-project-switch.canonical-transition-input',
        version: 1,
        operationKey: 'a'.repeat(64),
        expectedRuntimeSessionId: 'pi-runtime-old',
        adoptedRuntimeSessionId: 'pi-runtime-adopted',
        turnCount: 2,
        turnsSha256: 'b'.repeat(64),
        seedPayloadSha256: 'c'.repeat(64),
      },
    });

    const result = await runPiAgentQuery(params);
    const events = (params.emit as ReturnType<typeof vi.fn>).mock.calls.map((call: any[]) => call[0]);

    expect(preflight).toHaveBeenCalledWith(true);
    expect(promptResolved).toHaveBeenCalledTimes(1);
    expect(mocks.mockRecordPiCompletedTurn).toHaveBeenCalledWith(
      expect.objectContaining({ runtimeSessionId: 'pi-runtime-adopted' }),
    );
    expect(releaseBeforeAcceptance).not.toHaveBeenCalled();
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'error',
        code: 'PI_AGENT_ERROR',
        message: 'canonical transition rejected',
      }),
    );
    expect(events.find((event: any) => event.type === 'complete')).toBeUndefined();
    expect(result).toBeNull();
  });

  it.each([
    ['cancelled', { text: '', cancelled: true, piStopReason: 'aborted' }, interactiveOverrides],
    ['provider error', { text: 'partial', cancelled: false, piStopReason: 'error', errorMessage: 'failed', errorCode: 'PROVIDER_ERROR' }, interactiveOverrides],
    ['empty result', { text: '', thinking: '', cancelled: false, piStopReason: 'error' }, interactiveOverrides],
    ['pre-provider refusal', { text: '', cancelled: false, errorCode: 'PI_TOOL_SURFACE_MISMATCH' }, interactiveOverrides],
    ['subagent entrypoint', { text: 'ok', cancelled: false, piStopReason: 'stop' }, { ...interactiveOverrides, traceContext: { entrypoint: 'subagent' }, sessionType: 'subagent' }],
    ['utility entrypoint', { text: 'ok', cancelled: false, piStopReason: 'stop' }, { ...interactiveOverrides, traceContext: { entrypoint: 'utility' }, sessionType: 'utility' }],
    ['cron entrypoint', { text: 'ok', cancelled: false, piStopReason: 'stop' }, { ...interactiveOverrides, traceContext: { entrypoint: 'cron' }, sessionType: 'cron' }],
    ['autopilot entrypoint', { text: 'ok', cancelled: false, piStopReason: 'stop' }, { ...interactiveOverrides, traceContext: { entrypoint: 'autopilot' }, sessionType: 'autopilot' }],
    ['bot entrypoint', { text: 'ok', cancelled: false, piStopReason: 'stop' }, { ...interactiveOverrides, traceContext: { entrypoint: 'bot' }, sessionType: 'bot' }],
    ['background session', { text: 'ok', cancelled: false, piStopReason: 'stop' }, { ...interactiveOverrides, sessionType: 'background' }],
    ['no user authority', { text: 'ok', cancelled: false, piStopReason: 'stop' }, { traceContext: { entrypoint: 'chat' }, runPolicyContext: { ...RUN_POLICY_CONTEXT, userAvailable: false } }],
  ])('does not mirror %s', async (_label, partialResult, overrides) => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      thinking: '',
      usage: { inputTokens: 0, outputTokens: 0 },
      cost: { totalUsd: 0 },
      runtimeSessionId: 'pi-real-negative',
      errorMessage: null,
      errorCode: null,
      ...partialResult,
    });

    await runPiAgentQuery(baseParams(overrides));

    expect(mocks.mockRecordPiCompletedTurn).not.toHaveBeenCalled();
  });
});

describe('runPiAgentQuery — memory enrichment on successful top-level Pi turns', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('schedules memory enrichment once after a successful top-level turn', async () => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      text: 'hello from Pi',
      thinking: '',
      cancelled: false,
      usage: { inputTokens: 10, outputTokens: 20 },
      cost: { totalUsd: 0.001 },
      piStopReason: 'stop',
      errorMessage: null,
      errorCode: null,
    });
    const memoryInvoke = vi.fn();
    const memoryBridge = {
      invoke: memoryInvoke,
      handleResult: vi.fn(),
    };
    const params = baseParams({ memoryInvoke, memoryBridge });

    await runPiAgentQuery(params);

    expect(mocks.mockScheduleMemoryEnrichment).toHaveBeenCalledTimes(1);
    expect(mocks.mockScheduleMemoryEnrichment).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: 'hello',
        conversationId: 'conv_test_err_001',
        memoryBridge,
      }),
    );
  });

  it.each([
    ['null result', null, {}],
    [
      'cancelled result',
      {
        text: '',
        thinking: '',
        cancelled: true,
        usage: { inputTokens: 0, outputTokens: 0 },
        cost: { totalUsd: 0 },
        piStopReason: 'aborted',
        errorMessage: null,
        errorCode: null,
      },
      {},
    ],
    [
      'provider error result',
      {
        text: '',
        thinking: '',
        cancelled: false,
        usage: { inputTokens: 0, outputTokens: 0 },
        cost: { totalUsd: 0 },
        piStopReason: 'error',
        errorMessage: 'provider failed',
        errorCode: 'PROVIDER_ERROR',
      },
      {},
    ],
    [
      'subagent session',
      {
        text: 'ok',
        thinking: '',
        cancelled: false,
        usage: { inputTokens: 1, outputTokens: 1 },
        cost: { totalUsd: 0 },
        piStopReason: 'stop',
        errorMessage: null,
        errorCode: null,
      },
      { sessionType: 'subagent' },
    ],
    [
      'utility session',
      {
        text: 'ok',
        thinking: '',
        cancelled: false,
        usage: { inputTokens: 1, outputTokens: 1 },
        cost: { totalUsd: 0 },
        piStopReason: 'stop',
        errorMessage: null,
        errorCode: null,
      },
      { sessionType: 'utility' },
    ],
  ])('does not schedule enrichment for %s', async (_label, result, overrides) => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce(result as any);
    const params = baseParams({
      memoryInvoke: vi.fn(),
      ...overrides,
    });

    await runPiAgentQuery(params);

    expect(mocks.mockScheduleMemoryEnrichment).not.toHaveBeenCalled();
  });

  it('does not schedule enrichment when the memory bridge is absent', async () => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      text: 'hello from Pi',
      thinking: '',
      cancelled: false,
      usage: { inputTokens: 10, outputTokens: 20 },
      cost: { totalUsd: 0.001 },
      piStopReason: 'stop',
      errorMessage: null,
      errorCode: null,
    });

    await runPiAgentQuery(baseParams());

    expect(mocks.mockScheduleMemoryEnrichment).not.toHaveBeenCalled();
  });

  it('does not schedule enrichment for partial visible text that ends in a provider error', async () => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      text: 'partial visible text before the provider failed',
      thinking: '',
      cancelled: false,
      usage: { inputTokens: 10, outputTokens: 20 },
      cost: { totalUsd: 0.001 },
      piStopReason: 'error',
      errorMessage: 'provider failed',
      errorCode: 'PROVIDER_ERROR',
    });
    const params = baseParams({
      memoryInvoke: vi.fn(),
      memoryBridge: { invoke: vi.fn(), handleResult: vi.fn() },
    });

    await runPiAgentQuery(params);

    const events = params.emit.mock.calls.map((call: any[]) => call[0]);
    const terminalEvents = events.filter((event: any) =>
      ['error', 'cancelled', 'complete'].includes(event?.type),
    );
    expect(terminalEvents).toHaveLength(1);
    expect(terminalEvents[0]).toMatchObject({
      type: 'complete',
      stopReason: 'error',
    });
    expect(mocks.mockScheduleMemoryEnrichment).not.toHaveBeenCalled();
  });
});

describe('runPiAgentQuery — VAL-B4 userMessageTracked', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('emits userMessageTracked once at query entry, BEFORE piAgentQuery is invoked', async () => {
    let emitCallsAtPiQueryEntry = 0;
    const emit = vi.fn();
    mocks.mockPiAgentQuery.mockImplementationOnce(async () => {
      // Snapshot how many emits fired BEFORE piAgentQuery ran.
      emitCallsAtPiQueryEntry = emit.mock.calls.length;
      return {
        text: 'ok',
        thinking: '',
        cancelled: false,
        usage: { inputTokens: 1, outputTokens: 1 },
        cost: { totalUsd: 0 },
        piStopReason: 'stop',
        errorMessage: null,
        errorCode: null,
      };
    });

    await runPiAgentQuery(baseParams({ emit }));

    const umtCalls = emit.mock.calls
      .map((c: unknown[]) => c[0] as any)
      .filter((e: any) => e?.type === 'userMessageTracked');
    expect(umtCalls).toHaveLength(1);
    const evt = umtCalls[0];
    expect(typeof evt.userMessageId).toBe('string');
    expect(evt.userMessageId.length).toBeGreaterThan(0);
    expect(typeof evt.timestamp).toBe('number');
    expect(evt.id).toBe('req_test_err_001');
    // userMessageTracked must fire BEFORE the piAgentQuery call so the
    // frontend sees it before any text/thinking/tool events stream in.
    expect(emitCallsAtPiQueryEntry).toBeGreaterThanOrEqual(1);
  });

  it('emits userMessageTracked even when piAgentQuery returns null (early failure)', async () => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce(null);
    const emit = vi.fn();
    await runPiAgentQuery(baseParams({ emit }));
    const umtCalls = emit.mock.calls
      .map((c: unknown[]) => c[0] as any)
      .filter((e: any) => e?.type === 'userMessageTracked');
    expect(umtCalls).toHaveLength(1);
  });
});

describe('runPiAgentQuery — VAL-B1 safety-net final usageUpdate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('emits final usageUpdate immediately before complete on happy path', async () => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      text: 'hello',
      thinking: '',
      cancelled: false,
      usage: { inputTokens: 100, outputTokens: 50 },
      cost: { totalUsd: 0.001 },
      piStopReason: 'stop',
      errorMessage: null,
      errorCode: null,
    });
    const emit = vi.fn();
    await runPiAgentQuery(baseParams({ emit }));

    // Find indices of the final usageUpdate and the complete event.
    const calls = emit.mock.calls.map((c: any) => c[0]);
    const usageIdx = calls
      .map((e: any, i: number) => (e.type === 'usageUpdate' ? i : -1))
      .filter((i: number) => i >= 0);
    const completeIdx = calls.findIndex((e: any) => e.type === 'complete');

    expect(usageIdx.length).toBeGreaterThanOrEqual(1);
    expect(completeIdx).toBeGreaterThan(0);
    // The LAST usageUpdate must precede the complete emit.
    const lastUsageIdx = usageIdx[usageIdx.length - 1];
    expect(lastUsageIdx).toBeLessThan(completeIdx);
    // And it must carry the canonical output token total.
    expect(calls[lastUsageIdx]).toMatchObject({
      type: 'usageUpdate',
      outputTokens: 50,
    });
  });

  it('emits final usageUpdate before terminal complete on empty-result error path', async () => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      text: '',
      thinking: '',
      cancelled: false,
      usage: { inputTokens: 30, outputTokens: 5 },
      cost: { totalUsd: 0 },
      piStopReason: 'error',
      errorMessage: 'Safety filter',
      errorCode: 'SAFETY_FILTER',
    });
    const emit = vi.fn();
    await runPiAgentQuery(baseParams({ emit }));

    const calls = emit.mock.calls.map((c: any) => c[0]);
    const usageIdx = calls
      .map((e: any, i: number) => (e.type === 'usageUpdate' ? i : -1))
      .filter((i: number) => i >= 0);
    const completeIdx = calls.findIndex((e: any) => e.type === 'complete');

    expect(usageIdx.length).toBeGreaterThanOrEqual(1);
    expect(completeIdx).toBeGreaterThan(0);
    const lastUsageIdx = usageIdx[usageIdx.length - 1];
    expect(lastUsageIdx).toBeLessThan(completeIdx);
    expect(calls[lastUsageIdx]).toMatchObject({
      type: 'usageUpdate',
      outputTokens: 5,
    });
  });

  it('complete carries occupancy in inputTokens + zeroed cache fields; tokenCount/finalOutput stay actual usage', async () => {
    // pi-context-gauge-undercount fix: the agentResult carries an absolute
    // current-window occupancy (contextTokens) distinct from the actual
    // per-turn usage. The complete event's inputTokens must be the occupancy
    // (50000) so the composer gauge matches Claude, while tokenCount must
    // reflect ACTUAL usage (input 10 + output 5 = 15).
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      text: 'hello',
      thinking: '',
      cancelled: false,
      usage: { inputTokens: 10, outputTokens: 5 },
      contextTokens: 50000,
      cost: { totalUsd: 0.001 },
      piStopReason: 'stop',
      errorMessage: null,
      errorCode: null,
    });
    const emit = vi.fn();
    await runPiAgentQuery(baseParams({ emit }));

    const complete = emit.mock.calls.map((c: any) => c[0]).find((e: any) => e.type === 'complete');
    expect(complete).toBeTruthy();
    // Gauge = occupancy.
    expect(complete.inputTokens).toBe(50000);
    expect(complete.cacheReadTokens).toBe(0);
    expect(complete.cacheCreationTokens).toBe(0);
    // tokenCount = actual input + output, NOT occupancy.
    expect(complete.tokenCount).toBe(15);
    expect(complete.outputTokens).toBe(5);
  });

  it('complete inputTokens falls back to actual usage when agentResult.contextTokens is absent', async () => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      text: 'hello',
      thinking: '',
      cancelled: false,
      usage: { inputTokens: 100, outputTokens: 50 },
      // contextTokens intentionally omitted (null occupancy).
      cost: { totalUsd: 0.001 },
      piStopReason: 'stop',
      errorMessage: null,
      errorCode: null,
    });
    const emit = vi.fn();
    await runPiAgentQuery(baseParams({ emit }));

    const complete = emit.mock.calls.map((c: any) => c[0]).find((e: any) => e.type === 'complete');
    expect(complete).toBeTruthy();
    // Fallback to actual uncached input usage (100).
    expect(complete.inputTokens).toBe(100);
    expect(complete.cacheReadTokens).toBe(0);
    expect(complete.cacheCreationTokens).toBe(0);
    expect(complete.tokenCount).toBe(150);
  });

  it('does NOT emit safety-net usageUpdate when outputTokens is 0', async () => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      text: 'no tokens',
      thinking: '',
      cancelled: false,
      usage: { inputTokens: 10, outputTokens: 0 },
      cost: { totalUsd: 0 },
      piStopReason: 'stop',
      errorMessage: null,
      errorCode: null,
    });
    const emit = vi.fn();
    await runPiAgentQuery(baseParams({ emit }));
    const usageCalls = emit.mock.calls
      .map((c: any) => c[0])
      .filter((e: any) => e.type === 'usageUpdate');
    expect(usageCalls).toHaveLength(0);
  });
});

describe('runPiAgentQuery — orion-anthropic contextWindow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const okResult = {
    text: 'ok',
    thinking: '',
    cancelled: false,
    usage: { inputTokens: 5, outputTokens: 5 },
    cost: { totalUsd: 0.0001 },
    piStopReason: 'stop',
    errorMessage: null,
    errorCode: null,
  };

  it('complete.contextWindow is 200000 for a bare orion-anthropic route', async () => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({ ...okResult });
    const emit = vi.fn();
    await runPiAgentQuery(
      baseParams({
        emit,
        route: {
          engine: 'pi',
          provider: 'orion-anthropic',
          modelId: 'claude-sonnet-4-6',
          wants1M: false,
        },
      }),
    );
    const complete = emit.mock.calls.map((c: any) => c[0]).find((e: any) => e.type === 'complete');
    expect(complete).toBeTruthy();
    expect(complete.contextWindow).toBe(200_000);
  });

  it('complete.contextWindow is 1000000 for a wants1M orion-anthropic route', async () => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({ ...okResult });
    const emit = vi.fn();
    await runPiAgentQuery(
      baseParams({
        emit,
        route: {
          engine: 'pi',
          provider: 'orion-anthropic',
          modelId: 'claude-sonnet-4-6',
          wants1M: true,
        },
      }),
    );
    const complete = emit.mock.calls.map((c: any) => c[0]).find((e: any) => e.type === 'complete');
    expect(complete).toBeTruthy();
    expect(complete.contextWindow).toBe(1_000_000);
  });

  it('the empty-result terminal complete carries the same orion-anthropic window (both emit paths agree)', async () => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      ...okResult,
      text: '',
      piStopReason: 'error',
    });
    const emit = vi.fn();
    await runPiAgentQuery(
      baseParams({
        emit,
        route: {
          engine: 'pi',
          provider: 'orion-anthropic',
          modelId: 'claude-opus-4-8',
          wants1M: true,
        },
      }),
    );
    const complete = emit.mock.calls.map((c: any) => c[0]).find((e: any) => e.type === 'complete');
    expect(complete).toBeTruthy();
    expect(complete.contextWindow).toBe(1_000_000);
  });
});

describe('runPiAgentQuery — VAL-C1 apiTurnTracker plumbing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('creates a fresh apiTurnTracker and passes it (with langfuseDeps) into piAgentQuery', async () => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({
      text: 'ok',
      thinking: '',
      cancelled: false,
      usage: { inputTokens: 5, outputTokens: 5 },
      cost: { totalUsd: 0.0001 },
      piStopReason: 'stop',
      errorMessage: null,
      errorCode: null,
    });
    const startObservation = vi.fn().mockReturnValue({ end: vi.fn() });
    const langfuseDeps = { enabled: true, startObservation };

    await runPiAgentQuery(baseParams({ langfuseDeps }));

    expect(mocks.mockPiAgentQuery).toHaveBeenCalledTimes(1);
    const callArg = mocks.mockPiAgentQuery.mock.calls[0][0];
    // VAL-C1 plumbing assertions:
    expect(callArg.langfuseDeps).toBe(langfuseDeps);
    expect(callArg.apiTurnTracker).toBeDefined();
    expect(callArg.apiTurnTracker.turnIndex).toBe(0);
    expect(callArg.apiTurnTracker.currentTurnSpan).toBeNull();
    // Shape matches createApiTurnTracker() in langfuse-helpers.mjs:
    expect(callArg.apiTurnTracker).toMatchObject({
      turnIndex: 0,
      currentTurnSpan: null,
      currentTurnStartTime: null,
      currentTurnInputTokens: 0,
      currentTurnCacheCreation: 0,
      currentTurnCacheRead: 0,
    });
  });

  it('uses a new tracker per query (no cross-query leakage)', async () => {
    mocks.mockPiAgentQuery.mockResolvedValue({
      text: 'ok',
      thinking: '',
      cancelled: false,
      usage: { inputTokens: 1, outputTokens: 1 },
      cost: { totalUsd: 0 },
      piStopReason: 'stop',
      errorMessage: null,
      errorCode: null,
    });

    await runPiAgentQuery(baseParams());
    await runPiAgentQuery(baseParams());

    expect(mocks.mockPiAgentQuery).toHaveBeenCalledTimes(2);
    const tracker1 = mocks.mockPiAgentQuery.mock.calls[0][0].apiTurnTracker;
    const tracker2 = mocks.mockPiAgentQuery.mock.calls[1][0].apiTurnTracker;
    expect(tracker1).not.toBe(tracker2);
  });
});

// ---------------------------------------------------------------------------
// Spec 6 fix round (SPEC6-GATE-1 / SPEC6-GATE-4): the lifecycle is the
// SINGLE per-turn reporter — these are the first tests to cross the
// host→lifecycle boundary for the billing prefix, plus the structural
// suppress for entrypoints that must stay unbilled (ccw).
// ---------------------------------------------------------------------------
describe('runPiAgentQuery — usage reporting prefix (Spec 6 GATE-1/GATE-4)', () => {
  const usageResult = {
    text: 'ok',
    thinking: '',
    cancelled: false,
    usage: { inputTokens: 10, outputTokens: 5 },
    cost: { totalUsd: 0.01 },
    piStopReason: 'stop',
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("usageReportPrefix 'cron-pi' reaches the usage-reporter as requestIdPrefix (GATE-4)", async () => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({ ...usageResult });
    await runPiAgentQuery(baseParams({ usageReportPrefix: 'cron-pi' }));
    expect(mocks.mockReportPiUsage).toHaveBeenCalledTimes(1);
    expect(mocks.mockReportPiUsage.mock.calls[0][0]).toMatchObject({
      requestIdPrefix: 'cron-pi',
      inputTokens: 10,
      outputTokens: 5,
    });
  });

  it('default (null/omitted) reports WITHOUT a requestIdPrefix key (interactive pi default — unchanged)', async () => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({ ...usageResult });
    await runPiAgentQuery(baseParams());
    expect(mocks.mockReportPiUsage).toHaveBeenCalledTimes(1);
    expect('requestIdPrefix' in mocks.mockReportPiUsage.mock.calls[0][0]).toBe(false);
  });

  it('usageReportPrefix false suppresses the report entirely — ZERO reportPiUsage calls (GATE-1 structural ccw unbilled)', async () => {
    mocks.mockPiAgentQuery.mockResolvedValueOnce({ ...usageResult });
    const result = (await runPiAgentQuery(
      baseParams({ usageReportPrefix: false }),
    )) as Record<string, unknown>;
    expect(mocks.mockReportPiUsage).not.toHaveBeenCalled();
    // Result enrichment (cost/token fields on the returned data) survives —
    // only the BILLING report is suppressed.
    expect(result.costUsd).toBe(0.01);
    expect(result.inputTokens).toBe(10);
  });
});

// ─── Spec 7 (B3/M4) — the complete event surfaces the REAL Pi session id ───
describe('runPiAgentQuery — runtimeSessionId on complete (Spec 7 B3, M4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('threads agentResult.runtimeSessionId onto the terminal complete; sessionId stays the conversationId (compat)', async () => {
    mocks.mockPiAgentQuery.mockResolvedValue({
      text: 'answer',
      thinking: '',
      cancelled: false,
      usage: { inputTokens: 10, outputTokens: 5 },
      cost: { totalUsd: 0.001 },
      piStopReason: 'stop',
      runtimeSessionId: 'pi-real-42',
    });
    const params = baseParams();
    await runPiAgentQuery(params);
    const complete = (params.emit as ReturnType<typeof vi.fn>).mock.calls
      .map((c: any[]) => c[0])
      .find((e: any) => e?.type === 'complete');
    expect(complete).toBeTruthy();
    expect(complete.runtimeSessionId).toBe('pi-real-42');
    expect(complete.sessionId).toBe('conv_test_err_001');
  });

  it('B4: the classifier-stamped options bag rides the complete (runtimeKind + legacySdkSessionId)', async () => {
    mocks.mockPiAgentQuery.mockResolvedValue({
      text: 'converted answer',
      thinking: '',
      cancelled: false,
      usage: { inputTokens: 4, outputTokens: 2 },
      cost: { totalUsd: 0 },
      piStopReason: 'stop',
      runtimeSessionId: 'pi-seeded-1',
    });
    const params = baseParams({
      options: {
        conversationId: 'conv_test_err_001',
        runtimeKind: 'legacy',
        legacySdkSessionId: 'sdk-legacy-4',
      },
    });
    await runPiAgentQuery(params);
    const complete = (params.emit as ReturnType<typeof vi.fn>).mock.calls
      .map((c: any[]) => c[0])
      .find((e: any) => e?.type === 'complete');
    expect(complete.runtimeKind).toBe('legacy');
    expect(complete.legacySdkSessionId).toBe('sdk-legacy-4');
  });

  it('the EMPTY_QUERY_RESULT terminal complete carries it too (null-safe when absent)', async () => {
    mocks.mockPiAgentQuery.mockResolvedValue({
      ...emptyTextResult,
      runtimeSessionId: 'pi-real-empty-7',
    });
    const params = baseParams();
    await runPiAgentQuery(params);
    const complete = (params.emit as ReturnType<typeof vi.fn>).mock.calls
      .map((c: any[]) => c[0])
      .find((e: any) => e?.type === 'complete');
    expect(complete).toBeTruthy();
    expect(complete.runtimeSessionId).toBe('pi-real-empty-7');

    // Absent on the agent result → null (never undefined-key drift).
    (params.emit as ReturnType<typeof vi.fn>).mockClear();
    mocks.mockPiAgentQuery.mockResolvedValue({ ...emptyTextResult });
    await runPiAgentQuery(baseParams({ emit: params.emit }));
    const complete2 = (params.emit as ReturnType<typeof vi.fn>).mock.calls
      .map((c: any[]) => c[0])
      .find((e: any) => e?.type === 'complete');
    expect(complete2.runtimeSessionId ?? null).toBeNull();
  });
});

// ─── Spec 7 (D3/M16) — traceContext merges into the root span (runtime: pi) ───
describe('runPiAgentQuery — traceContext → Langfuse root span (Spec 7 D3)', () => {
  it('merges the host traceContext into span metadata with runtime "pi"', async () => {
    mocks.mockPiAgentQuery.mockResolvedValue({
      text: 'traced answer',
      thinking: '',
      cancelled: false,
      usage: { inputTokens: 3, outputTokens: 2 },
      cost: { totalUsd: 0 },
      piStopReason: 'stop',
    });
    const startObservation = vi.fn(() => ({ end: vi.fn() }));
    const traceContext = {
      runtime: 'pi',
      provider: 'google',
      modelId: 'gemini-3.1-pro-preview',
      entrypoint: 'chat',
      authorityFingerprint: 'auth-fp-1',
      executionFingerprint: 'exec-fp-1',
      contextVariant: 'base',
      authRoute: 'pooled-proxy',
      packageManifestDigest: 'sha256-abc',
      mcpSurfaceDigest: 'digest-1',
      cacheDisposition: 'fresh',
      cacheInvalidationReason: null,
      parentRunId: null,
      cronJobId: 'job_123',
      cronJobName: 'Nightly Sync',
      cronExecutionMode: 'agent',
    };
    const params = baseParams({
      langfuseDeps: { enabled: true, startObservation },
      traceContext,
    });
    await runPiAgentQuery(params);
    expect(startObservation).toHaveBeenCalledTimes(1);
    const [, payload] = startObservation.mock.calls[0]!;
    expect(payload.metadata).toMatchObject({ runtime: 'pi', ...traceContext });
  });

  it('flag-off Claude traces untouched: absent traceContext keeps the legacy metadata shape', async () => {
    mocks.mockPiAgentQuery.mockResolvedValue({
      text: 'plain answer',
      thinking: '',
      cancelled: false,
      usage: { inputTokens: 1, outputTokens: 1 },
      cost: { totalUsd: 0 },
      piStopReason: 'stop',
    });
    const startObservation = vi.fn(() => ({ end: vi.fn() }));
    await runPiAgentQuery(baseParams({ langfuseDeps: { enabled: true, startObservation } }));
    const [, payload] = startObservation.mock.calls[0]!;
    expect(payload.metadata).toMatchObject({ engine: 'pi-agent', provider: 'google' });
    expect('runtime' in payload.metadata).toBe(false);
  });
});
