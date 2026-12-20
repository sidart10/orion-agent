import { beforeEach, describe, expect, it, vi } from 'vitest';

const emitMock = vi.fn((..._args: unknown[]) => undefined);
const permissionResponseMock = vi.fn(async (..._args: unknown[]) => ({
  decision: 'allow',
  persistence: 'once',
}));
const dangerMock = vi.fn((..._args: unknown[]) => 'medium');
const hardDangerMock = vi.fn((..._args: unknown[]) => null as string | null);

vi.mock('../../../src-tauri/sidecar/protocol/emit.mjs', () => ({
  emit: (...args: unknown[]) => emitMock(...args),
  log: vi.fn(),
}));
vi.mock('../../../src-tauri/sidecar/permissions/pending.mjs', () => ({
  waitForPermissionResponse: (...args: unknown[]) => permissionResponseMock(...args),
  waitForQuestionResponse: vi.fn(),
}));
vi.mock('../../../src-tauri/sidecar/permissions/danger.mjs', () => ({
  getDangerLevel: (...args: unknown[]) => dangerMock(...args),
  getMcpToolDangerLevel: (...args: unknown[]) => dangerMock(...args),
  getHardDangerousOperationReason: (...args: unknown[]) => hardDangerMock(...args),
  extractDangerPatterns: vi.fn(() => []),
  sanitizeInput: vi.fn((_tool: string, input: unknown) => input),
}));
vi.mock('../../../src-tauri/sidecar/config/constants.mjs', () => ({
  BAKED_IN_TRUSTED_SERVERS: ['orion'],
  FILE_TOOLS: ['Read', 'Write', 'Edit', 'Glob', 'Grep'],
}));
vi.mock('../../../src-tauri/sidecar/query/active-queries.mjs', () => ({
  pauseLockTimer: vi.fn(),
  resumeLockTimer: vi.fn(),
}));

import { createCanUseTool } from '../../../src-tauri/sidecar/permissions/canUseTool.mjs';

const PROJECT = '/work';

function make(overrides: Record<string, unknown> = {}) {
  return createCanUseTool({
    requestId: 'req',
    conversationId: 'conv',
    projectPath: PROJECT,
    internalServers: new Set(['orion']),
    externallyDefinedServers: new Set(),
    accessMode: 'sandboxed',
    activeRules: [],
    userAvailable: true,
    ...overrides,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  dangerMock.mockReturnValue('medium');
  hardDangerMock.mockReturnValue(null);
});

describe('Claude canUseTool access profiles', () => {
  it.each(['sandboxed', 'unrestricted'] as const)(
    '%s denies direct synthetic credential Read before rules or prompts',
    async (accessMode) => {
      const result = await make({
        accessMode,
        activeRules: [{
          toolKey: 'builtin::Read',
          decision: 'allow',
          scopeKind: 'project',
          projectPath: PROJECT,
        }],
      })('Read', { file_path: '/work/.ssh/id_rsa' });
      expect(result).toMatchObject({ behavior: 'deny' });
      expect(permissionResponseMock).not.toHaveBeenCalled();
    },
  );

  it.each(['sandboxed', 'unrestricted'] as const)(
    '%s applies the dangerous-operation hard floor before rules or prompts',
    async (accessMode) => {
      hardDangerMock.mockReturnValue('Dangerous destructive command');
      const result = await make({
        accessMode,
        activeRules: [{
          toolKey: 'builtin::Bash',
          decision: 'allow',
          scopeKind: 'project',
          projectPath: PROJECT,
        }],
      })('Bash', { command: 'rm -rf /tmp/data' });
      expect(result).toMatchObject({ behavior: 'deny' });
      expect(permissionResponseMock).not.toHaveBeenCalled();
    },
  );

  it('unrestricted allows ordinary MCP calls without a prompt', async () => {
    const result = await make({ accessMode: 'unrestricted' })('mcp__slack__send_message', {
      channel: 'general',
    });
    expect(result).toEqual({ behavior: 'allow', updatedInput: { channel: 'general' } });
    expect(permissionResponseMock).not.toHaveBeenCalled();
  });

  it('an explicit block remains effective in unrestricted', async () => {
    const result = await make({
      accessMode: 'unrestricted',
      activeRules: [
        {
          toolKey: 'mcp__slack__send_message',
          decision: 'block',
          scopeKind: 'project',
          projectPath: PROJECT,
        },
      ],
    })('mcp__slack__send_message', {});
    expect(result.behavior).toBe('deny');
    expect(permissionResponseMock).not.toHaveBeenCalled();
  });

  it.each(['sandboxed', 'unrestricted'] as const)(
    '%s applies an explicit block before internal control-plane trust',
    async (accessMode) => {
      const result = await make({
        accessMode,
        activeRules: [
          {
            toolKey: 'mcp__orion__knowledge_search',
            decision: 'block',
            scopeKind: 'global',
            projectPath: '__global__',
          },
        ],
      })('mcp__orion__knowledge_search', { query: 'synthetic' });
      expect(result).toMatchObject({ behavior: 'deny' });
      expect(permissionResponseMock).not.toHaveBeenCalled();
    },
  );

  it('an allow rule cannot expand sandbox containment', async () => {
    const result = await make({
      activeRules: [
        {
          toolKey: 'builtin::Write',
          decision: 'allow',
          scopeKind: 'project',
          projectPath: PROJECT,
        },
      ],
    })('Write', { file_path: '/outside/file.txt', content: 'x' });
    expect(result).toMatchObject({ behavior: 'deny' });
    expect(permissionResponseMock).not.toHaveBeenCalled();
  });

  it('Allow once resolves only the exact invocation and does not add policy', async () => {
    const canUseTool = make();
    await expect(canUseTool('Bash', { command: 'git push' })).resolves.toMatchObject({
      behavior: 'allow',
    });
    await expect(canUseTool('Bash', { command: 'git push' })).resolves.toMatchObject({
      behavior: 'allow',
    });
    expect(permissionResponseMock).toHaveBeenCalledTimes(2);
  });

  it('non-interactive execution denies instead of emitting a prompt', async () => {
    const result = await make({ userAvailable: false })('mcp__slack__send_message', {});
    expect(result).toMatchObject({ behavior: 'deny' });
    expect(emitMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'permissionRequest' }),
    );
  });

  it('non-interactive AskUserQuestion denies instead of waiting for UI', async () => {
    const result = await make({ userAvailable: false })('AskUserQuestion', {
      questions: [
        {
          question: 'Choose',
          header: 'Choice',
          options: [
            { label: 'A', description: 'A' },
            { label: 'B', description: 'B' },
          ],
        },
      ],
    });
    expect(result).toMatchObject({ behavior: 'deny' });
    expect(emitMock).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'questionRequest' }));
  });
});
