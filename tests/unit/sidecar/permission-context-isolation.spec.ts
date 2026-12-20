import { beforeEach, describe, expect, it, vi } from 'vitest';

const emitMock = vi.fn((..._args: unknown[]) => undefined);
const waitMock = vi.fn(async (..._args: unknown[]) => ({
  decision: 'allow',
  persistence: 'once',
}));

vi.mock('../../../src-tauri/sidecar/protocol/emit.mjs', () => ({
  emit: (...args: unknown[]) => emitMock(...args),
  log: vi.fn(),
  debugLog: vi.fn(),
}));
vi.mock('../../../src-tauri/sidecar/permissions/pending.mjs', () => ({
  waitForPermissionResponse: (...args: unknown[]) => waitMock(...args),
  waitForQuestionResponse: vi.fn(),
}));
vi.mock('../../../src-tauri/sidecar/permissions/danger.mjs', () => ({
  getDangerLevel: vi.fn(() => 'medium'),
  getHardDangerousOperationReason: vi.fn(() => null),
  extractDangerPatterns: vi.fn(() => []),
  sanitizeInput: vi.fn((_tool: string, input: unknown) => input),
}));
vi.mock('../../../src-tauri/sidecar/config/constants.mjs', () => ({
  BAKED_IN_TRUSTED_SERVERS: ['orion'],
  FILE_TOOLS: ['Read', 'Write', 'Edit', 'Grep', 'Glob'],
}));
vi.mock('../../../src-tauri/sidecar/query/active-queries.mjs', () => ({
  pauseLockTimer: vi.fn(),
  resumeLockTimer: vi.fn(),
}));

import { createCanUseTool } from '../../../src-tauri/sidecar/permissions/canUseTool.mjs';

function make(requestId: string, conversationId: string, projectPath: string) {
  return createCanUseTool({
    requestId,
    conversationId,
    projectPath,
    containmentRoot: projectPath,
    internalServers: new Set(['orion']),
    externallyDefinedServers: new Set(),
    accessMode: 'sandboxed',
    activeRules: [],
    userAvailable: true,
  });
}

beforeEach(() => vi.clearAllMocks());

describe('Permission Context Isolation', () => {
  it('keeps each project containment root independent', async () => {
    const alpha = make('req-a', 'conv-a', '/projects/alpha');
    const beta = make('req-b', 'conv-b', '/projects/beta');

    expect((await alpha('Read', { file_path: '/projects/alpha/a.ts' })).behavior).toBe('allow');
    expect((await beta('Read', { file_path: '/projects/beta/b.ts' })).behavior).toBe('allow');
    expect(waitMock).toHaveBeenCalledTimes(2);
  });

  it('routes prompts through the owning request and conversation', async () => {
    const alpha = make('req-a', 'conv-a', '/projects/alpha');
    const beta = make('req-b', 'conv-b', '/projects/beta');

    await alpha('Write', { file_path: '/projects/alpha/a.ts' });
    await beta('Write', { file_path: '/projects/beta/b.ts' });

    const events = emitMock.mock.calls.map(([event]) => event as Record<string, unknown>);
    expect(events.map(({ id, conversationId }) => ({ id, conversationId }))).toEqual([
      { id: 'req-a', conversationId: 'conv-a' },
      { id: 'req-b', conversationId: 'conv-b' },
    ]);
    expect(waitMock).toHaveBeenCalledTimes(2);
  });

  it('does not let a rule from one query leak into another', async () => {
    const allowed = createCanUseTool({
      requestId: 'req-a', conversationId: 'conv-a', projectPath: '/work',
      containmentRoot: '/work', internalServers: new Set(), externallyDefinedServers: new Set(),
      accessMode: 'sandboxed', userAvailable: true,
      activeRules: [{
        toolKey: 'builtin::Bash', scopeKind: 'global', projectPath: '__global__', decision: 'allow',
      }],
    });
    const prompted = make('req-b', 'conv-b', '/work');

    expect((await allowed('Bash', { command: 'git status' })).behavior).toBe('allow');
    await prompted('Bash', { command: 'git status' });
    expect(waitMock).toHaveBeenCalledTimes(1);
  });
});
