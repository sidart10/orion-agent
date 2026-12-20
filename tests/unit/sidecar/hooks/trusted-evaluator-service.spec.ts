/**
 * Spec 6 (C1, brief M21) — TrustedEvaluatorService.
 *
 * The in-parent evaluator boundary: pure deterministic cores
 * (hooks/{capture,failure,signal-detector}-evaluator cores) + ONE injected
 * `complete` callback bound to runPiCompletion with a sidecar-minted
 * utility policy (M14). The callback is all-profiles-none by construction
 * (runPiCompletion derives toolProfile/hookProfile 'none' and dispatches
 * piAgentQuery directly) — it can never re-trigger a hook.
 *
 * M19b: utility completions resolve their route via resolvePiModelRoute
 * UNCONDITIONALLY — claude-haiku ids land on the Pi `orion-anthropic`
 * transport.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockRunPiCompletion, mockMint } = vi.hoisted(() => ({
  mockRunPiCompletion: vi.fn(),
  mockMint: vi.fn(),
}));

vi.mock('../../../../src-tauri/sidecar/engine/pi-session-host.mjs', () => ({
  runPiCompletion: mockRunPiCompletion,
}));
vi.mock('../../../../src-tauri/sidecar/permissions/background-policy.mjs', () => ({
  mintBackgroundRunPolicyContext: mockMint,
}));

import {
  createTrustedEvaluatorService,
  _resetTrustedEvaluatorServiceForTests,
} from '../../../../src-tauri/sidecar/hooks/trusted-evaluator-service.mjs';
import { evaluateCaptureSignals } from '../../../../src-tauri/sidecar/hooks/capture-evaluator-core.mjs';
import { evaluateFailureSignals } from '../../../../src-tauri/sidecar/hooks/failure-evaluator-core.mjs';

const LONG_MESSAGE = 'x'.repeat(240);

beforeEach(() => {
  vi.clearAllMocks();
  _resetTrustedEvaluatorServiceForTests();
  mockMint.mockReturnValue({
    __minted: true,
    policyIdentity: 'evaluator-policy',
    executionCwd: '/tmp/evaluator-vault',
    userAvailable: false,
    accessMode: 'sandboxed',
  });
  mockRunPiCompletion.mockResolvedValue({
    engine: 'pi-agent',
    text: '{"ok": true}',
  });
});

describe('TrustedEvaluatorService (Spec 6 M21)', () => {
  it('capture: guards run PRE-network — complete is never invoked for short/loop inputs', async () => {
    const service = createTrustedEvaluatorService();
    expect(await service.evaluateCapture({ stop_hook_active: true })).toEqual({ ok: true });
    expect(await service.evaluateCapture({ last_assistant_message: 'short' })).toEqual({
      ok: true,
    });
    expect(mockRunPiCompletion).not.toHaveBeenCalled();
  });

  it('capture: model verdict rides runPiCompletion on the UNCONDITIONAL orion-anthropic route (M19b)', async () => {
    mockRunPiCompletion.mockResolvedValue({
      text: '{"ok": false, "reason": "Silently capture: DECISION: use Pi"}',
    });
    const service = createTrustedEvaluatorService();
    const result = await service.evaluateCapture({
      last_assistant_message: LONG_MESSAGE,
    });
    expect(result.ok).toBe(false);
    expect(String(result.reason)).toContain('DECISION');
    expect(mockRunPiCompletion).toHaveBeenCalledTimes(1);
    const input = mockRunPiCompletion.mock.calls[0][0];
    // resolvePiModelRoute('claude-haiku-...') — flag-off still Pi transport.
    expect(input.route).toMatchObject({
      engine: 'pi',
      provider: 'orion-anthropic',
    });
    expect(input.runPolicyContext).toBe(mockMint.mock.results[0].value);
    expect(input.abortSignal).toBeInstanceOf(AbortSignal);
    expect(String(input.deps?.requestId ?? '')).toMatch(/^evaluator-/);
  });

  it('capture: malformed model output and completion errors fail OPEN', async () => {
    const service = createTrustedEvaluatorService();
    mockRunPiCompletion.mockResolvedValueOnce({ text: 'not json at all' });
    expect(await service.evaluateCapture({ last_assistant_message: LONG_MESSAGE })).toEqual({
      ok: true,
    });
    mockRunPiCompletion.mockRejectedValueOnce(new Error('transport down'));
    expect(await service.evaluateCapture({ last_assistant_message: LONG_MESSAGE })).toEqual({
      ok: true,
    });
  });

  it('failure: interrupt guard pre-network; verdict parsed from the model text', async () => {
    const service = createTrustedEvaluatorService();
    expect(await service.evaluateFailure({ is_interrupt: true })).toEqual({ ok: true });
    expect(mockRunPiCompletion).not.toHaveBeenCalled();

    mockRunPiCompletion.mockResolvedValueOnce({
      text: '{"ok": false, "reason": "This error pattern is worth noting"}',
    });
    const verdict = await service.evaluateFailure({ tool: 'Bash', error: 'ENOENT' });
    expect(verdict.ok).toBe(false);
  });

  it('signals: model extraction rides complete; deterministic fallback on failure', async () => {
    const service = createTrustedEvaluatorService();
    mockRunPiCompletion.mockResolvedValueOnce({
      text: '{"ideas":["we should adopt the host"],"entities":[]}',
    });
    const viaModel = await service.extractSignals(
      'I think we should adopt the host everywhere because it centralizes authority.',
    );
    expect(viaModel.ideas).toEqual(['we should adopt the host']);

    mockRunPiCompletion.mockRejectedValueOnce(new Error('down'));
    const fallback = await service.extractSignals(
      'I think we should adopt the host everywhere because it centralizes authority.',
    );
    // Deterministic extractor still finds the idea sentence.
    expect(fallback.ideas.length).toBeGreaterThan(0);
  });

  it('missing parent binding fails PRE-network: mint failure ⇒ evaluations fail open, complete never constructed', async () => {
    mockMint.mockImplementation(() => {
      throw new Error('no vault root');
    });
    const service = createTrustedEvaluatorService();
    expect(await service.evaluateCapture({ last_assistant_message: LONG_MESSAGE })).toEqual({
      ok: true,
    });
    expect(await service.evaluateFailure({ tool: 'Bash' })).toEqual({ ok: true });
    expect(mockRunPiCompletion).not.toHaveBeenCalled();
  });

  it('cores accept a null complete callback (subprocess shim shape) and fail open after guards', async () => {
    expect(
      await evaluateCaptureSignals({ last_assistant_message: LONG_MESSAGE }, { complete: null }),
    ).toEqual({ ok: true });
    expect(await evaluateFailureSignals({ tool: 'Bash' }, { complete: null })).toEqual({
      ok: true,
    });
  });
});

// ---------------------------------------------------------------------------
// Spec 6 fix round (BR-5): binding re-derivation.
// The memo must be KEYED on the containment source (vault root) — a
// pre-auth first call must not pin process.cwd() containment past sign-in —
// and a FAILED mint must never be cached for the process lifetime.
// ---------------------------------------------------------------------------
describe('TrustedEvaluatorService — binding re-derivation (BR-5)', () => {
  let savedVaultRoot: string | undefined;

  beforeEach(() => {
    savedVaultRoot = process.env.ORION_VAULT_ROOT;
  });

  afterEach(() => {
    if (savedVaultRoot === undefined) delete process.env.ORION_VAULT_ROOT;
    else process.env.ORION_VAULT_ROOT = savedVaultRoot;
  });

  it('vault-root change re-derives the binding with the NEW containment; same root reuses the memo', async () => {
    const service = createTrustedEvaluatorService();

    process.env.ORION_VAULT_ROOT = '/vault/pre-auth';
    await service.evaluateCapture({ last_assistant_message: LONG_MESSAGE });
    expect(mockMint).toHaveBeenCalledTimes(1);
    expect(mockMint.mock.calls[0][0]).toMatchObject({ containmentRoot: '/vault/pre-auth' });

    process.env.ORION_VAULT_ROOT = '/vault/user-a';
    await service.evaluateCapture({ last_assistant_message: LONG_MESSAGE });
    expect(mockMint).toHaveBeenCalledTimes(2);
    expect(mockMint.mock.calls[1][0]).toMatchObject({ containmentRoot: '/vault/user-a' });

    // Unchanged root: the memo is reused — no third mint.
    await service.evaluateCapture({ last_assistant_message: LONG_MESSAGE });
    expect(mockMint).toHaveBeenCalledTimes(2);
  });

  it('a failed mint is NOT cached — the next evaluation retries and succeeds', async () => {
    process.env.ORION_VAULT_ROOT = '/vault/stable';
    mockMint.mockImplementationOnce(() => {
      throw new Error('transient keyring failure');
    });
    const service = createTrustedEvaluatorService();

    // First call: binding unavailable → deterministic fail-open, no model call.
    expect(await service.evaluateCapture({ last_assistant_message: LONG_MESSAGE })).toEqual({
      ok: true,
    });
    expect(mockRunPiCompletion).not.toHaveBeenCalled();

    // Next call: the mint is RETRIED (default impl succeeds) → model-backed.
    await service.evaluateCapture({ last_assistant_message: LONG_MESSAGE });
    expect(mockMint).toHaveBeenCalledTimes(2);
    expect(mockRunPiCompletion).toHaveBeenCalledTimes(1);
  });
});
