import { describe, expect, it } from 'vitest';
import { decideToolAccess } from '../../../src-tauri/sidecar/permissions/decide-tool-access.mjs';

const projectPath = '/workspace/project';
const toolKey = 'builtin::Bash';

describe('access-profile deterministic acceptance', () => {
  it('keeps blocks effective in Unrestricted', () => {
    expect(decideToolAccess({
      toolKey,
      accessMode: 'unrestricted',
      projectPath,
      activeRules: [{ toolKey, decision: 'block', scopeKind: 'global', projectPath: '__global__' }],
    })).toMatchObject({ behavior: 'deny', reason: 'global_block' });
  });

  it('does not let an allow cross the Sandboxed containment boundary', () => {
    expect(decideToolAccess({
      toolKey,
      accessMode: 'sandboxed',
      projectPath,
      containment: 'outside',
      activeRules: [{ toolKey, decision: 'allow', scopeKind: 'project', projectPath }],
    })).toMatchObject({ behavior: 'deny', reason: 'sandbox_boundary' });
  });

  it('fails approval-sensitive unattended work closed', () => {
    expect(decideToolAccess({
      toolKey,
      accessMode: 'sandboxed',
      projectPath,
      containment: 'inside',
      requiresApproval: true,
      userAvailable: false,
    })).toMatchObject({ behavior: 'deny', reason: 'user_unavailable' });
  });
});
