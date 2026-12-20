import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  activatePiTurnBinding,
  assertPiTurnBinding,
  createPiTurnBinding,
  isPiTurnBinding,
  refreshPiTurnBinding,
} from '../../../../src-tauri/sidecar/engine/pi-turn-binding.mjs';
import {
  createRunPolicyContext,
  RUN_POLICY_CONTEXT_SCHEMA_VERSION,
  RULE_SNAPSHOT_REVISION,
} from '../../../../src-tauri/sidecar/permissions/run-policy-context.mjs';
import { ACCESS_POLICY_REVISION } from '../../../../src-tauri/sidecar/permissions/access-policy-rollout.mjs';

const roots: string[] = [];

function makePolicy(processGeneration = 1) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orion-pi-turn-binding-')));
  roots.push(root);
  return createRunPolicyContext({
    schemaVersion: RUN_POLICY_CONTEXT_SCHEMA_VERSION,
    processGeneration,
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
}

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe('Pi turn binding', () => {
  it('keeps stable wrappers while refreshing request-scoped dependencies', async () => {
    const policy = makePolicy();
    const firstEmit = vi.fn();
    const secondEmit = vi.fn();
    const firstCanUseTool = vi.fn(async () => ({ behavior: 'allow' }));
    const secondCanUseTool = vi.fn(async () => ({ behavior: 'deny' }));
    const firstMemoryInvoke = vi.fn(async () => 'first');
    const secondMemoryInvoke = vi.fn(async () => 'second');
    const firstWriter = { append: vi.fn() };
    const secondWriter = { append: vi.fn() };
    const binding = createPiTurnBinding({
      requestId: 'request-1',
      conversationId: 'conversation-1',
      emit: firstEmit,
      canUseTool: firstCanUseTool,
      runPolicyContext: policy,
      memoryInvoke: firstMemoryInvoke,
      subagentWriter: firstWriter,
    });
    const stableFunctions = {
      emit: binding.emit,
      getRequestId: binding.getRequestId,
      canUseTool: binding.canUseTool,
      getRunPolicyContext: binding.getRunPolicyContext,
      getConversationId: binding.getConversationId,
      getSubagentWriter: binding.getSubagentWriter,
      invokeMemory: binding.invokeMemory,
    };

    refreshPiTurnBinding(binding, {
      requestId: 'request-2',
      conversationId: 'conversation-2',
      emit: secondEmit,
      canUseTool: secondCanUseTool,
      runPolicyContext: policy,
      memoryInvoke: secondMemoryInvoke,
      subagentWriter: secondWriter,
    });

    expect(binding).toMatchObject(stableFunctions);
    expect(binding.getRequestId()).toBe('request-2');
    expect(binding.getRunPolicyContext()).toBe(policy);
    expect(binding.getConversationId()).toBe('conversation-2');
    expect(binding.getSubagentWriter()).toBe(secondWriter);
    binding.emit({ type: 'text', content: 'turn two' });
    await binding.canUseTool('Bash', { command: 'pwd' }, {});
    await expect(binding.invokeMemory('search', {})).resolves.toBe('second');
    expect(firstEmit).not.toHaveBeenCalled();
    expect(firstCanUseTool).not.toHaveBeenCalled();
    expect(firstMemoryInvoke).not.toHaveBeenCalled();
    expect(secondEmit).toHaveBeenCalledWith({ type: 'text', content: 'turn two' });
    expect(secondCanUseTool).toHaveBeenCalledWith('Bash', { command: 'pwd' }, {});
    expect(secondMemoryInvoke).toHaveBeenCalledWith('search', {});
  });

  it('rejects policy drift and leaves the prior turn active', () => {
    const firstPolicy = makePolicy(1);
    const driftedPolicy = makePolicy(2);
    const binding = createPiTurnBinding({
      requestId: 'request-1',
      conversationId: 'conversation-1',
      emit: vi.fn(),
      canUseTool: vi.fn(),
      runPolicyContext: firstPolicy,
    });

    expect(() =>
      refreshPiTurnBinding(binding, {
        requestId: 'request-2',
        conversationId: 'conversation-1',
        emit: vi.fn(),
        canUseTool: vi.fn(),
        runPolicyContext: driftedPolicy,
      }),
    ).toThrow(/policy identity/i);
    expect(binding.getRequestId()).toBe('request-1');
    expect(binding.getRunPolicyContext()).toBe(firstPolicy);
  });

  it('brands genuine bindings and rejects frozen lookalikes', () => {
    const policy = makePolicy();
    const binding = createPiTurnBinding({
      requestId: 'request-1',
      conversationId: 'conversation-1',
      emit: vi.fn(),
      canUseTool: vi.fn(),
      runPolicyContext: policy,
    });
    const forged = Object.freeze({ ...binding });

    expect(Object.isFrozen(binding)).toBe(true);
    expect(isPiTurnBinding(binding)).toBe(true);
    expect(assertPiTurnBinding(binding)).toBe(binding);
    expect(isPiTurnBinding(forged)).toBe(false);
    expect(() => assertPiTurnBinding(forged)).toThrow(/turn binding/i);
  });

  it('prevents a concurrent turn from retargeting active tool closures', () => {
    const policy = makePolicy();
    const binding = createPiTurnBinding({
      requestId: 'request-1',
      conversationId: 'conversation-1',
      emit: vi.fn(),
      canUseTool: vi.fn(),
      runPolicyContext: policy,
    });
    const release = activatePiTurnBinding(binding);

    expect(() =>
      refreshPiTurnBinding(binding, {
        requestId: 'request-2',
        conversationId: 'conversation-1',
        emit: vi.fn(),
        canUseTool: vi.fn(),
        runPolicyContext: policy,
      }),
    ).toThrow(/active Pi turn/i);
    expect(() => activatePiTurnBinding(binding)).toThrow(/active Pi turn/i);
    expect(binding.getRequestId()).toBe('request-1');

    release();
    release();
    refreshPiTurnBinding(binding, {
      requestId: 'request-2',
      conversationId: 'conversation-1',
      emit: vi.fn(),
      canUseTool: vi.fn(),
      runPolicyContext: policy,
    });
    expect(binding.getRequestId()).toBe('request-2');
  });
});

describe('Pi turn binding — cliConfigPath delegate (Spec 5 M16)', () => {
  const makeTurn = (
    policy: object,
    cliConfigPath: string | null,
    mediaCredsPath: string | null = null,
  ) => ({
    requestId: `req-${cliConfigPath ?? 'none'}`,
    conversationId: 'conv-cli',
    emit: vi.fn(),
    canUseTool: vi.fn(),
    runPolicyContext: policy,
    memoryInvoke: null,
    subagentWriter: null,
    cliConfigPath,
    mediaCredsPath,
  });

  it('exposes the CURRENT turn cliConfigPath and swaps it on refresh', () => {
    const policy = makePolicy();
    const binding = createPiTurnBinding(makeTurn(policy, '/tmp/orion-cli-turn1.json'));
    expect(binding.getCliConfigPath()).toBe('/tmp/orion-cli-turn1.json');
    refreshPiTurnBinding(binding, makeTurn(policy, '/tmp/orion-cli-turn2.json'));
    // The SAME delegate now reads the new turn's path — cached tool
    // closures holding binding.getCliConfigPath never see a stale file.
    expect(binding.getCliConfigPath()).toBe('/tmp/orion-cli-turn2.json');
  });

  it('defaults to null when a turn carries no cliConfigPath (back-compat)', () => {
    const policy = makePolicy();
    const turn = makeTurn(policy, null);
    delete (turn as Record<string, unknown>).cliConfigPath;
    const binding = createPiTurnBinding(turn);
    expect(binding.getCliConfigPath()).toBeNull();
  });

  it('exposes the CURRENT turn mediaCredsPath and swaps it on refresh', () => {
    const policy = makePolicy();
    const binding = createPiTurnBinding(
      makeTurn(policy, '/tmp/orion-cli-turn1.json', '/tmp/orion-media-turn1.json'),
    );
    expect(binding.getMediaCredsPath()).toBe('/tmp/orion-media-turn1.json');
    refreshPiTurnBinding(
      binding,
      makeTurn(policy, '/tmp/orion-cli-turn2.json', '/tmp/orion-media-turn2.json'),
    );
    expect(binding.getMediaCredsPath()).toBe('/tmp/orion-media-turn2.json');
  });
});
