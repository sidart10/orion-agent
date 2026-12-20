import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

import {
  getToolAccessRules,
  queryToolAccessRules,
  respondToPermission,
  revokeToolAccessRule,
  saveToolAccessBlock,
} from '@/lib/ipc/permission';

describe('authoritative permission flow', () => {
  beforeEach(() => invoke.mockReset());

  it('sends an exact-request Allow once response without persistence scope', async () => {
    invoke.mockResolvedValue(undefined);
    await respondToPermission({
      conversationId: 'conv-1',
      requestId: 'perm-1',
      decision: 'allow',
      persistence: 'once',
    });
    expect(invoke).toHaveBeenCalledWith('respond_to_permission', {
      conversationId: 'conv-1',
      requestId: 'perm-1',
      decision: 'allow',
      persistence: 'once',
      scope: undefined,
      message: undefined,
    });
  });

  it('sends an explicit project-scoped Always allow response', async () => {
    invoke.mockResolvedValue(undefined);
    await respondToPermission({
      conversationId: 'conv-1',
      requestId: 'perm-2',
      decision: 'allow',
      persistence: 'always',
      scope: { kind: 'project', projectPath: '/workspace/project' },
    });
    expect(invoke).toHaveBeenCalledWith(
      'respond_to_permission',
      expect.objectContaining({
        decision: 'allow',
        persistence: 'always',
        scope: { kind: 'project', projectPath: '/workspace/project' },
      }),
    );
  });

  it('lists and revokes authoritative rules', async () => {
    invoke
      .mockResolvedValueOnce([{ id: 7, toolKey: 'mcp__github__create_issue', state: 'active' }])
      .mockResolvedValueOnce(true);
    expect(await getToolAccessRules()).toHaveLength(1);
    expect(await revokeToolAccessRule(7)).toBe(true);
    expect(invoke).toHaveBeenLastCalledWith('revoke_tool_access_rule', { id: 7 });
  });

  it('propagates persistence failures so the invocation remains pending', async () => {
    invoke.mockImplementationOnce(() => Promise.reject(new Error('Database locked')));
    await expect(
      respondToPermission({
        conversationId: 'conv-1',
        requestId: 'perm-3',
        decision: 'allow',
        persistence: 'always',
        scope: { kind: 'global' },
      }),
    ).rejects.toThrow('Database locked');
  });

  it('queries a bounded filtered page', async () => {
    invoke.mockResolvedValue({ items: [], total: 0, limit: 20, offset: 0 });
    await queryToolAccessRules({ filter: 'github', decision: 'block', limit: 20, offset: 40 });
    expect(invoke).toHaveBeenCalledWith('query_tool_access_rules', {
      filter: 'github',
      decision: 'block',
      limit: 20,
      offset: 40,
    });
  });

  it('sends canonical block edits to the dedicated settings command', async () => {
    invoke.mockResolvedValue({ id: 8, decision: 'block' });
    await saveToolAccessBlock({
      id: 8,
      toolKey: 'builtin::Bash',
      scopeKind: 'project',
      projectPath: '/vault/project',
    });
    expect(invoke).toHaveBeenCalledWith('save_tool_access_block', {
      id: 8,
      toolKey: 'builtin::Bash',
      scopeKind: 'project',
      projectPath: '/vault/project',
    });
  });
});
