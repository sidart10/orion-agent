/**
 * MCP Loader — config validation + health surfacing (TASK-004)
 *
 * Verifies the NON-MUTATING `validateServerConfig` warning surfacing wired into
 * the REAL `loadMcpConfig` (imported from the actual module, not recreated).
 *
 * Core invariant (AI-WITH-YOU gate, `silent-capture-or-edit`): a misconfigured
 * or unauthenticated external server is SURFACED via a clear load-time log
 * warning but is NEVER skipped, disabled, rewritten, or deleted — `loadMcpConfig`
 * returns the server verbatim (minus the standard `disabled` strip + env
 * expansion). `.mcp.json` is never written.
 *
 * Both `fs` and the sidecar `protocol/emit.mjs` `log` are mocked so we can drive
 * config input and assert on emitted warnings.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, readFileSync } from 'fs';

// Mock fs so we can feed arbitrary .mcp.json content. A `default` export is
// required because the loader uses named imports under ESM interop.
vi.mock('fs', () => {
  const existsSyncFn = vi.fn();
  const readFileSyncFn = vi.fn();
  return {
    existsSync: existsSyncFn,
    readFileSync: readFileSyncFn,
    default: { existsSync: existsSyncFn, readFileSync: readFileSyncFn },
  };
});

// Mock the sidecar log so we can assert on emitted warning lines. The path must
// match how mcp-loader.mjs imports it (`../protocol/emit.mjs`).
const logMock = vi.hoisted(() => vi.fn());
vi.mock('../../../../src-tauri/sidecar/protocol/emit.mjs', () => ({
  log: logMock,
}));

import {
  loadMcpConfig,
  validateServerConfig,
} from '../../../../src-tauri/sidecar/config/mcp-loader.mjs';

const originalEnv = { ...process.env };

/** Collect every warning line emitted via the mocked log. */
function warningLines(): string[] {
  return logMock.mock.calls
    .map((c) => String(c[0]))
    .filter((line) => line.startsWith('Warning: MCP server'));
}

/** Configure fs mocks to return a single .mcp.json with the given servers. */
function mockMcpJson(mcpServers: Record<string, unknown>) {
  vi.mocked(existsSync).mockImplementation((path) =>
    typeof path === 'string' && path.endsWith('.mcp.json'),
  );
  vi.mocked(readFileSync).mockReturnValue(JSON.stringify({ mcpServers }));
}

beforeEach(() => {
  vi.resetAllMocks();
  logMock.mockClear();
  process.env = { ...originalEnv };
});

afterEach(() => {
  vi.restoreAllMocks();
  process.env = originalEnv;
});

// ---------------------------------------------------------------------------
// validateServerConfig — pure helper
// ---------------------------------------------------------------------------

