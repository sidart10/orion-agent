import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { preparePiProjectSwitchArchivedEvent } from '../../../../src-tauri/sidecar/engine/pi-project-switch-control.mjs';
import { PiProjectSwitchStateError } from '../../../../src-tauri/sidecar/engine/pi-project-switch-state.mjs';

const INPUT_DIGEST = 'a'.repeat(64);

function baseCommand(overrides: Record<string, unknown> = {}) {
  return {
    id: 'project-switch-1',
    conversationId: 'source-conversation',
    executionOwnerConversationId: 'source-conversation',
    expectedRuntimeSessionId: 'pi-runtime',
    inputDigest: INPUT_DIGEST,
    ...overrides,
  };
}

let previousBoundConversationId: string | undefined;
let previousProcessGeneration: string | undefined;

beforeEach(() => {
  previousBoundConversationId = process.env.ORION_BOUND_CONVERSATION_ID;
  previousProcessGeneration = process.env.ORION_PROCESS_GENERATION;
  process.env.ORION_BOUND_CONVERSATION_ID = 'source-conversation';
  process.env.ORION_PROCESS_GENERATION = '17';
});

afterEach(() => {
  if (previousBoundConversationId === undefined) {
    delete process.env.ORION_BOUND_CONVERSATION_ID;
  } else {
    process.env.ORION_BOUND_CONVERSATION_ID = previousBoundConversationId;
  }
  if (previousProcessGeneration === undefined) {
    delete process.env.ORION_PROCESS_GENERATION;
  } else {
    process.env.ORION_PROCESS_GENERATION = previousProcessGeneration;
  }
});

describe('preparePiProjectSwitchArchivedEvent', () => {
  it('passes the exact normalized archive input and awaits its terminal result', async () => {
    const archive = vi.fn(async () => ({ status: 'archived' }));
    const event = await preparePiProjectSwitchArchivedEvent(baseCommand(), archive);

    expect(archive).toHaveBeenCalledTimes(1);
    expect(archive).toHaveBeenCalledWith({
      conversationId: 'source-conversation',
      expectedRuntimeSessionId: 'pi-runtime',
    });
    // Delivered as the internal id-correlated control response event, never a
    // window/message emit — the builder returns exactly one such event.
    expect(event.type).toBe('piProjectSwitchArchived');
  });

  it('normalizes an omitted expectedRuntimeSessionId to null for the clear-runtime path', async () => {
    const archive = vi.fn(async () => ({ status: 'noPersistence' }));
    // The Rust command drops the field entirely (skip_serializing_if) when the
    // prior runtime identity is NULL, so the sidecar sees `undefined`.
    const command = baseCommand();
    delete (command as Record<string, unknown>).expectedRuntimeSessionId;

    await preparePiProjectSwitchArchivedEvent(command, archive);

    expect(archive).toHaveBeenCalledWith({
      conversationId: 'source-conversation',
      expectedRuntimeSessionId: null,
    });
  });

  it.each([
    ['noPersistence', 'noPersistence'],
    ['archived', 'archived'],
    ['adopted', 'adopted'],
  ])('maps terminal status %s to action %s with exact attestation', async (status, action) => {
    const event = await preparePiProjectSwitchArchivedEvent(
      baseCommand(),
      async () => ({ status }),
    );

    expect(event).toEqual({
      type: 'piProjectSwitchArchived',
      id: 'project-switch-1',
      success: true,
      inputDigest: INPUT_DIGEST,
      action,
      conversationId: 'source-conversation',
      executionOwnerConversationId: 'source-conversation',
      processGeneration: '17',
    });
    // A successful response must not carry failure attestation fields, or the
    // Rust exact-key decoder rejects it.
    expect(event).not.toHaveProperty('code');
    expect(event).not.toHaveProperty('message');
  });

  it('fails closed on an unknown terminal status without inventing an action', async () => {
    const event = await preparePiProjectSwitchArchivedEvent(
      baseCommand(),
      async () => ({ status: 'somethingElse' }),
    );

    expect(event).toEqual({
      type: 'piProjectSwitchArchived',
      id: 'project-switch-1',
      success: false,
      inputDigest: INPUT_DIGEST,
      code: 'PI_PROJECT_SWITCH_STATE_CORRUPT',
      message: 'project-switch archive returned an unknown terminal status',
      conversationId: 'source-conversation',
      executionOwnerConversationId: 'source-conversation',
      processGeneration: '17',
    });
    expect(event).not.toHaveProperty('action');
  });

  it.each([
    ['PROJECT_SWITCH_PENDING', 'project-switch adoption is pending'],
    ['PI_PROJECT_SWITCH_BUSY', 'project switch is busy'],
    ['PI_PROJECT_SWITCH_PERSISTENCE_MISSING', 'expected Pi persistence is absent'],
  ])('forwards a typed primitive error code %s verbatim for the Rust retryability map', async (code, message) => {
    const event = await preparePiProjectSwitchArchivedEvent(
      baseCommand(),
      async () => {
        throw new PiProjectSwitchStateError(code, message);
      },
    );

    expect(event).toEqual({
      type: 'piProjectSwitchArchived',
      id: 'project-switch-1',
      success: false,
      inputDigest: INPUT_DIGEST,
      code,
      message,
      conversationId: 'source-conversation',
      executionOwnerConversationId: 'source-conversation',
      processGeneration: '17',
    });
    expect(event).not.toHaveProperty('action');
  });

  it('scrubs an untyped native error to a safe IO code and message', async () => {
    const nativeError = Object.assign(
      new Error('EACCES: /private/secret/path leaked transcript hello'),
      { code: 'EACCES' },
    );
    const event = await preparePiProjectSwitchArchivedEvent(
      baseCommand(),
      async () => {
        throw nativeError;
      },
    );

    expect(event).toEqual({
      type: 'piProjectSwitchArchived',
      id: 'project-switch-1',
      success: false,
      inputDigest: INPUT_DIGEST,
      code: 'PI_PROJECT_SWITCH_IO_FAILED',
      message: 'Pi project-switch archive failed unexpectedly',
      conversationId: 'source-conversation',
      executionOwnerConversationId: 'source-conversation',
      processGeneration: '17',
    });
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain('/private/secret/path');
    expect(serialized).not.toContain('transcript hello');
    expect(serialized).not.toContain('EACCES');
  });

  it('reads owner and process-generation attestation only from the bound-identity env', async () => {
    process.env.ORION_BOUND_CONVERSATION_ID = 'other-owner';
    process.env.ORION_PROCESS_GENERATION = '42';

    const event = await preparePiProjectSwitchArchivedEvent(
      baseCommand(),
      async () => ({ status: 'archived' }),
    );

    // Attestation is env-derived (the sidecar's real bound identity), never
    // echoed from the request — a replaced generation therefore fails the Rust
    // exact-generation match closed instead of mutating stale state.
    expect(event.conversationId).toBe('other-owner');
    expect(event.executionOwnerConversationId).toBe('other-owner');
    expect(event.processGeneration).toBe('42');
    expect(event.inputDigest).toBe(INPUT_DIGEST);
  });

  it('echoes the caller input digest exactly', async () => {
    const digest = 'b'.repeat(64);
    const event = await preparePiProjectSwitchArchivedEvent(
      baseCommand({ inputDigest: digest }),
      async () => ({ status: 'adopted' }),
    );
    expect(event.inputDigest).toBe(digest);
  });
});
