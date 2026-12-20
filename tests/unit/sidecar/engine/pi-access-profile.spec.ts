import { describe, expect, it, vi } from 'vitest';

import {
  PI_SECURITY_PROFILE_REVISION,
  buildPiAccessProfile,
  buildPiInternalAccessProfile,
  buildPreapprovedToolRules,
  buildPiSecurityFingerprint,
} from '../../../../src-tauri/sidecar/engine/pi-access-profile.mjs';
import { createSandboxPromptBridge } from '../../../../src-tauri/sidecar/engine/pi-sandbox/prompt-bridge.mjs';

describe('Pi access profiles', () => {
  it('maps the one-release bypass value to unrestricted but defaults unknown values safe', () => {
    expect(buildPiAccessProfile({ permissionMode: 'bypassPermissions' }).accessMode)
      .toBe('unrestricted');
    expect(buildPiAccessProfile({ permissionMode: 'invalid' }).accessMode)
      .toBe('sandboxed');
  });

  it('defines background execution as sandboxed and non-interactive', () => {
    expect(buildPiInternalAccessProfile()).toMatchObject({
      accessMode: 'sandboxed',
      userAvailable: false,
      securityProfileRevision: PI_SECURITY_PROFILE_REVISION,
    });
    expect(buildPiInternalAccessProfile().securityFingerprint).toMatch(/^[a-f0-9]{64}$/);
  });

  it('accepts only canonical preapproved tool identities', () => {
    expect(buildPreapprovedToolRules(JSON.stringify([
      'builtin::Bash',
      'mcp__github__create_issue',
      'Bash',
      'builtin::Bash',
    ]), '/project')).toEqual([
      { toolKey: 'builtin::Bash', decision: 'allow', scopeKind: 'project', projectPath: '/project' },
      { toolKey: 'mcp__github__create_issue', decision: 'allow', scopeKind: 'project', projectPath: '/project' },
    ]);
  });

  it('Allow once leaves no reusable path authority', async () => {
    const canUseTool = vi.fn(async () => ({ behavior: 'allow' }));
    const bridge = createSandboxPromptBridge({ canUseTool, log: vi.fn() });

    expect(await bridge.promptRead('/outside/read.txt')).toEqual({ allowed: true });
    expect(await bridge.promptWrite('/outside/write.txt')).toEqual({ allowed: true });
    expect(canUseTool).toHaveBeenCalledTimes(2);
  });

  it('fingerprints canonical project, cwd, rules, mode, and revision deterministically', () => {
    const base = {
      accessMode: 'sandboxed' as const,
      projectPath: '/work/project',
      effectiveCwd: '/work/project',
      securityProfileRevision: PI_SECURITY_PROFILE_REVISION,
      activeRules: [
        { toolKey: 'builtin::Bash', decision: 'allow', scopeKind: 'project', projectPath: '/work/project' },
        { toolKey: 'mcp__slack__send', decision: 'block', scopeKind: 'global', projectPath: '__global__' },
      ],
    };
    const reversed = { ...base, activeRules: [...base.activeRules].reverse() };
    expect(buildPiSecurityFingerprint(base)).toBe(buildPiSecurityFingerprint(reversed));
    expect(buildPiSecurityFingerprint({ ...base, activeRules: base.activeRules.slice(1) }))
      .not.toBe(buildPiSecurityFingerprint(base));
    expect(buildPiSecurityFingerprint({ ...base, projectPath: '/work/other' }))
      .not.toBe(buildPiSecurityFingerprint(base));
    expect(buildPiSecurityFingerprint({ ...base, effectiveCwd: '/work/project/subdir' }))
      .not.toBe(buildPiSecurityFingerprint(base));
  });
});
