/**
 * WS-A1.4 — connection-free tool→server routing index.
 *
 * Verifies the anti-fan-out mechanism: ExternalMcpManager resolves which server
 * owns a tool by READING the on-disk snapshots ({vault}/.orion/mcp-tools/*.json)
 * — never by connecting to discover. Drives the REAL requireVaultRoot via a temp
 * ORION_VAULT_ROOT so no module mocking is needed (robust in a git worktree).
 *
 * Plan: pi-mcp-robustness-and-engine-parity — Task A1.4 VALIDATE.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ExternalMcpManager } from '../../../../src-tauri/sidecar/engine/external-mcp-manager.mjs';

let vaultRoot: string;
let snapDir: string;
const prevVault = process.env.ORION_VAULT_ROOT;

function writeSnapshot(file: string, server: string, toolNames: string[]) {
  writeFileSync(
    join(snapDir, file),
    JSON.stringify({
      server,
      discoveredAt: '2026-06-30T00:00:00.000Z',
      tools: toolNames.map((name) => ({
        name,
        description: `${name} desc`,
        annotations: { readOnly: false, destructive: false, openWorld: false },
        inputSchema: null,
      })),
    }),
    'utf-8',
  );
}

beforeEach(() => {
  vaultRoot = mkdtempSync(join(tmpdir(), 'orion-routing-idx-'));
  snapDir = join(vaultRoot, '.orion', 'mcp-tools');
  mkdirSync(snapDir, { recursive: true });
  process.env.ORION_VAULT_ROOT = vaultRoot;
});

afterEach(() => {
  if (prevVault === undefined) delete process.env.ORION_VAULT_ROOT;
  else process.env.ORION_VAULT_ROOT = prevVault;
  try {
    rmSync(vaultRoot, { recursive: true, force: true });
  } catch {
    /* best-effort */
  }
});

describe('ExternalMcpManager — connection-free routing index (WS-A1.4)', () => {
  it('routes a tool present in an on-disk snapshot WITHOUT connecting', () => {
    writeSnapshot('exa__abc.json', 'exa', ['web_search_exa']);
    const connectSpy = vi.fn();
    const mgr = new ExternalMcpManager({ exa: { command: 'node', args: [] } }, { log: vi.fn() });
    // Spy on connect to assert routing never triggers a connection.
    (mgr as unknown as { connect: unknown }).connect = connectSpy;

    expect(mgr.serverForTool('web_search_exa')).toBe('exa');
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it('returns null for an unknown tool (no fan-out, no connect)', () => {
    writeSnapshot('exa__abc.json', 'exa', ['web_search_exa']);
    const connectSpy = vi.fn();
    const mgr = new ExternalMcpManager({ exa: { command: 'node', args: [] } }, { log: vi.fn() });
    (mgr as unknown as { connect: unknown }).connect = connectSpy;

    expect(mgr.serverForTool('definitely_unknown_tool')).toBeNull();
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it('a never-snapshotted OAuth server opens ZERO browsers at session start', () => {
    // notion = an OAuth (url+auth) server with NO snapshot. Construction +
    // routing must never connect it nor emit any OAuth-redirect event.
    const emit = vi.fn();
    const mgr = new ExternalMcpManager(
      { notion: { url: 'https://mcp.notion.com', auth: 'oauth' } },
      { log: vi.fn(), emit },
    );

    // Routing a notion-owned tool resolves to null (no snapshot, not connected).
    expect(mgr.serverForTool('notion_create_page')).toBeNull();
    // No browser-launch / redirect event was emitted by construction or routing.
    const oauthEmits = emit.mock.calls.filter(([e]: unknown[]) => {
      const t = (e as { type?: string })?.type;
      return t === 'mcpOAuthRedirect' || t === 'mcpOAuthLaunchBrowser';
    });
    expect(oauthEmits).toHaveLength(0);
  });

  it('loadRoutingIndexFromDisk only indexes tools for CONFIGURED servers', () => {
    writeSnapshot('exa__abc.json', 'exa', ['web_search_exa']);
    // A stale snapshot for a server NOT in this manager's config — must be ignored.
    writeSnapshot('ghost__def.json', 'ghost', ['ghost_tool']);
    const mgr = new ExternalMcpManager({ exa: { command: 'node', args: [] } }, { log: vi.fn() });
    mgr.loadRoutingIndexFromDisk();
    expect(mgr.serverForTool('web_search_exa')).toBe('exa');
    expect(mgr.serverForTool('ghost_tool')).toBeNull();
  });

  it('purges routing entries when a server is TRULY removed (updateServerDefs)', () => {
    writeSnapshot('exa__abc.json', 'exa', ['web_search_exa']);
    const mgr = new ExternalMcpManager({ exa: { command: 'node', args: [] } }, { log: vi.fn() });
    expect(mgr.serverForTool('web_search_exa')).toBe('exa');
    // Drop exa from config entirely → its tools stop resolving.
    mgr.updateServerDefs({});
    expect(mgr.serverForTool('web_search_exa')).toBeNull();
  });
});
