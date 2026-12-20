/**
 * Spec 6 (C2, brief M19b/M20.3) — title generation via runPiCompletion.
 *
 * The raw Worker-proxy fetch moves onto the Pi utility transport
 * (adaptation 7 — unconditional, not flag-gated): route resolved via
 * resolvePiModelRoute (claude-haiku → orion-anthropic even flag-off),
 * authority from the sidecar mint, timeout via AbortSignal. Output
 * equivalence: the titleGenerated emit + cleaning rules (quote strip,
 * trailing-dot strip, ≤80 chars) are byte-identical on fixture responses.
 * Billing (M20.3): metering stays server-side `proxy-` — NO client-side
 * report fires (runPiCompletion never enters the lifecycle reporter and
 * reportPiUsage skips orion-anthropic unconditionally anyway).
 * Legacy gating preserved: no env pair / direct-API mode ⇒ disabled, no
 * transport constructed.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockRunPiCompletion, mockMint, mockEmit, mockReportPiUsage } = vi.hoisted(() => ({
  mockRunPiCompletion: vi.fn(),
  mockMint: vi.fn(),
  mockEmit: vi.fn(),
  mockReportPiUsage: vi.fn(),
}));

vi.mock('../../../../src-tauri/sidecar/engine/pi-session-host.mjs', () => ({
  runPiCompletion: mockRunPiCompletion,
}));
vi.mock('../../../../src-tauri/sidecar/permissions/background-policy.mjs', () => ({
  mintBackgroundRunPolicyContext: mockMint,
}));
vi.mock('../../../../src-tauri/sidecar/protocol/emit.mjs', () => ({
  emit: mockEmit,
  log: vi.fn(),
}));
vi.mock('../../../../src-tauri/sidecar/usage-reporter.mjs', () => ({
  reportPiUsage: mockReportPiUsage,
}));

import { generateTitle } from '../../../../src-tauri/sidecar/query/title-generator.mjs';

const ENV_KEYS = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN'];
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  process.env.ANTHROPIC_BASE_URL = 'https://orion-proxy.example/anthropic';
  process.env.ANTHROPIC_AUTH_TOKEN = 'token-123';
  mockMint.mockReturnValue({
    __minted: true,
    policyIdentity: 'utility-policy',
    executionCwd: '/tmp/title-vault',
    userAvailable: false,
    accessMode: 'sandboxed',
  });
  mockRunPiCompletion.mockResolvedValue({ engine: 'pi-agent', text: 'My Great Title' });
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

describe('generateTitle via runPiCompletion (Spec 6 C2)', () => {
  it('emits titleGenerated from the Pi utility transport on the unconditional orion-anthropic route', async () => {
    await generateTitle('req-1', 'Plan my trip to Kyoto', 'Sure — here is a plan...');

    expect(mockRunPiCompletion).toHaveBeenCalledTimes(1);
    const input = mockRunPiCompletion.mock.calls[0][0];
    expect(input.route).toMatchObject({ engine: 'pi', provider: 'orion-anthropic' });
    expect(input.runPolicyContext).toBe(mockMint.mock.results[0].value);
    expect(input.abortSignal).toBeInstanceOf(AbortSignal);
    expect(String(input.prompt)).toContain('Plan my trip to Kyoto');

    expect(mockEmit).toHaveBeenCalledWith({
      type: 'titleGenerated',
      id: 'req-1',
      title: 'My Great Title',
    });
    // M20.3 — metering stays server-side proxy-; zero client reports.
    expect(mockReportPiUsage).not.toHaveBeenCalled();
  });

  it('output equivalence: quote/trailing-dot cleaning preserved on fixture responses', async () => {
    mockRunPiCompletion.mockResolvedValueOnce({ text: '"Quoted Title."' });
    await generateTitle('req-2', 'u', 'a');
    expect(mockEmit).toHaveBeenCalledWith({
      type: 'titleGenerated',
      id: 'req-2',
      title: 'Quoted Title',
    });
  });

  it('rejects over-length titles (no emit) — legacy validity rule preserved', async () => {
    mockRunPiCompletion.mockResolvedValueOnce({ text: 'x'.repeat(120) });
    await generateTitle('req-3', 'u', 'a');
    expect(mockEmit).not.toHaveBeenCalled();
  });

  it('legacy gating preserved: no env pair ⇒ disabled, no transport constructed', async () => {
    delete process.env.ANTHROPIC_BASE_URL;
    await generateTitle('req-4', 'u', 'a');
    expect(mockRunPiCompletion).not.toHaveBeenCalled();
    expect(mockEmit).not.toHaveBeenCalled();
  });

  it('legacy gating preserved: direct API mode ⇒ disabled', async () => {
    process.env.ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
    await generateTitle('req-5', 'u', 'a');
    expect(mockRunPiCompletion).not.toHaveBeenCalled();
  });

  it('completion errors fail silent (fire-and-forget contract)', async () => {
    mockRunPiCompletion.mockRejectedValueOnce(new Error('transport down'));
    await expect(generateTitle('req-6', 'u', 'a')).resolves.toBeUndefined();
    expect(mockEmit).not.toHaveBeenCalled();
  });
});
