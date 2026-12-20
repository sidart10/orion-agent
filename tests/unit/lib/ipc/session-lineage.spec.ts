import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { invoke } from '@tauri-apps/api/core';
import {
  LineageIndeterminateError,
  LineageSessionError,
  forkSession,
  mergeSessions,
} from '@/lib/ipc/session-lineage';

describe('session lineage IPC wrappers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(invoke).mockImplementation(async (_command, payload) => {
      const args = (payload as {
        args: { targetSessionId: string; targetConversationId: string };
      }).args;
      return {
        sessionId: args.targetSessionId,
        conversationId: args.targetConversationId,
      };
    });
    vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue(
      '11111111-2222-4333-8444-555555555555',
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('generates one UUID and derives a stable fork target pair', async () => {
    const result = await forkSession('conv-parent', { displayName: 'Forked' });

    expect(globalThis.crypto.randomUUID).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('fork_session', {
      args: {
        parentConversationId: 'conv-parent',
        targetSessionId: 'orion-fork-11111111-2222-4333-8444-555555555555',
        targetConversationId: 'conv_fork-11111111-2222-4333-8444-555555555555',
        displayName: 'Forked',
      },
    });
    expect(result).toEqual({
      sessionId: 'orion-fork-11111111-2222-4333-8444-555555555555',
      conversationId: 'conv_fork-11111111-2222-4333-8444-555555555555',
    });
  });

  it('generates one UUID and derives a stable merge target pair', async () => {
    await mergeSessions(['conv-a', 'conv-b']);

    expect(globalThis.crypto.randomUUID).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('merge_sessions', {
      args: {
        sourceConversationIds: ['conv-a', 'conv-b'],
        targetSessionId: 'orion-merge-11111111-2222-4333-8444-555555555555',
        targetConversationId: 'conv_merge-11111111-2222-4333-8444-555555555555',
        displayName: null,
      },
    });
  });

  it('reuses both caller-provided target IDs without generating another UUID', async () => {
    await forkSession('conv-parent', {
      targetSessionId: 'orion-fork-stable',
      targetConversationId: 'conv_fork-stable',
    });

    expect(globalThis.crypto.randomUUID).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith('fork_session', {
      args: {
        parentConversationId: 'conv-parent',
        targetSessionId: 'orion-fork-stable',
        targetConversationId: 'conv_fork-stable',
        displayName: null,
      },
    });
  });

  it.each([
    { targetSessionId: 'orion-fork-only' },
    { targetConversationId: 'conv_fork-only' },
  ])('rejects retry targets unless both IDs are supplied: %o', async (opts) => {
    await expect(forkSession('conv-parent', opts)).rejects.toThrow(
      'targetSessionId and targetConversationId must be provided together',
    );
    expect(globalThis.crypto.randomUUID).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('rejects a partial merge retry pair before invoke', async () => {
    await expect(
      mergeSessions(['conv-a'], { targetSessionId: 'orion-merge-only' }),
    ).rejects.toThrow(
      'targetSessionId and targetConversationId must be provided together',
    );
    expect(globalThis.crypto.randomUUID).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each([
    '',
    'conv/bad',
    'conv\\bad',
    'conv..bad',
    'conv bad',
    'conv\0bad',
    'café',
    'a'.repeat(129),
  ])('rejects an unsafe caller-owned target ID before invoke: %o', async (id) => {
    await expect(
      forkSession('conv-parent', {
        targetSessionId: id,
        targetConversationId: 'conv-safe',
      }),
    ).rejects.toThrow('durable lineage ID');
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each(['conv/bad', 'conv\0bad', 'café', 'a'.repeat(129)])(
    'rejects an unsafe source ID before target generation or invoke: %o',
    async (id) => {
      await expect(mergeSessions([id])).rejects.toThrow('durable lineage ID');
      expect(globalThis.crypto.randomUUID).not.toHaveBeenCalled();
      expect(invoke).not.toHaveBeenCalled();
    },
  );

  it('accepts the 128-byte ASCII durable ID boundary', async () => {
    const targetSessionId = `s${'a'.repeat(127)}`;
    const targetConversationId = `c${'b'.repeat(127)}`;

    await forkSession('conv-parent', { targetSessionId, targetConversationId });

    expect(invoke).toHaveBeenCalledWith('fork_session', {
      args: {
        parentConversationId: 'conv-parent',
        targetSessionId,
        targetConversationId,
        displayName: null,
      },
    });
  });

  it('wraps structured command rejection and retains authoritative local IDs', async () => {
    vi.mocked(invoke).mockRejectedValue({
      code: 'LINEAGE_CONFLICT',
      message: 'Lineage target conflicts with another operation',
      mode: 'fork',
      targetSessionId: 'orion-fork-11111111-2222-4333-8444-555555555555',
      targetConversationId: 'conv_fork-11111111-2222-4333-8444-555555555555',
      retryable: false,
    });

    const error = await forkSession('conv-parent').catch((value) => value);
    expect(error).toBeInstanceOf(LineageSessionError);
    expect(error).not.toBeInstanceOf(LineageIndeterminateError);
    expect(error).toMatchObject({
      code: 'LINEAGE_CONFLICT',
      mode: 'fork',
      targetSessionId: 'orion-fork-11111111-2222-4333-8444-555555555555',
      targetConversationId: 'conv_fork-11111111-2222-4333-8444-555555555555',
      retryable: false,
    });
  });

  it('preserves indeterminate classification and stable retry IDs', async () => {
    vi.mocked(invoke).mockRejectedValue({
      code: 'LINEAGE_ADOPTION_INDETERMINATE',
      message: 'Lineage adoption outcome is indeterminate',
      mode: 'merge',
      targetSessionId: 'orion-merge-stable',
      targetConversationId: 'conv_merge-stable',
      retryable: true,
    });

    const error = await mergeSessions(['conv-a'], {
      targetSessionId: 'orion-merge-stable',
      targetConversationId: 'conv_merge-stable',
    }).catch((value) => value);
    expect(error).toBeInstanceOf(LineageIndeterminateError);
    expect(error).toMatchObject({
      code: 'LINEAGE_ADOPTION_INDETERMINATE',
      mode: 'merge',
      targetSessionId: 'orion-merge-stable',
      targetConversationId: 'conv_merge-stable',
      retryable: true,
    });
  });

  it.each([
    ['LINEAGE_PREPARATION_BUSY', true],
    ['LINEAGE_TARGET_LIVE', true],
    ['CONTROL_UNAVAILABLE', true],
    ['CORRUPT_LINEAGE_TARGET', false],
    ['INVALID_LINEAGE_INPUT', false],
  ] as const)('preserves attested retryability for %s', async (code, retryable) => {
    vi.mocked(invoke).mockRejectedValue({
      code,
      message: 'Safe lineage failure',
      mode: 'fork',
      targetSessionId: 'orion-fork-11111111-2222-4333-8444-555555555555',
      targetConversationId: 'conv_fork-11111111-2222-4333-8444-555555555555',
      retryable,
    });

    const error = await forkSession('conv-parent').catch((value) => value);
    expect(error).toMatchObject({ code, retryable });
  });

  it('turns an unknown Tauri rejection into a typed non-secret error', async () => {
    vi.mocked(invoke).mockRejectedValue(new Error('/private/native/sqlite secret'));

    const error = await forkSession('conv-parent').catch((value) => value);
    expect(error).toBeInstanceOf(LineageSessionError);
    expect(error).toMatchObject({
      code: 'LINEAGE_COMMAND_FAILED',
      message: 'Session lineage command failed',
      mode: 'fork',
      targetSessionId: 'orion-fork-11111111-2222-4333-8444-555555555555',
      targetConversationId: 'conv_fork-11111111-2222-4333-8444-555555555555',
      retryable: false,
    });
    expect(error.message).not.toContain('sqlite');
  });

  it('scrubs a structured-looking rejection whose target identity is misrouted', async () => {
    vi.mocked(invoke).mockRejectedValue({
      code: 'LINEAGE_CONFLICT',
      message: '/private/native/sqlite secret',
      mode: 'fork',
      targetSessionId: 'orion-other',
      targetConversationId: 'conv_other',
      retryable: false,
    });

    const error = await forkSession('conv-parent').catch((value) => value);
    expect(error).toBeInstanceOf(LineageSessionError);
    expect(error).toMatchObject({
      code: 'LINEAGE_COMMAND_FAILED',
      message: 'Session lineage command failed',
      targetSessionId: 'orion-fork-11111111-2222-4333-8444-555555555555',
      targetConversationId: 'conv_fork-11111111-2222-4333-8444-555555555555',
    });
  });

  it('classifies a mismatched success identity as retryable and indeterminate', async () => {
    vi.mocked(invoke).mockResolvedValue({
      sessionId: 'orion-other',
      conversationId: 'conv_other',
    });

    const error = await forkSession('conv-parent').catch((value) => value);
    expect(error).toBeInstanceOf(LineageIndeterminateError);
    expect(error).toMatchObject({
      code: 'LINEAGE_RESPONSE_INDETERMINATE',
      message: 'Session lineage response could not be verified',
      mode: 'fork',
      targetSessionId: 'orion-fork-11111111-2222-4333-8444-555555555555',
      targetConversationId: 'conv_fork-11111111-2222-4333-8444-555555555555',
      retryable: true,
    });
  });

  it.each([
    null,
    {},
    {
      sessionId: 'orion-fork-11111111-2222-4333-8444-555555555555',
      conversationId: 'conv_fork-11111111-2222-4333-8444-555555555555',
      unexpected: true,
    },
  ])('classifies malformed success payload as indeterminate: %o', async (payload) => {
    vi.mocked(invoke).mockResolvedValue(payload);

    const error = await forkSession('conv-parent').catch((value) => value);
    expect(error).toBeInstanceOf(LineageIndeterminateError);
    expect(error).toMatchObject({
      code: 'LINEAGE_RESPONSE_INDETERMINATE',
      targetSessionId: 'orion-fork-11111111-2222-4333-8444-555555555555',
      targetConversationId: 'conv_fork-11111111-2222-4333-8444-555555555555',
      retryable: true,
    });
  });
});
