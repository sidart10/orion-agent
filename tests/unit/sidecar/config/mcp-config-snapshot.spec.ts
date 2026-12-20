// @vitest-environment node
/**
 * MCP Config Snapshot — refresh coverage (P4.2, G16)
 *
 * The startup MCP config snapshot goes stale the moment the user adds/edits a
 * server in Studio/Settings (the UI writes the vault `.mcp.json` via Rust).
 * The `mcp_oauth_*` command handlers in sdk-runner.mjs therefore call
 * `refreshMcpConfigSnapshot()` on every invocation so a freshly added server
 * is resolvable WITHOUT a sidecar restart ("Unknown MCP server").
 *
 * Two layers are locked here:
 *   1. BEHAVIOR — against the real extracted module
 *      (`config/mcp-config-snapshot.mjs`, re-exported by sdk-runner.mjs):
 *      a server added to disk AFTER boot is resolvable after refresh, for
 *      both the app-root `.mcp.json` and the vault `.mcp.json` (merge-last).
 *   2. WIRING — source-level locks on sdk-runner.mjs: the re-export exists
 *      and ALL FOUR mcp_oauth_* handlers (start_flow / disconnect /
 *      list_status / get_status) trigger the refresh.
 *      (sdk-runner.mjs cannot be imported in tests — its module body calls
 *      main() and its transitive chain pulls in node:sqlite consumers — so
 *      the call-site lock is a source assertion, same precedent as the
 *      cleanup-conversation extraction.)
 *
 * Real fs (Tier 4 temp dirs) — no fs mock — so the disk-write → refresh →
 * resolvable loop is exercised for real.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Silence the sidecar's stderr log lines (loader logs every config load).
const logMock = vi.hoisted(() => vi.fn());
vi.mock('../../../../src-tauri/sidecar/protocol/emit.mjs', () => ({
  log: logMock,
}));

const SNAPSHOT_MODULE =
  '../../../../src-tauri/sidecar/config/mcp-config-snapshot.mjs';
const SDK_RUNNER_PATH = fileURLToPath(
  new URL('../../../../src-tauri/sidecar/sdk-runner.mjs', import.meta.url),
);

interface McpConfigSnapshot {
  mcpServers: Record<string, Record<string, unknown>>;
  allowedTools: string[];
}
interface SnapshotModule {
  refreshMcpConfigSnapshot: () => McpConfigSnapshot;
  getMcpConfigSnapshot: () => McpConfigSnapshot;
}

/** Fresh module instance per test so the process-scoped snapshot state resets. */
async function loadFreshModule(): Promise<SnapshotModule> {
  vi.resetModules();
  return (await import(SNAPSHOT_MODULE)) as SnapshotModule;
}

const ORIGINAL_PROJECT_DIR = process.env.CLAUDE_PROJECT_DIR;
const ORIGINAL_VAULT_ROOT = process.env.ORION_VAULT_ROOT;

let projectDir: string;
let vaultRoot: string;

beforeEach(() => {
  projectDir = mkdtempSync(join(tmpdir(), 'orion-test-mcp-snapshot-proj-'));
  vaultRoot = mkdtempSync(join(tmpdir(), 'orion-test-mcp-snapshot-vault-'));
  mkdirSync(projectDir, { recursive: true });
  // Point the loader at OUR temp dirs — never the repo's real .mcp.json or a
  // signed-in dev vault.
  process.env.CLAUDE_PROJECT_DIR = projectDir;
  process.env.ORION_VAULT_ROOT = vaultRoot;
  logMock.mockClear();
});

afterEach(() => {
  rmSync(projectDir, { recursive: true, force: true });
  rmSync(vaultRoot, { recursive: true, force: true });
  if (ORIGINAL_PROJECT_DIR === undefined) delete process.env.CLAUDE_PROJECT_DIR;
  else process.env.CLAUDE_PROJECT_DIR = ORIGINAL_PROJECT_DIR;
  if (ORIGINAL_VAULT_ROOT === undefined) delete process.env.ORION_VAULT_ROOT;
  else process.env.ORION_VAULT_ROOT = ORIGINAL_VAULT_ROOT;
});

function writeMcpJson(
  dir: string,
  mcpServers: Record<string, Record<string, unknown>>,
) {
  writeFileSync(join(dir, '.mcp.json'), JSON.stringify({ mcpServers }));
}

// ---------------------------------------------------------------------------
// Behavior — refresh resolves servers added to disk AFTER boot
// ---------------------------------------------------------------------------

