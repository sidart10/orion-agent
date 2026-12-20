import { invoke } from '@tauri-apps/api/core';

export type LineageMode = 'fork' | 'merge';

export interface LineageSessionResult {
  sessionId: string;
  conversationId: string;
}

export interface StableLineageTargetOpts {
  targetSessionId?: string;
  targetConversationId?: string;
  displayName?: string;
}

export type ForkSessionOpts = StableLineageTargetOpts;
export type MergeSessionsOpts = StableLineageTargetOpts;

const DURABLE_LINEAGE_ID = /^[A-Za-z0-9_-]{1,128}$/;

interface StructuredLineageRejection {
  code: string;
  message: string;
  mode: LineageMode;
  targetSessionId: string;
  targetConversationId: string;
  retryable: boolean;
}

export class LineageSessionError extends Error {
  readonly code: string;
  readonly mode: LineageMode;
  readonly targetSessionId: string;
  readonly targetConversationId: string;
  readonly retryable: boolean;

  constructor(input: {
    code: string;
    message: string;
    mode: LineageMode;
    targetSessionId: string;
    targetConversationId: string;
    retryable: boolean;
  }) {
    super(input.message);
    this.name = 'LineageSessionError';
    this.code = input.code;
    this.mode = input.mode;
    this.targetSessionId = input.targetSessionId;
    this.targetConversationId = input.targetConversationId;
    this.retryable = input.retryable;
  }
}

export class LineageIndeterminateError extends LineageSessionError {
  constructor(input: ConstructorParameters<typeof LineageSessionError>[0]) {
    super(input);
    this.name = 'LineageIndeterminateError';
  }
}

function isStructuredLineageRejection(
  value: unknown,
  mode: LineageMode,
  targetSessionId: string,
  targetConversationId: string,
): value is StructuredLineageRejection {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  const expectedKeys = [
    'code',
    'message',
    'mode',
    'retryable',
    'targetConversationId',
    'targetSessionId',
  ];
  return (
    Object.keys(candidate).sort().join('\0') === expectedKeys.sort().join('\0') &&
    typeof candidate.code === 'string' &&
    typeof candidate.message === 'string' &&
    candidate.mode === mode &&
    candidate.targetSessionId === targetSessionId &&
    candidate.targetConversationId === targetConversationId &&
    typeof candidate.retryable === 'boolean'
  );
}

function targetPair(mode: LineageMode, opts?: StableLineageTargetOpts) {
  const hasSession = opts?.targetSessionId !== undefined;
  const hasConversation = opts?.targetConversationId !== undefined;
  if (hasSession !== hasConversation) {
    throw new TypeError(
      'targetSessionId and targetConversationId must be provided together',
    );
  }
  if (hasSession && hasConversation) {
    assertDurableLineageId(opts!.targetSessionId!);
    assertDurableLineageId(opts!.targetConversationId!);
    return {
      targetSessionId: opts!.targetSessionId!,
      targetConversationId: opts!.targetConversationId!,
    };
  }
  const operationId = crypto.randomUUID();
  return {
    targetSessionId: `orion-${mode}-${operationId}`,
    targetConversationId: `conv_${mode}-${operationId}`,
  };
}

function assertDurableLineageId(value: string): void {
  if (!DURABLE_LINEAGE_ID.test(value)) {
    throw new TypeError(
      'A durable lineage ID must be 1-128 ASCII letters, digits, hyphens, or underscores',
    );
  }
}

function commandError(
  rejection: unknown,
  mode: LineageMode,
  targetSessionId: string,
  targetConversationId: string,
): LineageSessionError {
  const structured = isStructuredLineageRejection(
    rejection,
    mode,
    targetSessionId,
    targetConversationId,
  )
    ? rejection
    : {
        code: 'LINEAGE_COMMAND_FAILED',
        message: 'Session lineage command failed',
        retryable: false,
      };
  const input = {
    ...structured,
    mode,
    targetSessionId,
    targetConversationId,
  };
  return structured.code.includes('INDETERMINATE')
    ? new LineageIndeterminateError(input)
    : new LineageSessionError(input);
}

function isExactLineageResult(
  value: unknown,
  targetSessionId: string,
  targetConversationId: string,
): value is LineageSessionResult {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    Object.keys(candidate).sort().join('\0') ===
      ['conversationId', 'sessionId'].join('\0') &&
    candidate.sessionId === targetSessionId &&
    candidate.conversationId === targetConversationId
  );
}

async function invokeLineage(
  command: 'fork_session' | 'merge_sessions',
  mode: LineageMode,
  sourceArgs: Record<string, unknown>,
  opts?: StableLineageTargetOpts,
): Promise<LineageSessionResult> {
  const { targetSessionId, targetConversationId } = targetPair(mode, opts);
  let result: unknown;
  try {
    result = await invoke<unknown>(command, {
      args: {
        ...sourceArgs,
        targetSessionId,
        targetConversationId,
        displayName: opts?.displayName ?? null,
      },
    });
  } catch (error) {
    throw commandError(error, mode, targetSessionId, targetConversationId);
  }
  if (!isExactLineageResult(result, targetSessionId, targetConversationId)) {
    throw new LineageIndeterminateError({
      code: 'LINEAGE_RESPONSE_INDETERMINATE',
      message: 'Session lineage response could not be verified',
      mode,
      targetSessionId,
      targetConversationId,
      retryable: true,
    });
  }
  return result;
}

export async function forkSession(
  parentConversationId: string,
  opts?: ForkSessionOpts,
): Promise<LineageSessionResult> {
  assertDurableLineageId(parentConversationId);
  return invokeLineage('fork_session', 'fork', { parentConversationId }, opts);
}

export async function mergeSessions(
  sourceConversationIds: string[],
  opts?: MergeSessionsOpts,
): Promise<LineageSessionResult> {
  sourceConversationIds.forEach(assertDurableLineageId);
  return invokeLineage('merge_sessions', 'merge', { sourceConversationIds }, opts);
}
