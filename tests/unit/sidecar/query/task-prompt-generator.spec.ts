/**
 * Spec 6 (C2, brief M19b/M20.3) — task-prompt generation via
 * runPiCompletion (adaptation 7 — unconditional Pi utility transport).
 *
 * Output equivalence: generated text passes through untrimmed-of-content;
 * every legacy fallback (missing env, direct API, empty response,
 * transport error) still returns the template fallback. The fixed
 * SYSTEM_PROMPT rides deps.systemPrompt into runPiCompletion. Billing
 * stays server-side `proxy-` (no client report).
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

import { generateTaskPrompt } from '../../../../src-tauri/sidecar/query/task-prompt-generator.mjs';

const ENV_KEYS = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN'];
const savedEnv: Record<string, string | undefined> = {};

const TASK = { title: 'Research venues', description: 'Find 3 options', sourcePath: undefined };

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  process.env.ANTHROPIC_BASE_URL = 'https://orion-proxy.example/anthropic';
  process.env.ANTHROPIC_AUTH_TOKEN = 'token-123';
  mockMint.mockReturnValue({
    __minted: true,
    policyIdentity: 'utility-policy',
    executionCwd: '/tmp/task-vault',
    userAvailable: false,
    accessMode: 'sandboxed',
  });
  mockRunPiCompletion.mockResolvedValue({
    engine: 'pi-agent',
    text: 'Objective: research three venues near the office...',
  });
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

describe('generateTaskPrompt via runPiCompletion (Spec 6 C2)', () => {
  it('returns the generated prompt from the Pi utility transport (orion-anthropic route, system prompt threaded)', async () => {
    const result = await generateTaskPrompt(TASK, undefined);
    expect(result).toContain('Objective: research three venues');

    expect(mockRunPiCompletion).toHaveBeenCalledTimes(1);
    const input = mockRunPiCompletion.mock.calls[0][0];
    expect(input.route).toMatchObject({ engine: 'pi', provider: 'orion-anthropic' });
    expect(input.runPolicyContext).toBe(mockMint.mock.results[0].value);
    expect(input.abortSignal).toBeInstanceOf(AbortSignal);
    expect(String(input.deps?.systemPrompt ?? '')).toContain('prompt engineer');
    expect(String(input.prompt)).toContain('Research venues');
  });

  it('falls back to the template when the env pair is missing (legacy gating)', async () => {
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    const result = await generateTaskPrompt(TASK, undefined);
    expect(mockRunPiCompletion).not.toHaveBeenCalled();
    expect(result).toContain('Research venues');
  });

  it('falls back to the template in direct API mode (legacy gating)', async () => {
    process.env.ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
    const result = await generateTaskPrompt(TASK, undefined);
    expect(mockRunPiCompletion).not.toHaveBeenCalled();
    expect(result).toContain('Research venues');
  });

  it('falls back to the template on empty responses and transport errors', async () => {
    mockRunPiCompletion.mockResolvedValueOnce({ text: '' });
    expect(await generateTaskPrompt(TASK, undefined)).toContain('Research venues');
    mockRunPiCompletion.mockRejectedValueOnce(new Error('down'));
    expect(await generateTaskPrompt(TASK, undefined)).toContain('Research venues');
  });
});