describe('refreshMcpConfigSnapshot (P4.2)', () => {
  it('boot with no config on disk → empty snapshot', async () => {
    const mod = await loadFreshModule();
    const boot = mod.refreshMcpConfigSnapshot();
    expect(boot.mcpServers).toEqual({});
    expect(boot.allowedTools).toEqual([]);
  });

  it('a server added to the app-root .mcp.json AFTER boot is resolvable after refresh', async () => {
    const mod = await loadFreshModule();

    // Boot: no servers on disk.
    const boot = mod.refreshMcpConfigSnapshot();
    expect(boot.mcpServers['fresh-server']).toBeUndefined();

    // User adds a server mid-process (post-boot disk write).
    const def = { command: 'npx', args: ['fresh-mcp'] };
    writeMcpJson(projectDir, { 'fresh-server': def });

    // WITHOUT a refresh the snapshot is still the stale boot value…
    expect(mod.getMcpConfigSnapshot().mcpServers['fresh-server']).toBeUndefined();

    // …and AFTER refresh it resolves — the exact expression the
    // mcp_oauth_start_flow handler evaluates is now truthy.
    const refreshed = mod.refreshMcpConfigSnapshot();
    expect(refreshed.mcpServers['fresh-server']).toEqual(def);
    expect(
      mod.refreshMcpConfigSnapshot()?.mcpServers?.['fresh-server'],
    ).toBeTruthy();
  });

  it('a server added to the VAULT .mcp.json AFTER boot is resolvable after refresh (merge-last)', async () => {
    const mod = await loadFreshModule();

    const boot = mod.refreshMcpConfigSnapshot();
    expect(boot.mcpServers['vault-added']).toBeUndefined();

    // The Settings/Studio UI writes the vault .mcp.json via Rust — canonical
    // remote OAuth entry shape.
    const def = {
      type: 'http',
      url: 'https://mcp.example.test/mcp',
      auth: 'oauth',
    };
    writeMcpJson(vaultRoot, { 'vault-added': def });

    const refreshed = mod.refreshMcpConfigSnapshot();
    expect(refreshed.mcpServers['vault-added']).toEqual(def);
    expect(refreshed.allowedTools).toContain('mcp__vault-added__*');
  });

  it('refresh updates the shared snapshot (getMcpConfigSnapshot returns the refreshed value)', async () => {
    const mod = await loadFreshModule();
    mod.refreshMcpConfigSnapshot();

    writeMcpJson(projectDir, { later: { command: 'npx', args: ['x'] } });
    const refreshed = mod.refreshMcpConfigSnapshot();

    expect(mod.getMcpConfigSnapshot()).toBe(refreshed);
    expect(mod.getMcpConfigSnapshot().mcpServers).toHaveProperty('later');
  });

  it('a server REMOVED from disk after boot disappears after refresh (no stale residue)', async () => {
    writeMcpJson(projectDir, { temp: { command: 'npx', args: ['x'] } });
    const mod = await loadFreshModule();
    expect(mod.refreshMcpConfigSnapshot().mcpServers).toHaveProperty('temp');

    writeMcpJson(projectDir, {});
    expect(mod.refreshMcpConfigSnapshot().mcpServers).not.toHaveProperty(
      'temp',
    );
  });
});

// ---------------------------------------------------------------------------
// Wiring — sdk-runner.mjs re-export + ALL FOUR refresh call sites
// ---------------------------------------------------------------------------

describe('sdk-runner.mjs wiring (source-level locks)', () => {
  const source = readFileSync(SDK_RUNNER_PATH, 'utf8');

  /** Extract the body of one `case "<name>":` block (up to the next case). */
  function caseBody(name: string): string {
    const marker = `case "${name}"`;
    const start = source.indexOf(marker);
    expect(start, `handler case "${name}" must exist in sdk-runner.mjs`).toBeGreaterThan(-1);
    const rest = source.slice(start + marker.length);
    const next = rest.search(/\n\s*case "/);
    return next === -1 ? rest : rest.slice(0, next);
  }

  it('re-exports refreshMcpConfigSnapshot from config/mcp-config-snapshot.mjs', () => {
    expect(source).toMatch(
      /export\s*\{\s*refreshMcpConfigSnapshot\s*\}\s*from\s*["']\.\/config\/mcp-config-snapshot\.mjs["']/,
    );
  });

  it.each([
    'mcp_oauth_start_flow',
    'mcp_oauth_disconnect',
    'mcp_oauth_list_status',
    'mcp_oauth_get_status',
  ])('handler %s triggers refreshMcpConfigSnapshot()', (handler) => {
    expect(caseBody(handler)).toContain('refreshMcpConfigSnapshot()');
  });

  it('start_flow resolves the server def from the REFRESHED snapshot (not a boot-time cache)', () => {
    expect(caseBody('mcp_oauth_start_flow')).toContain(
      'refreshMcpConfigSnapshot()?.mcpServers?.[serverName]',
    );
  });

  it('list_status and get_status feed collectOAuthStatuses from the REFRESHED snapshot', () => {
    for (const handler of ['mcp_oauth_list_status', 'mcp_oauth_get_status']) {
      const body = caseBody(handler);
      expect(body).toContain('collectOAuthStatuses(');
      expect(body).toContain('refreshMcpConfigSnapshot()?.mcpServers || {}');
    }
  });

  it('boots the snapshot in main() via the same refresh path (no divergent loadMcpConfig call)', () => {
    // The boot site uses refreshMcpConfigSnapshot(); sdk-runner.mjs no longer
    // calls loadMcpConfig directly anywhere.
    expect(source).not.toMatch(/loadMcpConfig\s*\(/);
    expect(source).toContain('refreshMcpConfigSnapshot();');
  });
});
