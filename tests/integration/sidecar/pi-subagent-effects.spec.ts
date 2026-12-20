/**
 * Spec 7 (A1 — Task 11 Step 1) — sub-agent EFFECT suite: children dispatch
 * through the PiSessionHost (`runPiSession`) and their tools produce real
 * effects in the child workspace.
 *
 * The host is mocked at the module seam (pi-background-entrypoints pattern):
 * the mock plays the agent role — it EXECUTES the runner-threaded child
 * tools exactly like a live Pi session would, so the file-write / edit /
 * read / command-exec rows prove REAL effects through the REAL child-owned
 * sandbox wrappers in the child cwd. Full host construction is covered by
 * pi-session-host.spec.ts; the real-session loop by the runtime canary.
 *
 * Matrix (Task 11 Step 1, per dispatch mode single/chain/parallel):
 *  - host ingress contract: entrypoint 'subagent', sessionType 'subagent',
 *    userAvailable false, `subagent_${toolId}` conversation id, abortSignal
 *  - child writes/edits/reads a file + executes a command in the child cwd
 *  - inherited parent package defs ride childCustomTools + child-unsafe
 *    filtering (the HOST-side child package load + zero-delta surface is
 *    proven at the real package-load seam:
 *    pi-tool-registration-real-package.spec.ts, Spec 7 F4 row)
 *  - child policy comes ONLY from deriveChildRunPolicyContext (branded,
 *    non-widened)
 *  - parent cache state is not mutated by the child
 *  - cancellation stops descendants
 *  - D9: threaded system prompt is AGENTS.md only (no SOUL/MEMORY)
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  rmSync,
  realpathSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { mockRunPiSession } = vi.hoisted(() => ({
  mockRunPiSession: vi.fn(),
}));

vi.mock('../../../src-tauri/sidecar/engine/pi-session-host.mjs', () => ({
  runPiSession: mockRunPiSession,
}));

// Sandbox runtime unavailable -> the REAL wrappers fall to in-process policy
// checks + canUseTool (same seam pi-subagent-sandbox-security.spec.ts uses).
vi.mock('../../../src-tauri/sidecar/engine/pi-sandbox/sandbox-runtime.mjs', () => ({
  isSandboxAvailable: vi.fn(() => false),
  isCredentialFloorAvailable: vi.fn(() => true),
  initSandbox: vi.fn(async () => false),
  wrapCommand: vi.fn(),
  annotateStderr: vi.fn((value: string) => value),
  cleanupAfterCommand: vi.fn(),
  resetSandbox: vi.fn(),
  getSandboxUnavailableReason: vi.fn(() => 'test'),
  getViolationStore: vi.fn(),
  // Identity floor: keeps the REAL bash execution path live in tests.
  wrapWithCredentialFloor: vi.fn((command: string) => command),
}));

// Transitive node:sqlite import (openrouter-guard) cannot bundle in Vitest.
vi.mock('../../../src-tauri/sidecar/engine/openrouter-guard.mjs', () => ({
  applyOpenRouterGuard: vi.fn((m: unknown) => m),
  readOpenRouterLockSlugs: vi.fn(async () => []),
}));
vi.mock('../../../src-tauri/sidecar/usage-reporter.mjs', () => ({
  isPiProviderByok: vi.fn(() => false),
}));
vi.mock('../../../src-tauri/sidecar/continuity/store.mjs', () => ({
  recordSubagentContinuity: vi.fn(async () => ({})),
  updateContinuity: vi.fn(async () => ({})),
}));

import { runSubagent } from '../../../src-tauri/sidecar/engine/pi-subagent-runner.mjs';
import { executeChain } from '../../../src-tauri/sidecar/engine/pi-chain-executor.mjs';
import { executeParallel } from '../../../src-tauri/sidecar/engine/pi-parallel-executor.mjs';
import {
  createRunPolicyContext,
  deriveChildRunPolicyContext,
  isTrustedRunPolicyContext,
} from '../../../src-tauri/sidecar/permissions/run-policy-context.mjs';
import {
  cacheSession,
  getSession,
  getActiveCount,
  removeAll,
  _reset as resetLiveSessionCache,
} from '../../../src-tauri/sidecar/engine/pi-live-session-cache.mjs';
import { clearAgentCache } from '../../../src-tauri/sidecar/engine/pi-agent-loader.mjs';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

let tempDir = '';
let agentsDir = '';
let childCwd = '';

function mintParent() {
  const activeRules: unknown[] = [];
  return createRunPolicyContext({
    schemaVersion: 2,
    processGeneration: 7,
    accessMode: 'sandboxed',
    workspaceRoot: tempDir,
    containmentRoot: tempDir,
    projectPath: tempDir,
    ruleRevision: 1,
    ruleGeneration: createHash('sha256').update(JSON.stringify(activeRules)).update('\n').update('[]').digest('hex'),
    securityRevision: 2,
    activeRules,
    pathGrants: [],
    userAvailable: true,
  });
}

function writeAgent(name: string, frontmatter: string, body = 'Agent body') {
  writeFileSync(join(agentsDir, `${name}.md`), `---\n${frontmatter}\n---\n${body}`);
}

function writeFolderAgent(
  slug: string,
  opts: { config: string; agentsBody?: string; soul?: string; memory?: string },
) {
  const dir = join(agentsDir, slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'AGENTS.md'), opts.agentsBody ?? `Agent body for ${slug}`);
  writeFileSync(join(dir, 'config.yaml'), opts.config);
  if (opts.soul) writeFileSync(join(dir, 'SOUL.md'), opts.soul);
  if (opts.memory) writeFileSync(join(dir, 'MEMORY.md'), opts.memory);
}

function baseOptions(overrides: Record<string, any> = {}) {
  const parent = mintParent();
  const child = deriveChildRunPolicyContext(parent, { requestedCwd: childCwd });
  return {
    parent,
    options: {
      agentsDir,
      cwd: child.executionCwd,
      runPolicyContext: child,
      canUseTool: vi.fn(async () => ({ behavior: 'allow' })),
      route: { engine: 'pi', provider: 'google', modelId: 'gemini-scripted' },
      emit: vi.fn(),
      requestId: 'req-effects',
      log: vi.fn(),
      ...overrides,
    },
  };
}

function hostSuccess(text = 'child done') {
  mockRunPiSession.mockResolvedValue({
    engine: 'pi-agent',
    text,
    responseText: text,
    thinking: '',
    inputTokens: 11,
    outputTokens: 7,
    costUsd: 0,
  });
}

/** Execute a threaded child tool the way a live Pi session would. */
async function execTool(input: any, name: string, args: Record<string, unknown>) {
  const opts = input?.deps?.ctx?.options ?? {};
  const all = [...(opts.childBaseTools ?? []), ...(opts.childCustomTools ?? [])];
  const tool = all.find((t: any) => t?.name === name);
  if (!tool) throw new Error(`child tool "${name}" not threaded to the host`);
  return tool.execute(`call-${name}`, args, undefined, undefined, {});
}

