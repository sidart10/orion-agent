import { mkdtempSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { describe, expect, it } from 'vitest';
import {
  checkAuditReleaseGates,
  checkCatalogReleaseGates,
  runMcpReleaseGates,
} from '../../../scripts/check-mcp-release-gates.mjs';

function fixtureDir(): string {
  return mkdtempSync(join(tmpdir(), 'orion-test-mcp-release-gates-'));
}

function catalog(overrides: Record<string, unknown> = {}) {
  return {
    connectors: [
      {
        slug: 'notion',
        endpoint: 'https://mcp.notion.com/mcp',
        transport: 'http',
        auth: 'oauth',
        dcr: true,
      },
    ],
    ...overrides,
  };
}

describe('check-mcp-release-gates', () => {
  it('passes a curated-only catalog with no registryCandidates lane', () => {
    const result = checkCatalogReleaseGates(catalog());

    expect(result.ok).toBe(true);
    expect(result.summary.connectors).toBe(1);
    expect(result.summary.registryCandidates).toBe(0);
  });

  it('fails if the removed registryCandidates lane reappears', () => {
    const result = checkCatalogReleaseGates(
      catalog({
        registryCandidates: [
          {
            slug: 'ac-inference-sh-mcp',
            source: 'official-registry',
            registryState: 'candidate',
            addability: 'candidate_unprobed',
          },
        ],
      }),
    );

    expect(result.ok).toBe(false);
    expect(result.errors.join('\n')).toMatch(/registryCandidates must be absent or empty/);
    expect(result.summary.registryCandidates).toBe(1);
  });

  it('fails if a connector carries a key-shaped plaintext secret', () => {
    const result = checkCatalogReleaseGates(
      catalog({
        connectors: [
          {
            slug: 'leaky',
            endpoint: 'https://example.com/mcp?key=sk-abcdefgh1234',
            transport: 'http',
            auth: 'apikey',
            dcr: false,
          },
        ],
      }),
    );

    expect(result.ok).toBe(false);
    expect(result.errors.join('\n')).toMatch(/key-shaped plaintext secret/);
  });

  it('fails audit gates if dev-only MCP config loads at runtime', () => {
    const result = checkAuditReleaseGates({
      sources: [{ source: 'app-root-dev', loadedAtRuntime: true }],
      installed: [{ name: 'git', source: 'app-root-dev' }],
      catalog: { registryCandidates: { total: 0 } },
    });

    expect(result.ok).toBe(false);
    expect(result.errors.join('\n')).toMatch(/dev-only/);
  });

  it('fails audit gates if the audited catalog still carries registry candidates', () => {
    const result = checkAuditReleaseGates({
      sources: [],
      installed: [],
      catalog: { registryCandidates: { total: 3 } },
    });

    expect(result.ok).toBe(false);
    expect(result.errors.join('\n')).toMatch(/removed 2026-07-12/);
    expect(result.summary.registryCandidates).toBe(3);
  });

  it('runs deterministic gates against a fixture app root without loading .claude runtime config', () => {
    const appRoot = fixtureDir();
    mkdirSync(join(appRoot, '.claude'), { recursive: true });
    writeFileSync(
      join(appRoot, '.claude', 'mcp_config.json'),
      JSON.stringify({
        mcpServers: {
          git: { type: 'stdio', command: 'uvx', args: ['mcp-server-git'] },
        },
      }),
    );
    const catalogPath = join(appRoot, 'catalog.json');
    writeFileSync(catalogPath, JSON.stringify(catalog()));

    const result = runMcpReleaseGates({
      appRoot,
      vaultRoot: null,
      catalogPath,
      env: {} as NodeJS.ProcessEnv,
    });

    expect(result.ok).toBe(true);
    expect(result.audit?.devConfigLoadedAtRuntime).toBe(false);
    expect(result.audit?.installedRuntimeServers).toBe(0);
    expect(result.audit?.registryCandidates).toBe(0);
    expect(result.liveCanaries.status).toBe('skipped');
  });
});
