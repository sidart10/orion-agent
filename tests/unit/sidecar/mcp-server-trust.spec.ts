import { describe, expect, it } from 'vitest';
import { decideMcpToolPermission } from '../../../src-tauri/sidecar/permissions/mcp-tool-decision.mjs';

const sandboxed = {
  accessMode: 'sandboxed',
  activeRules: [],
  projectPath: '/work',
  userAvailable: true,
};

describe('MCP trust and access-profile contract', () => {
  it.each(['shadcn', 'docs', 'claude-code-docs', 'orion'])(
    'auto-allows baked-in control-plane server %s',
    (serverName) => {
      expect(decideMcpToolPermission({
        ...sandboxed, serverName, toolName: 'read', internalServers: null,
      })).toMatchObject({ behavior: 'allow', source: 'trusted_control_plane' });
    },
  );

  it('auto-allows a dynamically registered internal server', () => {
    expect(decideMcpToolPermission({
      ...sandboxed, serverName: 'canvas', toolName: 'render',
      internalServers: new Set(['canvas']),
    })).toMatchObject({ behavior: 'allow', source: 'trusted_control_plane' });
  });

  it('prompts for an ordinary external server in Sandboxed mode', () => {
    expect(decideMcpToolPermission({
      ...sandboxed, serverName: 'slack', toolName: 'send_message', internalServers: new Set(),
    })).toMatchObject({ behavior: 'prompt', source: 'approval_required' });
  });

  it('de-trusts an external definition that collides with a baked-in name', () => {
    expect(decideMcpToolPermission({
      ...sandboxed, serverName: 'docs', toolName: 'read', internalServers: new Set(['docs']),
      externallyDefinedServers: new Set(['docs']),
    })).toMatchObject({ behavior: 'prompt', source: 'approval_required' });
  });

  it('fails closed for an external tool when no user is available', () => {
    expect(decideMcpToolPermission({
      ...sandboxed, userAvailable: false, serverName: 'slack', toolName: 'send_message',
      internalServers: new Set(),
    })).toMatchObject({ behavior: 'deny', source: 'user_unavailable' });
  });

  it('allows ordinary external tools by default in Unrestricted mode', () => {
    expect(decideMcpToolPermission({
      ...sandboxed, accessMode: 'unrestricted', serverName: 'slack', toolName: 'send_message',
      internalServers: new Set(),
    })).toMatchObject({ behavior: 'allow', source: 'unrestricted_default' });
  });

  it('keeps explicit blocks absolute in Unrestricted mode', () => {
    expect(decideMcpToolPermission({
      ...sandboxed, accessMode: 'unrestricted', serverName: 'slack', toolName: 'send_message',
      internalServers: new Set(), activeRules: [{
        toolKey: 'mcp__slack__send_message', decision: 'block', scopeKind: 'global',
        projectPath: '__global__',
      }],
    })).toMatchObject({ behavior: 'deny', source: 'global_block' });
  });
});
