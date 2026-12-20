/**
 * Backend fixture matrix for MCP auth and transport classes.
 *
 * This locks the behavior needed before broad marketplace expansion: every
 * class has deterministic install-shape validation, probe health, audit output,
 * and runtime filtering without real network credentials.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createRequire } from "module";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";

import { auditMcp } from "../../../../src-tauri/sidecar/config/mcp-audit.mjs";
import {
  MCP_PROBE_STATUS,
  probeConfiguredMcpServers,
} from "../../../../src-tauri/sidecar/config/mcp-probe.mjs";
import { loadMcpProbeHealthSnapshot } from "../../../../src-tauri/sidecar/config/mcp-probe-store.mjs";
import {
  normalizeServerEntry,
  validateServerEntry,
} from "../../../../src-tauri/sidecar/config/mcp-canonical.mjs";
import { filterProbeUnhealthyServers } from "../../../../src-tauri/sidecar/lib/mcp-chat-filter.mjs";

const require_ = createRequire(import.meta.url);

const FIXTURES = {
  docs_http: { type: "http", url: "https://docs.example/mcp" },
  events_sse: { type: "sse", url: "https://events.example/sse" },
  exa: {
    type: "http",
    url: "https://mcp.exa.ai/mcp",
    headers: { "x-api-key": "${ORION_CONNECTOR_MCP_EXA}" },
  },
  github_pat: {
    type: "http",
    url: "https://api.githubcopilot.com/mcp/",
    headers: { Authorization: "Bearer ${ORION_CONNECTOR_MCP_GITHUB}" },
  },
  posteverywhere: {
    command: "npx",
    args: ["-y", "@posteverywhere/mcp"],
    env: { POSTEVERYWHERE_API_KEY: "${ORION_CONNECTOR_MCP_POSTEVERYWHERE}" },
  },
  local_noauth: { command: "node", args: ["server.mjs"] },
  notion: { type: "http", url: "https://mcp.notion.com/mcp", auth: "oauth" },
  google_drive: {
    type: "http",
    url: "https://drive.mcp.googleapis.com/mcp/v1",
    auth: "oauth",
    oauthClient: {
      clientId: "registered-client-id",
      secretRef: "keychain:mcp-oauth-client:google_drive",
      redirect: "loopback",
    },
  },
  gmail_no_dcr: { type: "http", url: "https://gmail.mcp.googleapis.com/mcp/v1", auth: "oauth" },
  broken_bare_url: { url: "https://broken.example/mcp" },
  broken_plaintext: {
    type: "http",
    url: "https://bad.example/mcp",
    headers: { Authorization: "Bearer plaintext-secret" },
  },
} as const;

function setupTempDb(tmpRoot: string): string {
  const { DatabaseSync } = require_("node:sqlite");
  const dbPath = join(tmpRoot, "test.db");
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
  `);
  db.close();
  return dbPath;
}

function writeJson(path: string, value: unknown) {
  writeFileSync(path, JSON.stringify(value, null, 2), "utf-8");
}

describe("MCP backend auth/transport fixture matrix", () => {
  let tmpRoot: string;
  let appRoot: string;
  let vaultRoot: string;
  let dbPath: string;

  beforeEach(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), "orion-test-mcp-fixtures-"));
    appRoot = join(tmpRoot, "app");
    vaultRoot = join(tmpRoot, "vault");
    mkdirSync(join(appRoot, ".claude"), { recursive: true });
    mkdirSync(vaultRoot, { recursive: true });
    dbPath = setupTempDb(tmpRoot);
    writeJson(join(vaultRoot, ".mcp.json"), { mcpServers: FIXTURES });
  });

  afterEach(() => {
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("normalizes every fixture into the expected auth and transport classes", () => {
    const expected: Record<string, { ok: boolean; transport?: string; authClass?: string; error?: string }> = {
      docs_http: { ok: true, transport: "http", authClass: "none" },
      events_sse: { ok: true, transport: "sse", authClass: "none" },
      exa: { ok: true, transport: "http", authClass: "apikey-header" },
      github_pat: { ok: true, transport: "http", authClass: "apikey-header" },
      posteverywhere: { ok: true, transport: "stdio", authClass: "apikey-env" },
      local_noauth: { ok: true, transport: "stdio", authClass: "none" },
      notion: { ok: true, transport: "http", authClass: "oauth-dcr" },
      google_drive: { ok: true, transport: "http", authClass: "oauth-registered" },
      gmail_no_dcr: { ok: true, transport: "http", authClass: "oauth-dcr" },
      broken_bare_url: { ok: false, error: "missing-explicit-transport" },
      broken_plaintext: { ok: false, error: "plaintext-secret" },
    };

    for (const [name, entry] of Object.entries(FIXTURES)) {
      const validation = validateServerEntry(name, entry);
      const want = expected[name];
      expect(validation.ok, `${name} validation`).toBe(want.ok);
      if (!want.ok) {
        expect(validation.errors.map((error: any) => error.code), name).toContain(want.error);
        continue;
      }
      const normalized = normalizeServerEntry(name, entry, "vault");
      expect(normalized.transport, `${name} transport`).toBe(want.transport);
      expect(normalized.authClass, `${name} auth`).toBe(want.authClass);
      expect(JSON.stringify(normalized), `${name} redaction`).not.toContain("plaintext-secret");
    }
  });

  it("probes, persists, reports, and filters the expected runtime states", async () => {
    const env = {
      ORION_CONNECTOR_MCP_EXA: "exa-key",
      ORION_CONNECTOR_MCP_GITHUB: "github-token",
      ORION_CONNECTOR_MCP_POSTEVERYWHERE: "posteverywhere-key",
    };
    const connectAndListTools = vi.fn(async (name: string) => ({
      tools: [{ name: `${name}_tool`, description: `${name} tool`, inputSchema: { type: "object" } }],
    }));
    const detectOAuth = vi.fn(async ({ url }: { url: string }) => {
      if (url.includes("gmail.mcp.googleapis.com")) {
        return {
          ok: true,
          dcr: false,
          reason: "Authorization server metadata has no registration_endpoint.",
        };
      }
      return { ok: true, dcr: true };
    });

    const report = await probeConfiguredMcpServers({
      appRoot,
      vaultRoot,
      dbPath,
      all: true,
      env,
      connectAndListTools,
      detectOAuth,
    });
    const byServer = Object.fromEntries(report.results.map((row: any) => [row.server, row]));

    expect(byServer.docs_http.status).toBe(MCP_PROBE_STATUS.HEALTHY);
    expect(byServer.events_sse.status).toBe(MCP_PROBE_STATUS.HEALTHY);
    expect(byServer.exa.status).toBe(MCP_PROBE_STATUS.HEALTHY);
    expect(byServer.github_pat.status).toBe(MCP_PROBE_STATUS.HEALTHY);
    expect(byServer.posteverywhere.status).toBe(MCP_PROBE_STATUS.PROBE_SKIPPED);
    expect(byServer.local_noauth.status).toBe(MCP_PROBE_STATUS.PROBE_SKIPPED);
    expect(byServer.notion.status).toBe(MCP_PROBE_STATUS.AUTH_REQUIRED);
    expect(byServer.google_drive.status).toBe(MCP_PROBE_STATUS.AUTH_REQUIRED);
    expect(byServer.gmail_no_dcr.status).toBe(MCP_PROBE_STATUS.REGISTERED_CLIENT_REQUIRED);
    expect(byServer.broken_bare_url.status).toBe(MCP_PROBE_STATUS.INVALID_CONFIG);
    expect(byServer.broken_plaintext.status).toBe(MCP_PROBE_STATUS.INVALID_CONFIG);
    expect(connectAndListTools.mock.calls.map((call) => call[0]).sort()).toEqual([
      "docs_http",
      "events_sse",
      "exa",
      "github_pat",
    ]);

    const audit = auditMcp({ appRoot, vaultRoot, env, dbPath });
    const installed = Object.fromEntries(audit.installed.map((row: { name: string }) => [row.name, row]));
    expect(installed.docs_http.probeHealth.status).toBe(MCP_PROBE_STATUS.HEALTHY);
    expect(installed.gmail_no_dcr.probeHealth.status).toBe(MCP_PROBE_STATUS.REGISTERED_CLIENT_REQUIRED);
    expect(audit.counts.byProbeHealth).toMatchObject({
      healthy: 4,
      probe_skipped: 2,
      auth_required: 2,
      registered_client_required: 1,
      invalid_config: 2,
    });

    const snapshot = loadMcpProbeHealthSnapshot({ dbPath });
    const { filtered, removed } = filterProbeUnhealthyServers(FIXTURES, snapshot.statuses);
    expect(Object.keys(filtered).sort()).toEqual(["docs_http", "events_sse", "exa", "github_pat"]);
    expect(removed.map((row: any) => row.name).sort()).toEqual([
      "broken_bare_url",
      "broken_plaintext",
      "gmail_no_dcr",
      "google_drive",
      "local_noauth",
      "notion",
      "posteverywhere",
    ]);
  });

  it("allows explicit stdio fixture probes without enabling broad stdio fan-out", async () => {
    const connectAndListTools = vi.fn(async (name: string) => ({
      tools: [{ name: `${name}_tool` }],
    }));

    const report = await probeConfiguredMcpServers({
      appRoot,
      vaultRoot,
      dbPath,
      targetNames: ["posteverywhere"],
      env: { ORION_CONNECTOR_MCP_POSTEVERYWHERE: "posteverywhere-key" },
      connectAndListTools,
    });

    expect(report.results).toHaveLength(1);
    expect(report.results[0].status).toBe(MCP_PROBE_STATUS.HEALTHY);
    expect(connectAndListTools).toHaveBeenCalledWith(
      "posteverywhere",
      FIXTURES.posteverywhere,
      expect.objectContaining({ timeoutMs: expect.any(Number) }),
    );
  });
});
