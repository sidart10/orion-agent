import { beforeEach, describe, expect, it, vi } from 'vitest';

const emitMock = vi.fn((..._args: unknown[]) => undefined);
// Production wire shape (SidecarCommand::PermissionResponse): `allowed`.
const permissionResponseMock = vi.fn(async (..._args: unknown[]) => ({
  requestId: 'perm', allowed: true, message: null,
}));
const questionResponseMock = vi.fn(async (..._args: unknown[]) => ({
  answered: true, answers: { q0_opt0: true },
}));

vi.mock('../../../src-tauri/sidecar/protocol/emit.mjs', () => ({
  emit: (...args: unknown[]) => emitMock(...args), log: vi.fn(), debugLog: vi.fn(),
}));
vi.mock('../../../src-tauri/sidecar/permissions/pending.mjs', () => ({
  waitForPermissionResponse: (...args: unknown[]) => permissionResponseMock(...args),
  waitForQuestionResponse: (...args: unknown[]) => questionResponseMock(...args),
}));
vi.mock('../../../src-tauri/sidecar/permissions/danger.mjs', () => ({
  getDangerLevel: vi.fn(() => 'medium'), extractDangerPatterns: vi.fn(() => []),
  getHardDangerousOperationReason: vi.fn(() => null),
  sanitizeInput: vi.fn((_tool: string, input: unknown) => input),
}));
vi.mock('../../../src-tauri/sidecar/config/constants.mjs', () => ({
  BAKED_IN_TRUSTED_SERVERS: ['orion'], FILE_TOOLS: ['Read', 'Write', 'Edit', 'Grep', 'Glob'],
}));
vi.mock('../../../src-tauri/sidecar/query/active-queries.mjs', () => ({
  pauseLockTimer: vi.fn(), resumeLockTimer: vi.fn(),
}));

import { createCanUseTool, extractToolPath, isWithinProject } from '../../../src-tauri/sidecar/permissions/canUseTool.mjs';

function make(overrides: Record<string, unknown> = {}) {
  return createCanUseTool({
    requestId: 'req', conversationId: 'conv', projectPath: '/work', containmentRoot: '/work',
    internalServers: new Set(['orion']), externallyDefinedServers: new Set(),
    accessMode: 'sandboxed', activeRules: [], userAvailable: true, ...overrides,
  });
}

beforeEach(() => vi.clearAllMocks());

describe('canUseTool current access-profile contract', () => {
  it('extracts direct and glob paths', () => {
    expect(extractToolPath('Read', { file_path: '/work/a.ts' })).toBe('/work/a.ts');
    expect(extractToolPath('Read', { path: '/work/b.ts' })).toBe('/work/b.ts');
    expect(extractToolPath('Glob', { pattern: '/work/src/**/*.ts' })).toBe('/work/src');
    expect(extractToolPath('Bash', { command: 'cd /work' })).toBeNull();
  });

  it('uses path boundaries instead of string-prefix containment', () => {
    expect(isWithinProject('/work/a.ts', '/work')).toBe(true);
    expect(isWithinProject('/work', '/work')).toBe(true);
    expect(isWithinProject('/work-backup/a.ts', '/work')).toBe(false);
  });

  it('denies a Sandboxed operation outside containment without prompting', async () => {
    const result = await make()('Write', { file_path: '/outside/a.ts' });
    expect(result.behavior).toBe('deny');
    expect(permissionResponseMock).not.toHaveBeenCalled();
  });

  it('prompts for an ordinary Sandboxed write and accepts Allow once', async () => {
    const result = await make()('Write', { file_path: '/work/a.ts' });
    expect(result.behavior).toBe('allow');
    expect(permissionResponseMock).toHaveBeenCalledOnce();
    expect(emitMock).toHaveBeenCalledWith(expect.objectContaining({
      type: 'permissionRequest', id: 'req', conversationId: 'conv',
      toolKey: 'builtin::Write', accessMode: 'sandboxed',
    }));
  });

  it('fails closed when no user is available', async () => {
    const result = await make({ userAvailable: false })('Write', { file_path: '/work/a.ts' });
    expect(result).toMatchObject({ behavior: 'deny' });
    expect(permissionResponseMock).not.toHaveBeenCalled();
  });

  it('allows Unrestricted ordinary tools without prompting', async () => {
    const result = await make({ accessMode: 'unrestricted' })('Bash', { command: 'git status' });
    expect(result.behavior).toBe('allow');
    expect(permissionResponseMock).not.toHaveBeenCalled();
  });

  it('routes valid questions through the structured response bridge', async () => {
    const questions = [{
      question: 'Continue?', header: 'Continue', multiSelect: false,
      options: [{ label: 'Yes', description: 'Continue' }, { label: 'No', description: 'Stop' }],
    }];
    const result = await make()('AskUserQuestion', { questions });
    expect(result).toMatchObject({ behavior: 'allow', updatedInput: { questions } });
    expect(emitMock).toHaveBeenCalledWith(expect.objectContaining({ type: 'questionRequest' }));
  });

  it('rejects malformed questions and non-interactive questions', async () => {
    expect((await make()('AskUserQuestion', { questions: [] })).behavior).toBe('deny');
    expect((await make({ userAvailable: false })('AskUserQuestion', {
      questions: [{ question: 'Q', options: [{}, {}] }],
    })).behavior).toBe('deny');
  });
});
