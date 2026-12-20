import { describe, expect, it } from 'vitest';

import {
  decideToolAccess,
  findActiveToolRule,
} from '../../../../src-tauri/sidecar/permissions/decide-tool-access.mjs';

const PROJECT = '/Users/example/Orion/vaults/u/Projects/alpha';
const TOOL_KEY = 'mcp__slack__send_message';

function decide(overrides: Record<string, unknown> = {}) {
  return decideToolAccess({
    toolKey: TOOL_KEY,
    accessMode: 'sandboxed',
    activeRules: [],
    projectPath: PROJECT,
    containment: 'inside',
    trustedControlPlane: false,
    requiresApproval: true,
    userAvailable: true,
    ...overrides,
  });
}

describe('findActiveToolRule', () => {
  it('uses the exact project rule before the global rule', () => {
    const rules = [
      {
        toolKey: TOOL_KEY,
        decision: 'block',
        scopeKind: 'project',
        projectPath: PROJECT,
      },
      {
        toolKey: TOOL_KEY,
        decision: 'allow',
        scopeKind: 'global',
        projectPath: '__global__',
      },
    ];

    expect(findActiveToolRule(rules, TOOL_KEY, PROJECT)).toEqual(rules[0]);
  });

  it.each([
    ['global block before project allow', ['global-block', 'project-allow']],
    ['global block after project allow', ['project-allow', 'global-block']],
  ])('%s', (_label, order) => {
    const rows = {
      'global-block': { toolKey: TOOL_KEY, decision: 'block', scopeKind: 'global', projectPath: '__global__' },
      'project-allow': { toolKey: TOOL_KEY, decision: 'allow', scopeKind: 'project', projectPath: PROJECT },
    } as const;
    expect(findActiveToolRule(order.map((key) => rows[key as keyof typeof rows]), TOOL_KEY, PROJECT))
      .toMatchObject({ decision: 'block', scopeKind: 'global' });
  });

  it('does not apply a rule from another project', () => {
    expect(
      findActiveToolRule(
        [
          {
            toolKey: TOOL_KEY,
            decision: 'allow',
            scopeKind: 'project',
            projectPath: '/another/project',
          },
        ],
        TOOL_KEY,
        PROJECT,
      ),
    ).toBeNull();
  });
});

describe('decideToolAccess precedence', () => {
  it('hard floors override explicit allow and unrestricted', () => {
    expect(
      decide({
        accessMode: 'unrestricted',
        hardDenyReason: 'protected credential path',
        activeRules: [
          {
            toolKey: TOOL_KEY,
            decision: 'allow',
            scopeKind: 'project',
            projectPath: PROJECT,
          },
        ],
      }),
    ).toMatchObject({ behavior: 'deny', reason: 'hard_floor' });
  });

  it('explicit project blocks override unrestricted', () => {
    expect(
      decide({
        accessMode: 'unrestricted',
        activeRules: [
          {
            toolKey: TOOL_KEY,
            decision: 'block',
            scopeKind: 'project',
            projectPath: PROJECT,
          },
          {
            toolKey: TOOL_KEY,
            decision: 'allow',
            scopeKind: 'global',
            projectPath: '__global__',
          },
        ],
      }),
    ).toMatchObject({ behavior: 'deny', reason: 'project_block' });
  });

  it.each([
    ['global block first', ['global-block', 'project-allow']],
    ['project allow first', ['project-allow', 'global-block']],
  ])('%s: global block overrides project allow', (_label, order) => {
    const rows = {
      'global-block': { toolKey: TOOL_KEY, decision: 'block', scopeKind: 'global', projectPath: '__global__' },
      'project-allow': { toolKey: TOOL_KEY, decision: 'allow', scopeKind: 'project', projectPath: PROJECT },
    } as const;
    expect(decide({ accessMode: 'unrestricted', activeRules: order.map((key) => rows[key as keyof typeof rows]) }))
      .toMatchObject({ behavior: 'deny', reason: 'global_block' });
  });

  it('sandbox boundaries override explicit allow', () => {
    expect(
      decide({
        containment: 'outside',
        activeRules: [
          {
            toolKey: TOOL_KEY,
            decision: 'allow',
            scopeKind: 'project',
            projectPath: PROJECT,
          },
        ],
      }),
    ).toMatchObject({ behavior: 'deny', reason: 'sandbox_boundary' });
  });

  it('an exact allow suppresses an in-boundary approval prompt', () => {
    expect(
      decide({
        activeRules: [
          {
            toolKey: TOOL_KEY,
            decision: 'allow',
            scopeKind: 'global',
            projectPath: '__global__',
          },
        ],
      }),
    ).toEqual({ behavior: 'allow', reason: 'global_allow' });
  });

  it('unrestricted allows ordinary operations without prompting', () => {
    expect(decide({ accessMode: 'unrestricted' })).toEqual({
      behavior: 'allow',
      reason: 'unrestricted_default',
    });
  });

  it('sandboxed safe operations and trusted control-plane tools are allowed', () => {
    expect(decide({ requiresApproval: false })).toEqual({
      behavior: 'allow',
      reason: 'sandbox_safe',
    });
    expect(decide({ trustedControlPlane: true })).toEqual({
      behavior: 'allow',
      reason: 'trusted_control_plane',
    });
  });

  it('sandboxed risky operations prompt only when a user is available', () => {
    expect(decide()).toEqual({ behavior: 'prompt', reason: 'approval_required' });
    expect(decide({ userAvailable: false })).toMatchObject({
      behavior: 'deny',
      reason: 'user_unavailable',
    });
  });

  it.each(['', 'Bash', 'mcp____tool', 'builtin::'])(
    'denies malformed canonical identity %j',
    (toolKey) => {
      expect(decide({ toolKey, accessMode: 'unrestricted' })).toMatchObject({
        behavior: 'deny',
        reason: 'hard_floor',
      });
    },
  );

  it('denies invalid or missing access modes instead of guessing', () => {
    expect(decide({ accessMode: undefined })).toMatchObject({
      behavior: 'deny',
      reason: 'hard_floor',
    });
    expect(decide({ accessMode: 'bypassPermissions' })).toMatchObject({
      behavior: 'deny',
      reason: 'hard_floor',
    });
  });
});
