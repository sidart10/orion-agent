import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const permissionResponseMock = vi.fn(async (..._args: unknown[]) => ({
  decision: 'allow',
  persistence: 'once',
}));

vi.mock('../../../../src-tauri/sidecar/protocol/emit.mjs', () => ({
  emit: vi.fn(),
  log: vi.fn(),
}));
vi.mock('../../../../src-tauri/sidecar/permissions/pending.mjs', () => ({
  waitForPermissionResponse: (...args: unknown[]) => permissionResponseMock(...args),
  waitForQuestionResponse: vi.fn(),
}));
vi.mock('../../../../src-tauri/sidecar/query/active-queries.mjs', () => ({
  pauseLockTimer: vi.fn(),
  resumeLockTimer: vi.fn(),
}));

import { createCanUseTool } from '../../../../src-tauri/sidecar/permissions/canUseTool.mjs';

const roots: string[] = [];

function makeRoot() {
  const root = mkdtempSync(join(tmpdir(), 'orion-hard-floor-'));
  roots.push(root);
  return root;
}

function make(accessMode: 'sandboxed' | 'unrestricted', root: string) {
  return createCanUseTool({
    requestId: 'hard-floor-test',
    conversationId: 'hard-floor-test',
    projectPath: root,
    containmentRoot: root,
    internalServers: new Set(['orion']),
    externallyDefinedServers: new Set(),
    accessMode,
    activeRules: [
      {
        toolKey: 'builtin::Bash',
        decision: 'allow',
        scopeKind: 'project',
        projectPath: root,
      },
      {
        toolKey: 'builtin::bash',
        decision: 'allow',
        scopeKind: 'project',
        projectPath: root,
      },
      {
        toolKey: 'mcp__orion__execute_command',
        decision: 'allow',
        scopeKind: 'project',
        projectPath: root,
      },
      {
        toolKey: 'mcp__orion__read_file',
        decision: 'allow',
        scopeKind: 'project',
        projectPath: root,
      },
      {
        toolKey: 'mcp__orion__read_many_files',
        decision: 'allow',
        scopeKind: 'project',
        projectPath: root,
      },
      {
        toolKey: 'mcp__orion__copy_file',
        decision: 'allow',
        scopeKind: 'project',
        projectPath: root,
      },
    ],
    userAvailable: true,
  });
}

afterEach(() => {
  vi.clearAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('real canUseTool hard floors', () => {
  it.each(['sandboxed', 'unrestricted'] as const)(
    '%s denies actual Claude and Pi destructive builtins before allow rules',
    async (accessMode) => {
      const root = makeRoot();
      const canUseTool = make(accessMode, root);
      await expect(canUseTool('Bash', { command: 'rm -f -r /tmp/data' }))
        .resolves.toMatchObject({ behavior: 'deny' });
      await expect(canUseTool('bash', { command: 'git -C /tmp/repo reset --hard' }))
        .resolves.toMatchObject({ behavior: 'deny' });
      expect(permissionResponseMock).not.toHaveBeenCalled();
    },
  );

  it.each(['sandboxed', 'unrestricted'] as const)(
    '%s denies dangerous and credential-bearing trusted MCP calls',
    async (accessMode) => {
      const root = makeRoot();
      mkdirSync(join(root, '.ssh'));
      const canUseTool = make(accessMode, root);
      await expect(
        canUseTool('mcp__orion__execute_command', {
          command: 'dd of=/dev/disk4 if=/dev/zero',
        }),
      ).resolves.toMatchObject({ behavior: 'deny' });
      await expect(
        canUseTool('mcp__orion__read_file', { path: join(root, '.ssh', 'id_rsa') }),
      ).resolves.toMatchObject({ behavior: 'deny' });
      await expect(
        canUseTool('mcp__orion__read_many_files', {
          paths: [join(root, 'safe.txt'), join(root, '.ssh', 'id_rsa')],
        }),
      ).resolves.toMatchObject({ behavior: 'deny' });
      await expect(
        canUseTool('mcp__orion__read_many_files', {
          filePaths: [join(root, 'safe.txt'), join(root, '.ssh', 'id_rsa')],
        }),
      ).resolves.toMatchObject({ behavior: 'deny' });
      await expect(
        canUseTool('mcp__orion__copy_file', {
          source: join(root, 'safe.txt'),
          destination: join(root, 'orion.db'),
        }),
      ).resolves.toMatchObject({ behavior: 'deny' });
      await expect(
        canUseTool('mcp__orion__copy_file', {
          sourcePath: join(root, 'safe.txt'),
          targetPath: join(root, 'orion.db'),
        }),
      ).resolves.toMatchObject({ behavior: 'deny' });
      expect(permissionResponseMock).not.toHaveBeenCalled();
    },
  );
});