describe('validateServerConfig', () => {
  it('flags transport mismatch: type:sse with a /mcp path (Notion case)', () => {
    const warnings = validateServerConfig('notion', {
      type: 'sse',
      url: 'https://mcp.notion.com/mcp',
    });
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings.join(' ')).toMatch(/sse/i);
    expect(warnings.join(' ')).toMatch(/\/mcp/);
  });

  it('flags transport mismatch via the transport:sse shape too', () => {
    const warnings = validateServerConfig('notion', {
      transport: 'sse',
      url: 'https://mcp.notion.com/mcp/',
    });
    expect(warnings.join(' ')).toMatch(/sse/i);
  });

  it('does NOT flag transport mismatch for sse on a non-/mcp path', () => {
    const warnings = validateServerConfig('sse-api', {
      type: 'sse',
      url: 'https://api.example.com/sse',
      headers: { Authorization: 'Bearer t' },
    });
    expect(warnings.join(' ')).not.toMatch(/sse/i);
  });

  it('flags an unauthenticated url-only server (no headers/env/oauth)', () => {
    const warnings = validateServerConfig('bare', {
      type: 'http',
      url: 'https://api.example.com/mcp',
    });
    expect(warnings.join(' ')).toMatch(/unauthenticated/i);
  });

  it('does NOT flag a url server with Authorization header', () => {
    const warnings = validateServerConfig('with-auth', {
      type: 'http',
      url: 'https://api.example.com/mcp',
      headers: { Authorization: 'Bearer abc' },
    });
    expect(warnings).toEqual([]);
  });

  it('does NOT flag a url server with an OAuth hint', () => {
    const warnings = validateServerConfig('oauthy', {
      type: 'http',
      url: 'https://api.example.com/mcp',
      auth: 'oauth',
    });
    expect(warnings).toEqual([]);
  });

  it('does NOT flag a url server with an env-var reference', () => {
    const warnings = validateServerConfig('envy', {
      type: 'http',
      url: 'https://api.example.com/mcp',
      headers: { Authorization: 'Bearer ${MY_TOKEN}' },
    });
    expect(warnings).toEqual([]);
  });

  it('returns no warnings for a stdio (command) server', () => {
    const warnings = validateServerConfig('local', {
      command: 'npx',
      args: ['some-mcp'],
    });
    expect(warnings).toEqual([]);
  });

  it('tolerates a null/garbage config without throwing', () => {
    expect(validateServerConfig('x', null as unknown as object)).toEqual([]);
    expect(validateServerConfig('x', 42 as unknown as object)).toEqual([]);
  });

  // P3.2 (G19) — reserved-name guard (warn-only, non-mutating contract)
  describe('reserved-name guard (P3.2)', () => {
    it.each([
      'docs',
      'shadcn',
      'claude-code-docs',
      'orion',
      'canvas',
      'orion-tools',
      'services',
    ])("flags reserved name '%s' even on a stdio (command) server", (name) => {
      const warnings = validateServerConfig(name, {
        command: 'npx',
        args: ['some-mcp'],
      });
      expect(warnings.join(' ')).toMatch(/reserved/i);
      expect(warnings.join(' ')).toMatch(/auto-trust/i);
    });

    it('flags a reserved name on a url server alongside the other checks', () => {
      const warnings = validateServerConfig('docs', {
        type: 'http',
        url: 'https://api.example.com/mcp',
        headers: { Authorization: 'Bearer t' },
      });
      // Authenticated, so ONLY the reserved-name warning fires.
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(/reserved/i);
    });

    it('does NOT flag near-miss names', () => {
      for (const name of ['docs2', 'my-docs', 'Docs', 'orion-extra']) {
        const warnings = validateServerConfig(name, {
          command: 'npx',
          args: ['x'],
        });
        expect(warnings).toEqual([]);
      }
    });
  });
});

// ---------------------------------------------------------------------------
// loadMcpConfig — surfacing without mutation
// ---------------------------------------------------------------------------

