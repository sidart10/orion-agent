/**
 * Tests for mcp-audit (Wave 1, WFS-mcp-server-catalog-google-expansion).
 *
 * Coverage targets:
 *   - Redaction: literal header/env values NEVER appear in the report;
 *     $VAR / ${VAR} references survive as references
 *   - Flags: plaintext-secret, legacy-unsafe (alwaysAllow), implicit-transport
 *   - Vault-last precedence; dev source (.claude/mcp_config.json) reported
 *     but only loaded with devMode (Decision 2)
 *   - Auth state from token-file existence / env-ref presence (no live creds)
 *   - Exposure prediction: disabled + chatEnabled:false excluded; Pi
 *     flatten-vs-proxy threshold
 *   - Catalog port drift guard: classifyCatalogEntry() must match the
 *     canonical connectorCatalog.ts split on the real vendored catalog
 */
import { describe, it, expect, afterEach } from 'vitest';
import { createRequire } from 'module';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import {
  auditMcp,
  redactServerEntry,
  classifyCatalogEntry,
} from '../../../../src-tauri/sidecar/config/mcp-audit.mjs';
import { addableConnectors, comingSoonConnectors } from '@/lib/studio/connectorCatalog';
import realCatalog from '@/lib/generated/mcp-connectors-catalog.json';

const FAKE_SECRET = 'sk-FAKE-fixture-value-1234';
const require_ = createRequire(import.meta.url);

let dirs: string[] = [];
function fixtureDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'orion-test-mcp-audit-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

function writeConfig(dir: string, rel: string, servers: Record<string, unknown>) {
  const path = join(dir, rel);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, JSON.stringify({ mcpServers: servers }, null, 2));
}

