/**
 * Spec 6 (B3/B4) — background entrypoints enter the PiSessionHost with REAL
 * minted authority (integration; mega-plan Task 9).
 *
 * Unlike the unit suites (which stub background-policy), this spec runs the
 * REAL mint: the executor must hand runPiSession a branded, trusted,
 * no-user RunPolicyContext (Contract 3 — minted in-process), a namespaced
 * conversation id, the typed background canUseTool closure, and the
 * 'cron-pi' billing prefix. The host itself is mocked at the module seam —
 * the full host construction is covered by its own suites.
 */

import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { mockSpawn, mockRunPiSession } = vi.hoisted(() => ({
  mockSpawn: vi.fn(),
  mockRunPiSession: vi.fn(),
}));

vi.mock('child_process', () => ({
  spawn: mockSpawn,
  default: { spawn: mockSpawn },
}));
vi.mock('../../../src-tauri/sidecar/engine/pi-session-host.mjs', () => ({
  runPiSession: mockRunPiSession,
}));
// Keep the cron system prompt light (no prompts dir dependency).
vi.mock('../../../src-tauri/sidecar/prompts/loader.mjs', () => ({
  loadFullSystemPrompt: vi.fn().mockReturnValue('personality'),
  loadToolsDoc: vi.fn().mockReturnValue('tools'),
}));
vi.mock('../../../src-tauri/sidecar/engine/pi-system-prompt.mjs', () => ({
  buildOrionSystemPrompt: vi.fn().mockReturnValue('cron system prompt'),
}));

import { executeIsolated } from '../../../src-tauri/sidecar/cron/executor.mjs';
import { isTrustedRunPolicyContext } from '../../../src-tauri/sidecar/permissions/run-policy-context.mjs';

const roots: string[] = [];
afterAll(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

beforeEach(() => {
  vi.clearAllMocks();
  mockRunPiSession.mockResolvedValue({
    engine: 'pi-agent',
    responseText: 'done',
    usage: { inputTokens: 5, outputTokens: 3 },
    cost: { totalUsd: 0.0001 },
  });
});

describe('cron → PiSessionHost ingress (REAL minted authority)', () => {
  it('threads a branded no-user policy, namespaced id, typed closure, and cron-pi prefix', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'orion-bg-ingress-')));
    roots.push(root);
    const job = {
      id: 'job_bg_ingress',
      payload: JSON.stringify({ message: 'hi', model: 'google/gemini-2.5-flash' }),
      permission_mode: 'sandbox',
      timeout_seconds: 10,
    };
    const deps = {
      log: vi.fn(),
      projectDir: root,
      orionDir: root,
      skillsPaths: [],
    };

    const result = await executeIsolated(job, deps);

    expect(mockSpawn).not.toHaveBeenCalled();
    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    const [input] = mockRunPiSession.mock.calls[0];

    // Contract 3 — the REAL brand registry recognizes the minted policy.
    expect(isTrustedRunPolicyContext(input.runPolicyContext)).toBe(true);
    expect(input.runPolicyContext.userAvailable).toBe(false);
    expect(input.runPolicyContext.accessMode).toBe('sandboxed');
    expect(input.runPolicyContext.executionCwd).toBe(root);
    expect(input.cwd).toBe(root);

    // Entry contract.
    expect(input.entrypoint).toBe('cron');
    expect(input.sessionType).toBe('cron');
    expect(input.userAvailable).toBe(false);
    expect(input.deps.ctx.options.conversationId).toBe('cron_job_bg_ingress');
    expect(input.deps.ctx.usageReportPrefix).toBe('cron-pi');
    expect(input.deps.ctx.systemPromptOverride).toContain('cron system prompt');

    // The typed background closure denies prompt-requiring tools with the
    // user_unavailable result and never hangs.
    const decision = await input.deps.perms.boundCanUseTool('SomeApprovalTool', {});
    expect(decision.behavior).toBe('deny');
    expect(String(decision.message)).toMatch(/no user is available/i);

    expect(result.engine).toBe('pi');
    expect(result.responseText).toBe('done');
  });
});

describe('Spec 7 (C1/M9) — per-dispatch neutral catalog for cron', () => {
  it('threads a REAL empty-plugin catalog + non-null surfaceDigest (zero background surface delta)', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'orion-bg-catalog-')));
    roots.push(root);
    const job = {
      id: 'job_bg_catalog',
      payload: JSON.stringify({ message: 'hi', model: 'google/gemini-2.5-flash' }),
      permission_mode: 'sandbox',
      timeout_seconds: 10,
    };
    const deps = { log: vi.fn(), projectDir: root, orionDir: root, skillsPaths: [] };

    await executeIsolated(job, deps);

    const [input] = mockRunPiSession.mock.calls[0];
    const ctx = input.deps.ctx;
    // The catalog is built per dispatch with the EXPLICIT empty plugin
    // override — internal groups only, no plugin groups, and the digest is
    // REAL (Task 13 trace input goes non-null for background entrypoints).
    expect(ctx.mcpCatalog).toBeTruthy();
    expect(ctx.mcpCatalog.internalToolGroups instanceof Map).toBe(true);
    expect(ctx.mcpCatalog.installedPlugins).toEqual([]);
    expect(
      [...ctx.mcpCatalog.internalToolGroups.keys()].some((k: unknown) =>
        String(k).startsWith('plugin'),
      ),
    ).toBe(false);
    expect(typeof ctx.mcpSurfaceDigest).toBe('string');
    expect(ctx.mcpSurfaceDigest.length).toBeGreaterThan(0);
    expect(ctx.mcpSurfaceDigest).toBe(ctx.mcpCatalog.surfaceDigest);
  });
});

describe('Spec 9 — background module boundary', () => {
  it('cron and autopilot contain no executable Claude resolver or child-runner path', () => {
    const root = process.cwd();
    const cronSource = readFileSync(
      join(root, 'src-tauri/sidecar/cron/executor.mjs'),
      'utf8',
    );
    const autopilotSource = readFileSync(
      join(root, 'src-tauri/sidecar/autopilot/dispatcher.mjs'),
      'utf8',
    );

    expect(cronSource).not.toContain('executeClaudeIsolated');
    expect(cronSource).not.toContain('sdk-runner.mjs');
    expect(cronSource).not.toContain('ORION_PI_ONLY');
    expect(autopilotSource).not.toContain('runClaudeDispatch');
    expect(autopilotSource).not.toContain('runClaudeForPrecreatedRun');
    expect(autopilotSource).not.toContain('../query/handler.mjs');
  });
});
