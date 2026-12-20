/**
 * WS-A1.6 — ExternalMcpManager.getFlattenableToolDefs() + filterServerToolDefs().
 *
 * Verifies the CONNECTION-FREE, browser-storm-safe source of the flatten defs:
 *   - snapshot-backed defs are returned WITHOUT connecting,
 *   - a never-snapshotted OAuth server is DEFERRED (never eager-connected/listed),
 *   - a non-OAuth stdio server with no snapshot is eager-listed ONLY when
 *     eagerStdio:true,
 *   - per-server allow/deny filtering caps the flattened surface.
 *
 * Mirrors pi-mcp-routing-index.spec.ts: drives the REAL requireVaultRoot via a
 * temp ORION_VAULT_ROOT so no module mocking is needed (robust in a worktree).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  ExternalMcpManager,
  filterServerToolDefs,
} from '../../../../src-tauri/sidecar/engine/external-mcp-manager.mjs';

let vaultRoot: string;
let snapDir: string;
const prevVault = process.env.ORION_VAULT_ROOT;

function writeSnapshot(
  file: string,
  server: string,
  tools: Array<{ name: string; description?: string; inputSchema?: unknown }>,
) {
  writeFileSync(
    join(snapDir, file),
    JSON.stringify({
      server,
      discoveredAt: '2026-06-30T00:00:00.000Z',
      tools: tools.map((t) => ({
        name: t.name,
        description: t.description ?? `${t.name} desc`,
        annotations: { readOnly: false, destructive: false, openWorld: false },
        inputSchema: t.inputSchema ?? null,
      })),
    }),
    'utf-8',
  );
}

beforeEach(() => {
  vaultRoot = mkdtempSync(join(tmpdir(), 'orion-flatten-defs-'));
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

describe('ExternalMcpManager.getFlattenableToolDefs (WS-A1.6)', () => {
  it('returns snapshot-backed defs connection-free (no connect), preserving inputSchema', async () => {
    writeSnapshot('exa__abc.json', 'exa', [
      {
        name: 'web_search_exa',
        description: 'Semantic web search',
        inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
      },
    ]);
    const connectSpy = vi.fn();
    const mgr = new ExternalMcpManager({ exa: { command: 'node', args: [] } }, { log: vi.fn() });
    (mgr as unknown as { connect: unknown }).connect = connectSpy;

    const { defs, deferredOAuthServers } = await mgr.getFlattenableToolDefs({ eagerStdio: false });
    expect(connectSpy).not.toHaveBeenCalled();
    expect(deferredOAuthServers).toEqual([]);
    expect(defs).toHaveLength(1);
    expect(defs[0].serverName).toBe('exa');
    expect(defs[0].tools).toEqual([
      {
        name: 'web_search_exa',
        description: 'Semantic web search',
        inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
      },
    ]);
  });

  it('DEFERS a never-snapshotted OAuth server — never eager-connected or listed', async () => {
    const emit = vi.fn();
    const mgr = new ExternalMcpManager(
      { notion: { url: 'https://mcp.notion.com', auth: 'oauth' } },
      { log: vi.fn(), emit },
    );
    const connectSpy = vi.fn();
    const listSpy = vi.fn();
    (mgr as unknown as { connect: unknown }).connect = connectSpy;
    (mgr as unknown as { listTools: unknown }).listTools = listSpy;

    const { defs, deferredOAuthServers } = await mgr.getFlattenableToolDefs({ eagerStdio: true });
    expect(defs).toEqual([]);
    expect(deferredOAuthServers).toEqual(['notion']);
    expect(connectSpy).not.toHaveBeenCalled();
    expect(listSpy).not.toHaveBeenCalled();
    const oauthEmits = emit.mock.calls.filter(([e]: unknown[]) => {
      const t = (e as { type?: string })?.type;
      return t === 'mcpOAuthRedirect' || t === 'mcpOAuthLaunchBrowser';
    });
    expect(oauthEmits).toHaveLength(0);
  });

  it('eager-lists a non-OAuth stdio server with no snapshot when eagerStdio:true', async () => {
    const mgr = new ExternalMcpManager({ exa: { command: 'node', args: [] } }, { log: vi.fn() });
    const listSpy = vi.fn(async () => [
      { name: 'web_search_exa', description: 'd', inputSchema: { type: 'object' } },
    ]);
    (mgr as unknown as { listTools: unknown }).listTools = listSpy;

    const { defs } = await mgr.getFlattenableToolDefs({ eagerStdio: true });
    expect(listSpy).toHaveBeenCalledWith('exa');
    expect(defs).toHaveLength(1);
    expect(defs[0].serverName).toBe('exa');
    expect(defs[0].tools[0].name).toBe('web_search_exa');
  });

  it('does NOT eager-list a snapshotless stdio server when eagerStdio:false', async () => {
    const mgr = new ExternalMcpManager({ exa: { command: 'node', args: [] } }, { log: vi.fn() });
    const listSpy = vi.fn();
    (mgr as unknown as { listTools: unknown }).listTools = listSpy;

    const { defs, deferredOAuthServers } = await mgr.getFlattenableToolDefs({ eagerStdio: false });
    expect(listSpy).not.toHaveBeenCalled();
    expect(defs).toEqual([]);
    expect(deferredOAuthServers).toEqual([]);
  });

  it('applies a per-server disabledTools denylist before flattening', async () => {
    writeSnapshot('exa__abc.json', 'exa', [{ name: 'web_search_exa' }, { name: 'crawling_exa' }]);
    const mgr = new ExternalMcpManager(
      { exa: { command: 'node', args: [], disabledTools: ['crawling_exa'] } },
      { log: vi.fn() },
    );
    const { defs } = await mgr.getFlattenableToolDefs({ eagerStdio: false });
    expect(defs).toHaveLength(1);
    expect(defs[0].tools.map((t: { name: string }) => t.name)).toEqual(['web_search_exa']);
  });
});

describe('filterServerToolDefs (WS-A1.6, pure)', () => {
  const tools = [{ name: 'a' }, { name: 'b' }, { name: 'c' }];

  it('allowlist (enabledTools) keeps only listed tools', () => {
    expect(filterServerToolDefs({ enabledTools: ['a', 'c'] }, tools)).toEqual([
      { name: 'a' },
      { name: 'c' },
    ]);
  });

  it('denylist (disabledTools) drops listed tools', () => {
    expect(filterServerToolDefs({ disabledTools: ['b'] }, tools)).toEqual([
      { name: 'a' },
      { name: 'c' },
    ]);
  });

  it('allowlist wins when both are present', () => {
    expect(filterServerToolDefs({ enabledTools: ['a'], disabledTools: ['a'] }, tools)).toEqual([
      { name: 'a' },
    ]);
  });

  it('no config returns the input unchanged (pure, non-mutating)', () => {
    const out = filterServerToolDefs({}, tools);
    expect(out).toEqual(tools);
    expect(out[0]).toBe(tools[0]); // same element refs — never mutates/clones contents
  });

  it('tolerates undefined def / non-array tools', () => {
    expect(filterServerToolDefs(undefined, tools)).toEqual(tools);
    expect(filterServerToolDefs({ enabledTools: ['a'] }, undefined as unknown as [])).toEqual([]);
  });
});