function setupProbeDb(): string {
  const { DatabaseSync } = require_('node:sqlite');
  const dir = fixtureDir();
  const dbPath = join(dir, 'probe.db');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE mcp_servers_index (
      slug TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      transport TEXT NOT NULL,
      auth_class TEXT NOT NULL,
      added_via TEXT NOT NULL DEFAULT 'config',
      added_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_probe_at TEXT,
      health_status TEXT,
      health_reason TEXT,
      auth_state TEXT,
      last_successful_tools_at TEXT,
      tool_count INTEGER NOT NULL DEFAULT 0,
      tools_json TEXT,
      probe_error_code TEXT
    );
    INSERT INTO mcp_servers_index (
      slug, source, transport, auth_class, added_via, added_at,
      last_probe_at, health_status, health_reason, auth_state, probe_error_code
    ) VALUES (
      'env-ref', 'app-root', 'sse', 'apikey-header', 'test', '2026-07-04T00:00:00.000Z',
      '2026-07-04T00:01:00.000Z', 'missing_secret', 'Missing required env var reference(s).',
      'env-refs-missing', 'missing-env'
    );
  `);
  db.close();
  return dbPath;
}

function baseFixture() {
  const appRoot = fixtureDir();
  const vaultRoot = fixtureDir();
  writeConfig(appRoot, '.mcp.json', {
    'plain-secret': {
      url: 'https://a.example/mcp',
      type: 'http',
      headers: { Authorization: `Bearer ${FAKE_SECRET}` },
    },
    'env-ref': {
      url: 'https://b.example/mcp',
      type: 'sse',
      headers: { 'x-api-key': '$MY_KEY' },
    },
    'bare-url': { url: 'https://c.example/mcp' },
    legacy: {
      command: 'npx',
      args: ['-y', 'pkg'],
      env: { TOKEN: FAKE_SECRET },
      alwaysAllow: ['tool_a'],
    },
    'oauth-srv': { url: 'https://d.example/mcp', type: 'http', auth: 'oauth' },
    'chat-off': { url: 'https://e.example/mcp', type: 'http', chatEnabled: false },
    'disabled-srv': { url: 'https://f.example/mcp', type: 'http', disabled: true },
  });
  writeConfig(appRoot, '.claude/mcp_config.json', {
    'dev-only-srv': { url: 'https://dev.example/mcp', type: 'http' },
  });
  writeConfig(vaultRoot, '.mcp.json', {
    'bare-url': { url: 'https://c-override.example/mcp', type: 'sse' },
  });
  // oauth token file for oauth-srv (existence only — contents are dummy)
  mkdirSync(join(vaultRoot, '.orion', 'mcp-oauth', 'oauth-srv'), { recursive: true });
  writeFileSync(
    join(vaultRoot, '.orion', 'mcp-oauth', 'oauth-srv', 'tokens.json'),
    JSON.stringify({ access_token: 'FAKE' }),
  );
  return { appRoot, vaultRoot };
}

describe('mcp-audit (redaction — Amendment 1)', () => {
  it('never leaks literal header/env values anywhere in the report', () => {
    const { appRoot, vaultRoot } = baseFixture();
    const report = auditMcp({ appRoot, vaultRoot, env: {}, devMode: true });
    expect(JSON.stringify(report)).not.toContain(FAKE_SECRET);
  });

  it('replaces literal values with <redacted> and flags plaintext-secret', () => {
    const { entry, flags } = redactServerEntry({
      url: 'https://x',
      headers: { Authorization: `Bearer ${FAKE_SECRET}` },
    });
    expect(entry.headers.Authorization).toBe('<redacted>');
    expect(flags).toContain('plaintext-secret');
  });

  it('keeps $VAR and ${VAR} references visible without flagging', () => {
    const { entry, flags } = redactServerEntry({
      url: 'https://x',
      headers: { a: '$MY_KEY', b: '${OTHER_KEY}' },
    });
    expect(entry.headers).toEqual({ a: '$MY_KEY', b: '${OTHER_KEY}' });
    expect(flags).not.toContain('plaintext-secret');
  });

  it('flags alwaysAllow as legacy-unsafe without rewriting it (Amendment 3)', () => {
    const { entry, flags } = redactServerEntry({ command: 'npx', alwaysAllow: ['t'] });
    expect(flags).toContain('legacy-unsafe');
    expect(entry.alwaysAllow).toEqual(['t']); // preserved, not removed
  });
});

describe('mcp-audit (sources + precedence)', () => {
  it('vault entry overrides app-root entry of the same name (vault-last)', () => {
    const { appRoot, vaultRoot } = baseFixture();
    const report = auditMcp({ appRoot, vaultRoot, env: {} });
    const bare = report.installed.find((s: { name: string }) => s.name === 'bare-url');
    expect(bare.source).toBe('vault');
    expect(bare.transport).toBe('sse'); // vault version declares type
  });

  it('reports the dev source but excludes it from installed unless devMode (Decision 2)', () => {
    const { appRoot, vaultRoot } = baseFixture();
    const prod = auditMcp({ appRoot, vaultRoot, env: {} });
    const devSrc = prod.sources.find((s: { source: string }) => s.source === 'app-root-dev');
    expect(devSrc.servers).toHaveLength(1);
    expect(devSrc.loadedAtRuntime).toBe(false);
    expect(prod.installed.map((s: { name: string }) => s.name)).not.toContain('dev-only-srv');

    const dev = auditMcp({ appRoot, vaultRoot, env: {}, devMode: true });
    expect(dev.installed.map((s: { name: string }) => s.name)).toContain('dev-only-srv');
  });

  it('surfaces parse errors instead of throwing', () => {
    const appRoot = fixtureDir();
    mkdirSync(join(appRoot, '.claude'), { recursive: true });
    writeFileSync(join(appRoot, '.mcp.json'), '{not json');
    const report = auditMcp({ appRoot, vaultRoot: null, env: {} });
    expect(report.sources[0].parseError).toBeTruthy();
    expect(report.installed).toHaveLength(0);
  });
});

describe('mcp-audit (classification + auth state)', () => {
  it('flags bare URLs as implicit-transport with transport unprobed (Decision 10)', () => {
    const appRoot = fixtureDir();
    writeConfig(appRoot, '.mcp.json', { bare: { url: 'https://x.example/mcp' } });
    const report = auditMcp({ appRoot, vaultRoot: null, env: {} });
    expect(report.installed[0].transport).toBe('unprobed');
    expect(report.installed[0].flags).toContain('implicit-transport');
  });

  it('derives auth state from token-file existence and env-ref presence only', () => {
    const { appRoot, vaultRoot } = baseFixture();
    const report = auditMcp({ appRoot, vaultRoot, env: { MY_KEY: 'present' } });
    const byName = Object.fromEntries(report.installed.map((s: { name: string }) => [s.name, s]));
    expect(byName['oauth-srv'].authState).toBe('token-file-present');
    expect(byName['env-ref'].authState).toBe('env-refs-resolved');
    const missing = auditMcp({ appRoot, vaultRoot, env: {} });
    const envRef = missing.installed.find((s: { name: string }) => s.name === 'env-ref');
    expect(envRef.authState).toContain('env-refs-missing');
  });

  it('overlays persisted probe health without connecting to servers', () => {
    const { appRoot, vaultRoot } = baseFixture();
    const dbPath = setupProbeDb();
    const report = auditMcp({ appRoot, vaultRoot, env: {}, dbPath });
    const envRef = report.installed.find((s: { name: string }) => s.name === 'env-ref');
    expect(envRef.probeHealth).toMatchObject({
      status: 'missing_secret',
      authState: 'env-refs-missing',
      errorCode: 'missing-env',
    });
    expect(report.counts.byProbeHealth).toEqual({ missing_secret: 1 });
  });
});

describe('mcp-audit (exposure prediction)', () => {
  it('excludes disabled and chatEnabled:false servers with reasons', () => {
    const { appRoot, vaultRoot } = baseFixture();
    const report = auditMcp({ appRoot, vaultRoot, env: {} });
    const excluded = report.exposure.external.excluded;
    expect(excluded).toContainEqual({ name: 'disabled-srv', reason: 'disabled' });
    expect(excluded).toContainEqual({ name: 'chat-off', reason: 'chatEnabled:false' });
    expect(report.exposure.external.chatExposed).toBe(report.exposure.external.installed - 2);
  });

  it('predicts Pi proxy mode when chat-exposed count exceeds the flatten max', () => {
    const { appRoot, vaultRoot } = baseFixture();
    const flat = auditMcp({ appRoot, vaultRoot, env: {} });
    expect(flat.exposure.external.piMode).toBe('flattened');
    const proxy = auditMcp({ appRoot, vaultRoot, env: { ORION_MCP_FLATTEN_MAX: '2' } });
    expect(proxy.exposure.external.piMode).toContain('proxy');
  });
});

describe('mcp-audit (plugin MCP inventory)', () => {
  it('reports plugin MCP servers, skip reasons, and redacts plugin secrets', () => {
    const appRoot = fixtureDir();
    writeConfig(appRoot, '.mcp.json', {});
    const alpha = fixtureDir();
    const beta = fixtureDir();
    writeConfig(alpha, '.mcp.json', {
      good: { url: 'https://plugin.example/mcp', type: 'http' },
      missing: {
        command: 'node',
        args: ['${CLAUDE_PLUGIN_ROOT}/server.js'],
        env: { TOKEN: '${PLUGIN_TOKEN}' },
      },
      orion: { url: 'https://reserved.example/mcp', type: 'http' },
      literal: { command: 'node', env: { TOKEN: FAKE_SECRET } },
      disabled: { url: 'https://disabled.example/mcp', type: 'http', disabled: true },
    });
    writeConfig(beta, '.mcp.json', {
      good: { url: 'https://duplicate.example/mcp', type: 'http' },
      betaOnly: { url: 'https://beta.example/mcp', type: 'http' },
    });

    const report = auditMcp({
      appRoot,
      vaultRoot: null,
      env: {},
      installedPlugins: [
        { name: 'alpha', path: alpha },
        { name: 'beta', path: beta },
      ],
    });

    expect(JSON.stringify(report)).not.toContain(FAKE_SECRET);
    expect(report.plugins.counts.plugins).toBe(2);
    expect(report.plugins.counts.servers).toBe(7);
    expect(report.plugins.counts.exposed).toBe(3);
    expect(report.plugins.counts.bySkipReason).toMatchObject({
      disabled: 1,
      'env-refs-missing': 1,
      'reserved-collision': 1,
      'duplicate-plugin-server': 1,
    });

    const byKey = Object.fromEntries(
      report.plugins.servers.map((s: { plugin: string; name: string }) => [`${s.plugin}/${s.name}`, s]),
    );
    expect(byKey['alpha/good'].runtimeState).toBe('exposed');
    expect(byKey['alpha/missing'].skipReasons).toEqual(['env-refs-missing:${PLUGIN_TOKEN}']);
    expect(byKey['alpha/orion'].skipReasons).toContain('reserved-collision');
    expect(byKey['alpha/literal'].flags).toContain('plaintext-secret');
    expect(byKey['beta/good'].skipReasons[0]).toContain('duplicate-plugin-server:first-owner:alpha');
    expect(byKey['beta/betaOnly'].runtimeState).toBe('exposed');
  });

  it('can read installed plugin registry entries without loading disabled plugins', () => {
    const appRoot = fixtureDir();
    writeConfig(appRoot, '.mcp.json', {});
    const enabled = fixtureDir();
    const disabled = fixtureDir();
    writeConfig(enabled, '.mcp.json', {
      fromRegistry: { url: 'https://enabled.example/mcp', type: 'http' },
    });
    writeConfig(disabled, '.mcp.json', {
      hidden: { url: 'https://disabled.example/mcp', type: 'http' },
    });
    const registryPath = join(fixtureDir(), 'installed_plugins.json');
    writeFileSync(
      registryPath,
      JSON.stringify({
        version: 1,
        plugins: [
          { name: 'enabled-plugin', installPath: enabled, enabled: true },
          { name: 'disabled-plugin', installPath: disabled, enabled: false },
        ],
      }),
    );

    const report = auditMcp({
      appRoot,
      vaultRoot: null,
      env: {},
      pluginRegistryPath: registryPath,
    });

    expect(report.plugins.sources.map((s: { plugin: string }) => s.plugin)).toEqual(['enabled-plugin']);
    expect(report.plugins.servers.map((s: { name: string }) => s.name)).toEqual(['fromRegistry']);
  });
});

describe('mcp-audit (catalog port drift guard)', () => {
  it('matches connectorCatalog.ts addable/coming-soon split on the real catalog', () => {
    // classifyCatalogEntry is a PORT; connectorCatalog.ts is canonical.
    // If this fails, update the port in mcp-audit.mjs — not this test.
    const classified = (realCatalog as { connectors: Record<string, unknown>[] }).connectors.map(
      (c) => classifyCatalogEntry(c),
    );
    expect(classified.filter((c) => c.addable).length).toBe(addableConnectors().length);
    expect(classified.filter((c) => !c.addable).length).toBe(comingSoonConnectors().length);
  });

  it('classifies the Google oauth-no-DCR rows as requires_registered_client', () => {
    const appRoot = fixtureDir();
    writeConfig(appRoot, '.mcp.json', {});
    const catalogPath = join(appRoot, 'catalog.json');
    writeFileSync(
      catalogPath,
      JSON.stringify({
        connectors: [
          {
            slug: 'gmail',
            transport: 'http',
            endpoint: 'https://g/mcp',
            auth: 'oauth',
            dcr: false,
          },
          { slug: 'open', transport: 'http', endpoint: 'https://o/mcp', auth: 'none' },
        ],
      }),
    );
    const report = auditMcp({ appRoot, vaultRoot: null, env: {}, catalogPath });
    expect(report.catalog.requiresRegisteredClient).toEqual(['gmail']);
    expect(report.catalog.addable).toBe(1);
  });

  it('reports zero registry candidates for a curated-only catalog and counts any that reappear', () => {
    const appRoot = fixtureDir();
    writeConfig(appRoot, '.mcp.json', {});
    const catalogPath = join(appRoot, 'catalog.json');
    writeFileSync(catalogPath, JSON.stringify({ connectors: [] }));

    const report = auditMcp({ appRoot, vaultRoot: null, env: {}, catalogPath });
    expect(report.catalog.registryCandidates).toEqual({ total: 0 });

    // The lane was removed 2026-07-12 — if rows reappear, the audit surfaces
    // the count so the release gate can fail loud.
    writeFileSync(
      catalogPath,
      JSON.stringify({
        connectors: [],
        registryCandidates: [{ slug: 'ac-inference-sh-mcp' }, { slug: 'local-package' }],
      }),
    );
    const stale = auditMcp({ appRoot, vaultRoot: null, env: {}, catalogPath });
    expect(stale.catalog.registryCandidates).toEqual({ total: 2 });
  });
});
