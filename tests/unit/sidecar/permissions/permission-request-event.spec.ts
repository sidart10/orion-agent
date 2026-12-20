import { describe, expect, it } from 'vitest';

import {
  buildPermissionRequestEvent,
} from '../../../../src-tauri/sidecar/permissions/permission-request-event.mjs';

const base = {
  id: 'req',
  requestId: 'perm',
  input: {},
  dangerLevel: 'medium',
  dangerPatterns: [],
  conversationId: 'conv',
  projectPath: '/workspace/project',
  accessMode: 'sandboxed',
};

describe('buildPermissionRequestEvent', () => {
  it('preserves the canonical MCP proxy identity', () => {
    expect(buildPermissionRequestEvent({
      ...base,
      toolName: 'mcp__github__create_issue',
    })).toMatchObject({
      toolName: 'mcp__github__create_issue',
      toolKey: 'mcp__github__create_issue',
      serverName: 'github',
      projectPath: '/workspace/project',
      accessMode: 'sandboxed',
    });
  });

  it('normalizes Pi coding-tool names to canonical builtin identity', () => {
    expect(buildPermissionRequestEvent({ ...base, toolName: 'bash' })).toMatchObject({
      toolName: 'Bash',
      toolKey: 'builtin::Bash',
      serverName: null,
    });
  });

  // B5 (#587 Phase A): tool-card correlation is additive and explicit.
  it('carries the Pi tool-call id as toolId when supplied', () => {
    expect(buildPermissionRequestEvent({ ...base, toolName: 'bash', toolId: 'toolu_01' })).toMatchObject({
      toolId: 'toolu_01',
    });
  });

  it('emits toolId: null (never undefined) for an uncorrelated prompt', () => {
    const event = buildPermissionRequestEvent({ ...base, toolName: 'bash' });
    expect(event).toHaveProperty('toolId', null);
    expect(buildPermissionRequestEvent({ ...base, toolName: 'bash', toolId: '' })).toHaveProperty('toolId', null);
  });

  // #587 Phase C (D2): resource obligations are additive and explicit.
  it('emits resourceObligations: null for a non-path prompt and normalizes offered scopes', () => {
    expect(buildPermissionRequestEvent({ ...base, toolName: 'bash' })).toHaveProperty('resourceObligations', null);
    expect(buildPermissionRequestEvent({ ...base, toolName: 'bash', resourceObligations: [] })).toHaveProperty(
      'resourceObligations',
      null,
    );
    expect(
      buildPermissionRequestEvent({
        ...base,
        toolName: 'pi-sandbox-write',
        resourceObligations: [{ capability: 'write', presentedPath: 'a', resolvedPath: '/r/a', extra: 'dropped' }],
      }).resourceObligations,
    ).toEqual([{ capability: 'write', presentedPath: 'a', resolvedPath: '/r/a', kind: 'file', scopes: ['once'], targets: [] }]);
  });

  it('emits conversationId: null (never undefined) for a conversation-less query', () => {
    expect(buildPermissionRequestEvent({ ...base, toolName: 'bash', conversationId: undefined }))
      .toHaveProperty('conversationId', null);
  });
});