let savedAppDataDir: string | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  resetLiveSessionCache();
  tempDir = realpathSync(mkdtempSync(join(tmpdir(), 'orion-subagent-effects-')));
  agentsDir = join(tempDir, 'agents');
  childCwd = join(tempDir, 'child-ws');
  mkdirSync(agentsDir, { recursive: true });
  mkdirSync(childCwd, { recursive: true });
  savedAppDataDir = process.env.ORION_APP_DATA_DIR;
  process.env.ORION_APP_DATA_DIR = join(tempDir, 'app-data');
  mkdirSync(process.env.ORION_APP_DATA_DIR, { recursive: true });
  clearAgentCache();
  hostSuccess();
});

afterEach(() => {
  removeAll();
  if (savedAppDataDir === undefined) delete process.env.ORION_APP_DATA_DIR;
  else process.env.ORION_APP_DATA_DIR = savedAppDataDir;
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  tempDir = '';
});

// ---------------------------------------------------------------------------
// Single mode
// ---------------------------------------------------------------------------

describe('single dispatch through the PiSessionHost', () => {
  it('threads the host ingress contract (entrypoint/sessionType subagent, no user, subagent_ id, abortSignal)', async () => {
    writeAgent('helper', 'description: helper agent\ntools: read, write, edit, bash');
    const { options } = baseOptions({ toolId: 'tool-ingress-1' });

    const result = await runSubagent('helper', 'do the thing', options);

    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    const [input] = mockRunPiSession.mock.calls[0];
    expect(input.entrypoint).toBe('subagent');
    expect(input.sessionType).toBe('subagent');
    expect(input.userAvailable).toBe(false);
    expect(input.cwd).toBe(options.runPolicyContext.executionCwd);
    expect(input.abortSignal).toBeInstanceOf(AbortSignal);
    expect(isTrustedRunPolicyContext(input.runPolicyContext)).toBe(true);
    expect(input.runPolicyContext).toBe(options.runPolicyContext);
    expect(input.deps.ctx.options.conversationId).toBe('subagent_tool-ingress-1');
    expect(input.deps.ctx.options.sessionType).toBe('subagent');
    // Children are structurally unbilled (usage rides the parent envelope).
    expect(input.deps.ctx.usageReportPrefix).toBe(false);
    expect(result.exitCode).toBe(0);
    expect(result.text).toBe('child done');
  });

  it('child writes, edits, reads a file and executes a command in the CHILD workspace (real effects)', async () => {
    writeAgent('builder', 'description: builder\ntools: read, write, edit, bash');
    const { options } = baseOptions({ toolId: 'tool-effects-1' });

    mockRunPiSession.mockImplementation(async (input: any) => {
      const target = join(childCwd, 'artifact.txt');
      await execTool(input, 'write', { path: target, content: 'v1' });
      await execTool(input, 'edit', {
        path: target,
        edits: [{ oldText: 'v1', newText: 'v2' }],
      });
      const read = await execTool(input, 'read', { path: target });
      await execTool(input, 'bash', {
        command: `printf ok > ${JSON.stringify(join(childCwd, 'exec.txt'))}`,
      });
      return {
        engine: 'pi-agent',
        text: JSON.stringify(read?.content ?? ''),
        inputTokens: 1,
        outputTokens: 1,
        costUsd: 0,
      };
    });

    const result = await runSubagent('builder', 'build it', options);

    expect(result.exitCode).toBe(0);
    expect(readFileSync(join(childCwd, 'artifact.txt'), 'utf8')).toBe('v2');
    expect(existsSync(join(childCwd, 'exec.txt'))).toBe(true);
    expect(readFileSync(join(childCwd, 'exec.txt'), 'utf8')).toBe('ok');
    expect(result.text).toContain('v2');
  });

  it('inherited parent package defs ride childCustomTools and execute; child-unsafe names are filtered (host-side package load proven by the real-package F4 row)', async () => {
    writeAgent('pkg-user', 'description: package user');
    const packageExec = vi.fn(async () => ({
      content: [{ type: 'text', text: 'package ok' }],
    }));
    const inheritedPackageDef = {
      name: 'mcp__orion__memory_search',
      description: 'package memory search',
      parameters: { type: 'object', properties: {} },
      execute: packageExec,
    };
    const unsafeDef = {
      name: 'spawn_subagent',
      description: 'parent-only',
      parameters: { type: 'object', properties: {} },
      execute: vi.fn(),
    };
    const { options } = baseOptions({
      toolId: 'tool-pkg-1',
      customTools: [inheritedPackageDef, unsafeDef],
    });

    mockRunPiSession.mockImplementation(async (input: any) => {
      const opts = input?.deps?.ctx?.options ?? {};
      const names = (opts.childCustomTools ?? []).map((t: any) => t?.name);
      expect(names).toContain('mcp__orion__memory_search');
      expect(names).not.toContain('spawn_subagent');
      const res = await execTool(input, 'mcp__orion__memory_search', { query: 'x' });
      return {
        engine: 'pi-agent',
        text: JSON.stringify(res?.content ?? ''),
        inputTokens: 1,
        outputTokens: 1,
        costUsd: 0,
      };
    });

    const result = await runSubagent('pkg-user', 'use the package', options);

    expect(result.exitCode).toBe(0);
    expect(packageExec).toHaveBeenCalledTimes(1);
    expect(result.text).toContain('package ok');
  });

  it('child policy comes ONLY from deriveChildRunPolicyContext — branded, non-widened', async () => {
    writeAgent('scoped', 'description: scoped');
    const { parent, options } = baseOptions({ toolId: 'tool-policy-1' });

    await runSubagent('scoped', 'scoped work', options);

    const [input] = mockRunPiSession.mock.calls[0];
    const child = input.runPolicyContext;
    expect(isTrustedRunPolicyContext(child)).toBe(true);
    expect(child).not.toBe(parent);
    // Non-widening: every authority field matches the parent; only the
    // executionCwd narrows to the child workspace.
    expect(child.accessMode).toBe(parent.accessMode);
    expect(child.workspaceRoot).toBe(parent.workspaceRoot);
    expect(child.containmentRoot).toBe(parent.containmentRoot);
    expect(child.projectPath).toBe(parent.projectPath);
    expect(child.ruleRevision).toBe(parent.ruleRevision);
    expect(child.ruleGeneration).toBe(parent.ruleGeneration);
    expect(child.securityRevision).toBe(parent.securityRevision);
    expect(child.processGeneration).toBe(parent.processGeneration);
    expect(child.executionCwd).toBe(childCwd);
  });

  it('parent cache state is not mutated by the child', async () => {
    writeAgent('cache-safe', 'description: cache safe');
    const parentSession = { dispose: vi.fn() };
    cacheSession('parent-conv-1', parentSession, { provider: 'google', modelId: 'g' });
    const before = getActiveCount();

    const { options } = baseOptions({ toolId: 'tool-cache-1' });
    await runSubagent('cache-safe', 'work', options);

    expect(getActiveCount()).toBe(before);
    expect(getSession('parent-conv-1')?.session).toBe(parentSession);
    expect(getSession('subagent_tool-cache-1')).toBeNull();
  });

  it('D9: the threaded child system prompt is AGENTS.md only (no SOUL / MEMORY)', async () => {
    writeFolderAgent('persona', {
      config: 'name: persona\ndescription: persona agent\n',
      agentsBody: 'AGENTS-BODY-MARKER instructions',
      soul: 'SOUL-MARKER voice',
      memory: 'MEMORY-MARKER seed',
    });
    const { options } = baseOptions({ toolId: 'tool-d9-1' });

    await runSubagent('persona', 'persona work', options);

    const [input] = mockRunPiSession.mock.calls[0];
    const prompt = String(input.deps.ctx.systemPromptOverride ?? '');
    expect(prompt).toContain('AGENTS-BODY-MARKER');
    expect(prompt).not.toContain('SOUL-MARKER');
    expect(prompt).not.toContain('MEMORY-MARKER');
  });

  it('cancellation: an aborted signal yields a cancelled result and dispatches nothing further', async () => {
    writeAgent('cancellable', 'description: cancellable');
    const controller = new AbortController();
    controller.abort();
    const { options } = baseOptions({ toolId: 'tool-cancel-1', signal: controller.signal });

    const result = await runSubagent('cancellable', 'never runs', options);

    expect(result.cancelled).toBe(true);
    expect(mockRunPiSession).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Chain mode
// ---------------------------------------------------------------------------

describe('chain dispatch through the PiSessionHost', () => {
  it('each chain step enters the host with its deterministic subagent_ namespaced id and produces real child-cwd effects', async () => {
    writeAgent('step-a', 'description: step a\ntools: read, write, edit, bash');
    writeAgent('step-b', 'description: step b\ntools: read, write, edit, bash');
    const { options } = baseOptions({ parentToolCallId: 'chain-root' });

    let step = 0;
    mockRunPiSession.mockImplementation(async (input: any) => {
      step += 1;
      await execTool(input, 'write', {
        path: join(childCwd, `chain-step-${step}.txt`),
        content: `step ${step}`,
      });
      return {
        engine: 'pi-agent',
        text: `step ${step} done`,
        inputTokens: 1,
        outputTokens: 1,
        costUsd: 0,
      };
    });

    const result = await executeChain(
      [{ agent: 'step-a' }, { agent: 'step-b' }],
      'chain task',
      options,
    );

    expect(mockRunPiSession).toHaveBeenCalledTimes(2);
    const ids = mockRunPiSession.mock.calls.map(
      ([input]: any[]) => input.deps.ctx.options.conversationId,
    );
    expect(ids[0]).toBe('subagent_chain-root-chain-0');
    expect(ids[1]).toBe('subagent_chain-root-chain-1');
    for (const [input] of mockRunPiSession.mock.calls) {
      expect(input.entrypoint).toBe('subagent');
      expect(input.sessionType).toBe('subagent');
    }
    expect(existsSync(join(childCwd, 'chain-step-1.txt'))).toBe(true);
    expect(existsSync(join(childCwd, 'chain-step-2.txt'))).toBe(true);
    expect(result?.details?.error ?? false).toBe(false);
  });

  it('cancellation mid-chain stops descendant steps', async () => {
    writeAgent('c-one', 'description: c1');
    writeAgent('c-two', 'description: c2');
    const controller = new AbortController();
    const { options } = baseOptions({
      parentToolCallId: 'chain-abort',
      signal: controller.signal,
    });

    mockRunPiSession.mockImplementation(async () => {
      controller.abort();
      return {
        engine: 'pi-agent',
        text: 'first done',
        inputTokens: 1,
        outputTokens: 1,
        costUsd: 0,
      };
    });

    await executeChain([{ agent: 'c-one' }, { agent: 'c-two' }], 'abort chain', options);

    // The first step dispatched; the abort observed before step 2 stops descendants.
    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Parallel mode
// ---------------------------------------------------------------------------

describe('parallel dispatch through the PiSessionHost', () => {
  it('each parallel task enters the host with its deterministic subagent_ namespaced id and produces real child-cwd effects', async () => {
    writeAgent('par-a', 'description: par a\ntools: read, write, edit, bash');
    writeAgent('par-b', 'description: par b\ntools: read, write, edit, bash');
    const { options } = baseOptions({ parentToolCallId: 'par-root' });

    mockRunPiSession.mockImplementation(async (input: any) => {
      const convId = input.deps.ctx.options.conversationId as string;
      await execTool(input, 'write', {
        path: join(childCwd, `${convId}.txt`),
        content: convId,
      });
      return {
        engine: 'pi-agent',
        text: `${convId} done`,
        inputTokens: 1,
        outputTokens: 1,
        costUsd: 0,
      };
    });

    await executeParallel(
      [
        { agent: 'par-a', task: 'task a' },
        { agent: 'par-b', task: 'task b' },
      ],
      options,
    );

    expect(mockRunPiSession).toHaveBeenCalledTimes(2);
    const ids = mockRunPiSession.mock.calls
      .map(([input]: any[]) => input.deps.ctx.options.conversationId)
      .sort();
    expect(ids).toEqual(['subagent_par-root-parallel-0', 'subagent_par-root-parallel-1']);
    expect(existsSync(join(childCwd, 'subagent_par-root-parallel-0.txt'))).toBe(true);
    expect(existsSync(join(childCwd, 'subagent_par-root-parallel-1.txt'))).toBe(true);
  });
});
