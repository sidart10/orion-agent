import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  classifyVaultIndexWriteIntent,
  createVaultIndexPreToolUseGuard,
} from '../../../../src-tauri/sidecar/vault-index/write-guard.mjs';

describe('vault-index write guard', () => {
  function withVault(fn: (root: string) => void | Promise<void>) {
    const root = mkdtempSync(join(tmpdir(), 'orion-vault-index-guard-'));
    try {
      return fn(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  function hookInput(filePath: string) {
    return {
      hook_event_name: 'PreToolUse',
      tool_name: 'Write',
      tool_input: { file_path: filePath },
    };
  }

  it('does nothing when the runtime queue gate is disabled', () => withVault((root) => {
    const decision = classifyVaultIndexWriteIntent(hookInput(join(root, 'Resources/research/index.md')), {
      ORION_VAULT_ROOT: root,
    });
    expect(decision).toMatchObject({ action: 'allow', reason: 'disabled' });
  }));

  it('denies direct writes to managed index.md and log.md documents', () => withVault((root) => {
    const env = {
      ORION_VAULT_INDEX_QUEUE_HOOKS: '1',
      ORION_VAULT_ROOT: root,
    };
    expect(classifyVaultIndexWriteIntent(hookInput(join(root, 'Resources/research/index.md')), env)).toMatchObject({
      action: 'deny',
      reason: 'managed-vault-index-document',
      relPath: 'Resources/research/index.md',
    });
    expect(classifyVaultIndexWriteIntent(hookInput(join(root, 'Projects/app/log.md')), env)).toMatchObject({
      action: 'deny',
      reason: 'managed-vault-index-document',
      relPath: 'Projects/app/log.md',
    });
  }));

  it('denies writes to excluded session-log, generated-state, and secret-like paths', () => withVault((root) => {
    const env = {
      ORION_VAULT_INDEX_QUEUE_HOOKS: '1',
      ORION_VAULT_ROOT: root,
    };
    expect(classifyVaultIndexWriteIntent(hookInput(join(root, '.orion/logs/session.md')), env)).toMatchObject({
      action: 'deny',
      reason: 'session-log-source',
    });
    expect(classifyVaultIndexWriteIntent(hookInput(join(root, '.orion/vault-index-maintenance/queue/pending.json')), env)).toMatchObject({
      action: 'deny',
      reason: 'generated-vault-index-state',
    });
    expect(classifyVaultIndexWriteIntent(hookInput(join(root, 'Resources/research/.env')), env)).toMatchObject({
      action: 'deny',
      reason: 'secret-like-path',
    });
  }));

  it('allows normal material writes inside the vault and ignores files outside the vault', () => withVault((root) => {
    const env = {
      ORION_VAULT_INDEX_QUEUE_HOOKS: '1',
      ORION_VAULT_ROOT: root,
    };
    expect(classifyVaultIndexWriteIntent(hookInput(join(root, 'Resources/research/notes.md')), env)).toMatchObject({
      action: 'allow',
      reason: 'material-vault-write',
      relPath: 'Resources/research/notes.md',
    });
    expect(classifyVaultIndexWriteIntent(hookInput('/tmp/outside.md'), env)).toMatchObject({
      action: 'allow',
      reason: 'outside-vault',
    });
  }));

  it('returns a PreToolUse deny result with a repair command hint', async () => withVault(async (root) => {
    const savedEnv = { ...process.env };
    const log = vi.fn();
    try {
      process.env.ORION_VAULT_INDEX_QUEUE_HOOKS = '1';
      process.env.ORION_VAULT_ROOT = root;
      const guard = createVaultIndexPreToolUseGuard({ log });
      const result = await guard.hooks[0](hookInput(join(root, 'Resources/research/index.md')));
      expect(result.hookSpecificOutput).toMatchObject({
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
      });
      expect(result.hookSpecificOutput.reason).toContain('orion para index repair --write');
      expect(log).toHaveBeenCalledWith(expect.stringContaining('managed-vault-index-document'));
    } finally {
      for (const key of Object.keys(process.env)) {
        if (!(key in savedEnv)) delete process.env[key];
      }
      Object.assign(process.env, savedEnv);
    }
  }));
});