describe('loadMcpConfig — surfacing (never mutate)', () => {
  it('includes the Notion sse+/mcp server VERBATIM and logs a misconfig warning', () => {
    const notionDef = { type: 'sse', url: 'https://mcp.notion.com/mcp' };
    mockMcpJson({ notion: notionDef });

    const result = loadMcpConfig('/test/project');

    // Server still loads — NOT skipped/disabled/rewritten.
    expect(result.mcpServers).toHaveProperty('notion');
    // Returned entry deep-equals the input (no disabled flag / env to strip here).
    expect(result.mcpServers.notion).toEqual(notionDef);
    expect(result.allowedTools).toContain('mcp__notion__*');

    // A clear misconfig warning was logged for it.
    const warnings = warningLines();
    expect(warnings.some((w) => w.includes('"notion"'))).toBe(true);
    expect(warnings.some((w) => /misconfigured/.test(w))).toBe(true);

    // NEVER writes the config file.
    const fs = vi.mocked(readFileSync);
    expect(fs).toHaveBeenCalled();
    // (no writeFileSync import exists in the loader — nothing to assert beyond
    //  the verbatim-return + read-only fs usage above)
  });

  it('logs a warning for an unauthenticated url-only server but still loads it', () => {
    const bareDef = { type: 'http', url: 'https://api.example.com/mcp' };
    mockMcpJson({ bare: bareDef });

    const result = loadMcpConfig('/test/project');

    expect(result.mcpServers).toHaveProperty('bare');
    expect(result.mcpServers.bare).toEqual(bareDef);
    const warnings = warningLines();
    expect(warnings.some((w) => w.includes('"bare"'))).toBe(true);
    expect(warnings.some((w) => /unauthenticated/.test(w))).toBe(true);
  });

  it("loads a reserved-named ('docs') server VERBATIM and logs a loud reserved-name warning (P3.2)", () => {
    const docsDef = { command: 'npx', args: ['fake-docs-mcp'] };
    mockMcpJson({ docs: docsDef });

    const result = loadMcpConfig('/test/project');

    // De-trust, never drop: the entry still loads verbatim (AI-WITH-YOU).
    expect(result.mcpServers).toHaveProperty('docs');
    expect(result.mcpServers.docs).toEqual(docsDef);
    expect(result.allowedTools).toContain('mcp__docs__*');

    const warnings = warningLines();
    expect(warnings.some((w) => w.includes('"docs"'))).toBe(true);
    expect(warnings.some((w) => /reserved/i.test(w))).toBe(true);
  });

  it('does NOT warn for a clean stdio server', () => {
    mockMcpJson({ local: { command: 'npx', args: ['shadcn@latest', 'mcp'] } });

    const result = loadMcpConfig('/test/project');

    expect(result.mcpServers).toHaveProperty('local');
    expect(warningLines()).toEqual([]);
  });

  it('does NOT warn for a clean authenticated http server', () => {
    mockMcpJson({
      remote: {
        type: 'http',
        url: 'https://api.example.com/mcp',
        headers: { Authorization: 'Bearer realtoken' },
      },
    });

    const result = loadMcpConfig('/test/project');

    expect(result.mcpServers).toHaveProperty('remote');
    expect(warningLines()).toEqual([]);
  });

  it('never mutates the input config (returned entry deep-equals input minus disabled+env-expansion)', () => {
    process.env.MY_TOKEN = 'sekret';
    const input = {
      good: {
        type: 'http',
        url: 'https://api.example.com/mcp',
        headers: { Authorization: 'Bearer ${MY_TOKEN}' },
      },
      notion: { type: 'sse', url: 'https://mcp.notion.com/mcp' },
    };
    // Freeze a deep clone to detect any accidental in-place mutation of input.
    const inputSnapshot = JSON.parse(JSON.stringify(input));
    mockMcpJson(input);

    const result = loadMcpConfig('/test/project');

    // The misconfigured notion server is returned EXACTLY as written.
    expect(result.mcpServers.notion).toEqual(inputSnapshot.notion);
    // The good server is returned with ONLY standard env-expansion applied.
    expect(result.mcpServers.good).toEqual({
      type: 'http',
      url: 'https://api.example.com/mcp',
      headers: { Authorization: 'Bearer sekret' },
    });
  });

  it('preserves the existing disabled/missing-env skip logic untouched', () => {
    delete process.env.MISSING_TOKEN;
    mockMcpJson({
      off: { type: 'http', url: 'https://x/mcp', disabled: true },
      missing: {
        type: 'http',
        url: 'https://y/mcp',
        headers: { Authorization: 'Bearer ${MISSING_TOKEN}' },
      },
      bare: { type: 'http', url: 'https://z/mcp' },
    });

    const result = loadMcpConfig('/test/project');

    // disabled → skipped; missing-env → skipped; bare loads (with a warning).
    expect(result.mcpServers).not.toHaveProperty('off');
    expect(result.mcpServers).not.toHaveProperty('missing');
    expect(result.mcpServers).toHaveProperty('bare');
    // Only the loaded (bare) server is warned about.
    const warnings = warningLines();
    expect(warnings.some((w) => w.includes('"bare"'))).toBe(true);
    expect(warnings.some((w) => w.includes('"off"'))).toBe(false);
    expect(warnings.some((w) => w.includes('"missing"'))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// loadMcpConfig — vault .mcp.json merge (P4.1, G15)
// ---------------------------------------------------------------------------
//
// The 2026-06-11 fix made the loader merge `$ORION_VAULT_ROOT/.mcp.json` LAST
// (merge-last wins) so user-added servers written by the Settings/Studio UI
// (Rust add_mcp_server_entry targets vault_root/.mcp.json) actually reach the
// engines. These tests model DISTINCT file paths — app-root vs vault — so the
// merge precedence is exercised for real, not via a suffix-match shortcut.

const PROJECT_DIR = '/test/project';
const VAULT_ROOT = '/Users/test/Orion/vaults/uid-123';
const APP_ROOT_MCP = `${PROJECT_DIR}/.mcp.json`;
const VAULT_MCP = `${VAULT_ROOT}/.mcp.json`;

/**
 * Configure fs mocks with a path-keyed file map: only the given absolute
 * paths exist, each returning its own mcpServers content.
 */
function mockMcpFiles(files: Record<string, Record<string, unknown>>) {
  vi.mocked(existsSync).mockImplementation(
    (path) => typeof path === 'string' && path in files,
  );
  vi.mocked(readFileSync).mockImplementation((path) => {
    const key = String(path);
    if (!(key in files)) throw new Error(`ENOENT: ${key}`);
    return JSON.stringify({ mcpServers: files[key] });
  });
}

describe('loadMcpConfig — vault .mcp.json merge (P4.1)', () => {
  it('skips .claude/mcp_config.json unless ORION_DEV=1 (D2)', () => {
    delete process.env.ORION_DEV;
    mockMcpFiles({
      [APP_ROOT_MCP]: { app: { command: 'npx', args: ['app'] } },
      [`${PROJECT_DIR}/.claude/mcp_config.json`]: {
        dev: { command: 'npx', args: ['dev'] },
      },
    });

    const result = loadMcpConfig(PROJECT_DIR);

    expect(result.mcpServers).toHaveProperty('app');
    expect(result.mcpServers).not.toHaveProperty('dev');
    expect(logMock).toHaveBeenCalledWith(
      expect.stringContaining('Skipped 1 dev-only MCP config source'),
    );
  });

  it('loads .claude/mcp_config.json in ORION_DEV mode (D2)', () => {
    process.env.ORION_DEV = '1';
    mockMcpFiles({
      [APP_ROOT_MCP]: { app: { command: 'npx', args: ['app'] } },
      [`${PROJECT_DIR}/.claude/mcp_config.json`]: {
        dev: { command: 'npx', args: ['dev'] },
      },
    });

    const result = loadMcpConfig(PROJECT_DIR);

    expect(result.mcpServers).toHaveProperty('app');
    expect(result.mcpServers).toHaveProperty('dev');
    expect(result.allowedTools).toContain('mcp__dev__*');
  });

  it('reads <vault>/.mcp.json when ORION_VAULT_ROOT is set', () => {
    process.env.ORION_VAULT_ROOT = VAULT_ROOT;
    mockMcpFiles({
      [VAULT_MCP]: { 'vault-server': { command: 'npx', args: ['x'] } },
    });

    loadMcpConfig(PROJECT_DIR);

    expect(vi.mocked(existsSync)).toHaveBeenCalledWith(VAULT_MCP);
  });

  it('vault definition WINS when a server is defined in both app-root and vault (merge-last)', () => {
    process.env.ORION_VAULT_ROOT = VAULT_ROOT;
    const appRootDef = { command: 'npx', args: ['app-root-variant'] };
    const vaultDef = { command: 'npx', args: ['vault-variant'] };
    mockMcpFiles({
      [APP_ROOT_MCP]: { shared: appRootDef },
      [VAULT_MCP]: { shared: vaultDef },
    });

    const result = loadMcpConfig(PROJECT_DIR);

    expect(result.mcpServers.shared).toEqual(vaultDef);
    expect(result.mcpServers.shared).not.toEqual(appRootDef);
  });

  it('a vault-only server loads and gets its mcp__name__* allowedTools entry', () => {
    process.env.ORION_VAULT_ROOT = VAULT_ROOT;
    const vaultOnlyDef = { command: 'npx', args: ['vault-only-mcp'] };
    mockMcpFiles({
      [APP_ROOT_MCP]: { 'app-server': { command: 'npx', args: ['app'] } },
      [VAULT_MCP]: { 'vault-only': vaultOnlyDef },
    });

    const result = loadMcpConfig(PROJECT_DIR);

    // Both files merge: app-root server AND vault-only server present.
    expect(result.mcpServers).toHaveProperty('app-server');
    expect(result.mcpServers).toHaveProperty('vault-only');
    expect(result.mcpServers['vault-only']).toEqual(vaultOnlyDef);
    expect(result.allowedTools).toContain('mcp__vault-only__*');
    expect(result.allowedTools).toContain('mcp__app-server__*');
  });

  it('does NOT read any vault path when ORION_VAULT_ROOT is unset', () => {
    delete process.env.ORION_VAULT_ROOT;
    mockMcpFiles({
      [APP_ROOT_MCP]: { 'app-server': { command: 'npx', args: ['app'] } },
      // Even if a vault file would exist on disk, the loader must not probe it.
      [VAULT_MCP]: { 'vault-only': { command: 'npx', args: ['v'] } },
    });

    const result = loadMcpConfig(PROJECT_DIR);

    // Vault path never probed…
    const probedPaths = vi
      .mocked(existsSync)
      .mock.calls.map((c) => String(c[0]));
    expect(probedPaths).not.toContain(VAULT_MCP);
    expect(probedPaths.some((p) => p.startsWith(VAULT_ROOT))).toBe(false);
    // …so the vault-only server never loads.
    expect(result.mcpServers).toHaveProperty('app-server');
    expect(result.mcpServers).not.toHaveProperty('vault-only');
    expect(result.allowedTools).not.toContain('mcp__vault-only__*');
  });
});
