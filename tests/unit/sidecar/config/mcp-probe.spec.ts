/**
 * config/mcp-probe.mjs — explicit MCP probe framework.
 *
 * All transport work is injected here; tests never hit real networks, launch
 * OAuth, or spawn package managers.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRequire } from "module";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";

import {
  MCP_PROBE_STATUS,
  parseWwwAuthenticate,
  probeConfiguredMcpServers,
  probeMcpServer,
} from "../../../../src-tauri/sidecar/config/mcp-probe.mjs";

const require_ = createRequire(import.meta.url);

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

function readRows(dbPath: string): Array<Record<string, unknown>> {
  const { DatabaseSync } = require_("node:sqlite");
  const db = new DatabaseSync(dbPath);
  const rows = db
    .prepare("SELECT slug, health_status, health_reason, auth_state, tool_count, tools_json FROM mcp_servers_index ORDER BY slug")
    .all();
  db.close();
  return rows;
}

describe("mcp-probe classifiers", () => {
  it("parses OAuth protected-resource metadata from WWW-Authenticate", () => {
    expect(
      parseWwwAuthenticate('Bearer resource_metadata="https://mcp.example/.well-known/oauth-protected-resource"'),
    ).toEqual({
      hasBearer: true,
      resourceMetadataUrl: "https://mcp.example/.well-known/oauth-protected-resource",
    });
  });

  it("probes no-auth remote initialize/tools-list via an injected connector", async () => {
    const connectAndListTools = vi.fn(async () => ({
      tools: [{ name: "search", description: "Search docs", inputSchema: { type: "object" } }],
    }));

    const result = await probeMcpServer(
      "docs",
      { type: "http", url: "https://docs.example/mcp" },
      { connectAndListTools },
    );

    expect(result.status).toBe(MCP_PROBE_STATUS.HEALTHY);
    expect(result.healthy).toBe(true);
    expect(result.toolCount).toBe(1);
    expect(connectAndListTools).toHaveBeenCalledTimes(1);
  });

  it("fails key-backed servers closed when the forwarded env var is missing", async () => {
    const connectAndListTools = vi.fn();

    const result = await probeMcpServer(
      "exa",
      {
        type: "http",
        url: "https://mcp.exa.ai/mcp",
        headers: { "x-api-key": "${ORION_CONNECTOR_MCP_EXA}" },
      },
      { env: {}, connectAndListTools },
    );

    expect(result.status).toBe(MCP_PROBE_STATUS.MISSING_SECRET);
    expect(result.authState).toBe("env-refs-missing");
    expect(connectAndListTools).not.toHaveBeenCalled();
  });

  it("classifies OAuth DCR availability without launching browser auth", async () => {
    const detectOAuth = vi.fn(async () => ({ ok: true, dcr: true }));

    const result = await probeMcpServer(
      "notion",
      { type: "http", url: "https://mcp.notion.com/mcp", auth: "oauth" },
      { detectOAuth },
    );

    expect(result.status).toBe(MCP_PROBE_STATUS.AUTH_REQUIRED);
    expect(result.authState).toBe("oauth-dcr-available");
    expect(detectOAuth).toHaveBeenCalledTimes(1);
  });

  it("threads SSE transport into the OAuth challenge probe", async () => {
    const detectOAuth = vi.fn(async () => ({ ok: true, dcr: true }));

    await probeMcpServer(
      "make",
      { type: "sse", url: "https://mcp.make.com/sse", auth: "oauth" },
      { detectOAuth },
    );

    expect(detectOAuth).toHaveBeenCalledWith(
      expect.objectContaining({ url: "https://mcp.make.com/sse", transport: "sse" }),
    );
  });

  it("classifies OAuth endpoints without anonymous DCR as registered-client required", async () => {
    const detectOAuth = vi.fn(async () => ({
      ok: true,
      dcr: false,
      reason: "Authorization server metadata has no registration_endpoint.",
    }));

    const result = await probeMcpServer(
      "google-drive",
      { type: "http", url: "https://drive.mcp.googleapis.com/mcp/v1", auth: "oauth" },
      { detectOAuth },
    );

    expect(result.status).toBe(MCP_PROBE_STATUS.REGISTERED_CLIENT_REQUIRED);
    expect(result.authState).toBe("oauth-dcr-unavailable");
  });

  it("does not spawn stdio probes unless explicitly allowed", async () => {
    const connectAndListTools = vi.fn(async () => ({ tools: [{ name: "read_file" }] }));
    const skipped = await probeMcpServer(
      "local",
      { command: "node", args: ["server.mjs"] },
      { connectAndListTools },
    );
    expect(skipped.status).toBe(MCP_PROBE_STATUS.PROBE_SKIPPED);
    expect(connectAndListTools).not.toHaveBeenCalled();

    const allowed = await probeMcpServer(
      "local",
      { command: "node", args: ["server.mjs"] },
      { connectAndListTools, allowStdio: true },
    );
    expect(allowed.status).toBe(MCP_PROBE_STATUS.HEALTHY);
    expect(connectAndListTools).toHaveBeenCalledTimes(1);
  });

  it("classifies malformed config before attempting a runtime probe", async () => {
    const connectAndListTools = vi.fn();

    const result = await probeMcpServer(
      "bad",
      { url: "https://bad.example/mcp" },
      { connectAndListTools },
    );

    expect(result.status).toBe(MCP_PROBE_STATUS.INVALID_CONFIG);
    expect(result.errorCode).toBe("missing-explicit-transport");
    expect(connectAndListTools).not.toHaveBeenCalled();
  });

  it("classifies binary missing, package missing, auth required, and unreachable failures", async () => {
    const cases = [
      {
        error: Object.assign(new Error("spawn npx ENOENT"), { code: "ENOENT" }),
        expected: MCP_PROBE_STATUS.BINARY_MISSING,
      },
      {
        error: new Error("Cannot find package @scope/missing"),
        expected: MCP_PROBE_STATUS.PACKAGE_MISSING,
      },
      {
        error: Object.assign(new Error("401 Unauthorized"), { code: "UNAUTHORIZED" }),
        expected: MCP_PROBE_STATUS.AUTH_REQUIRED,
      },
      {
        error: Object.assign(new Error("fetch failed ECONNREFUSED"), { code: "ECONNREFUSED" }),
        expected: MCP_PROBE_STATUS.UNREACHABLE,
      },
    ];

    for (const [i, probeCase] of cases.entries()) {
      const result = await probeMcpServer(
        `remote-${i}`,
        { type: "http", url: `https://remote-${i}.example/mcp` },
        { connectAndListTools: vi.fn(async () => { throw probeCase.error; }) },
      );
      expect(result.status).toBe(probeCase.expected);
    }
  });
});

describe("probeConfiguredMcpServers", () => {
  let tmpRoot: string;
  let appRoot: string;
  let vaultRoot: string;
  let dbPath: string;

  beforeEach(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), "orion-test-mcp-probe-"));
    appRoot = join(tmpRoot, "app");
    vaultRoot = join(tmpRoot, "vault");
    mkdirSync(join(appRoot, ".claude"), { recursive: true });
    mkdirSync(vaultRoot, { recursive: true });
    dbPath = setupTempDb(tmpRoot);
  });

  afterEach(() => {
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("seeds the index, probes selected configs, and persists health plus tools/list snapshots", async () => {
    writeJson(join(vaultRoot, ".mcp.json"), {
      mcpServers: {
        public: { type: "http", url: "https://public.example/mcp" },
        local: { command: "node", args: ["server.mjs"] },
        exa: {
          type: "http",
          url: "https://mcp.exa.ai/mcp",
          headers: { "x-api-key": "${ORION_CONNECTOR_MCP_EXA}" },
        },
      },
    });
    const connectAndListTools = vi.fn(async (name: string) => {
      if (name !== "public") throw new Error(`unexpected probe: ${name}`);
      return {
        tools: [
          {
            name: "search",
            description: "Search docs",
            annotations: { readOnlyHint: true },
            inputSchema: { type: "object" },
          },
        ],
      };
    });

    const report = await probeConfiguredMcpServers({
      appRoot,
      vaultRoot,
      dbPath,
      all: true,
      env: {},
      connectAndListTools,
    });

    expect(report.results.map((row: any) => [row.server, row.status]).sort()).toEqual([
      ["exa", MCP_PROBE_STATUS.MISSING_SECRET],
      ["local", MCP_PROBE_STATUS.PROBE_SKIPPED],
      ["public", MCP_PROBE_STATUS.HEALTHY],
    ]);
    expect(connectAndListTools).toHaveBeenCalledTimes(1);

    const rows = readRows(dbPath);
    expect(rows).toContainEqual(
      expect.objectContaining({
        slug: "public",
        health_status: MCP_PROBE_STATUS.HEALTHY,
        auth_state: "n/a",
        tool_count: 1,
      }),
    );
    const publicRow = rows.find((row) => row.slug === "public");
    expect(JSON.parse(publicRow!.tools_json as string)).toEqual([
      {
        name: "search",
        description: "Search docs",
        annotations: { readOnly: true, destructive: false, openWorld: false },
        inputSchema: { type: "object" },
      },
    ]);
    expect(rows).toContainEqual(
      expect.objectContaining({
        slug: "exa",
        health_status: MCP_PROBE_STATUS.MISSING_SECRET,
        auth_state: "env-refs-missing",
        tool_count: 0,
      }),
    );
    expect(rows).toContainEqual(
      expect.objectContaining({
        slug: "local",
        health_status: MCP_PROBE_STATUS.PROBE_SKIPPED,
        tool_count: 0,
      }),
    );
  });
});
