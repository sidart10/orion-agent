/**
 * config/mcp-index-loader.mjs — derived MCP servers index reconcile.
 *
 * The DB table is a rebuildable mirror. `.mcp.json` remains the source of truth.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "module";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
} from "fs";
import { join } from "path";
import { tmpdir } from "os";

import {
  initLoader,
} from "../../../../src-tauri/sidecar/config/mcp-index-loader.mjs";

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

function readRows(dbPath: string): Array<{
  slug: string;
  source: string;
  transport: string;
  auth_class: string;
  added_via: string;
  last_probe_at: string | null;
  health_status: string | null;
  health_reason: string | null;
  auth_state: string | null;
  last_successful_tools_at: string | null;
  tool_count: number;
  tools_json: string | null;
  probe_error_code: string | null;
}> {
  const { DatabaseSync } = require_("node:sqlite");
  const db = new DatabaseSync(dbPath);
  const rows = db
    .prepare("SELECT * FROM mcp_servers_index ORDER BY slug")
    .all();
  db.close();
  return rows;
}

function exec(dbPath: string, sql: string) {
  const { DatabaseSync } = require_("node:sqlite");
  const db = new DatabaseSync(dbPath);
  db.exec(sql);
  db.close();
}

describe("mcp-index-loader", () => {
  let tmpRoot: string;
  let appRoot: string;
  let vaultRoot: string;
  let dbPath: string;

  beforeEach(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), "orion-test-mcp-index-"));
    appRoot = join(tmpRoot, "app");
    vaultRoot = join(tmpRoot, "vault");
    mkdirSync(join(appRoot, ".claude"), { recursive: true });
    mkdirSync(vaultRoot, { recursive: true });
    dbPath = setupTempDb(tmpRoot);
  });

  afterEach(() => {
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("materializes normalized app and vault config with vault precedence", () => {
    writeJson(join(appRoot, ".mcp.json"), {
      mcpServers: {
        common: { type: "http", url: "https://app.example/mcp" },
        local: { command: "node", args: ["server.mjs"] },
      },
    });
    writeJson(join(vaultRoot, ".mcp.json"), {
      mcpServers: {
        common: { type: "sse", url: "https://vault.example/sse", auth: "oauth" },
        exa: {
          type: "http",
          url: "https://exa.example/mcp",
          headers: { "x-api-key": "$ORION_CONNECTOR_MCP_EXA" },
        },
      },
    });

    const result = initLoader({ dbPath, appRoot, vaultRoot, devMode: false });

    expect(result).toMatchObject({
      scanned: 3,
      inserted: 3,
      replaced: 0,
      deleted: 0,
      total: 3,
    });
    expect(readRows(dbPath)).toMatchObject([
      {
        slug: "common",
        source: "vault",
        transport: "sse",
        auth_class: "oauth-dcr",
        added_via: "vault-config",
      },
      {
        slug: "exa",
        source: "vault",
        transport: "http",
        auth_class: "apikey-header",
      },
      {
        slug: "local",
        source: "app-root",
        transport: "stdio",
        auth_class: "none",
      },
    ]);
  });

  it("preserves health fields on stable upsert and resets them when core metadata changes", () => {
    writeJson(join(vaultRoot, ".mcp.json"), {
      mcpServers: {
        exa: {
          type: "http",
          url: "https://exa.example/mcp",
          headers: { "x-api-key": "$ORION_CONNECTOR_MCP_EXA" },
        },
      },
    });
    initLoader({ dbPath, appRoot, vaultRoot, devMode: false });
    exec(
      dbPath,
      "UPDATE mcp_servers_index SET last_probe_at = '2026-07-03T12:00:00.000Z', health_status = 'healthy', health_reason = 'ok', auth_state = 'env-refs-resolved', last_successful_tools_at = '2026-07-03T12:00:00.000Z', tool_count = 1, tools_json = '[{\"name\":\"search\"}]', probe_error_code = NULL WHERE slug = 'exa'",
    );

    initLoader({ dbPath, appRoot, vaultRoot, devMode: false });
    expect(readRows(dbPath)[0]).toMatchObject({
      slug: "exa",
      last_probe_at: "2026-07-03T12:00:00.000Z",
      health_status: "healthy",
      health_reason: "ok",
      auth_state: "env-refs-resolved",
      last_successful_tools_at: "2026-07-03T12:00:00.000Z",
      tool_count: 1,
      tools_json: '[{"name":"search"}]',
      probe_error_code: null,
    });

    writeJson(join(vaultRoot, ".mcp.json"), {
      mcpServers: {
        exa: { command: "npx", args: ["exa-mcp-server"] },
      },
    });
    initLoader({ dbPath, appRoot, vaultRoot, devMode: false });
    expect(readRows(dbPath)[0]).toMatchObject({
      slug: "exa",
      transport: "stdio",
      last_probe_at: null,
      health_status: null,
      health_reason: null,
      auth_state: null,
      last_successful_tools_at: null,
      tool_count: 0,
      tools_json: null,
      probe_error_code: null,
    });
  });

  it("deletes source orphans when a readable config removes servers", () => {
    writeJson(join(vaultRoot, ".mcp.json"), {
      mcpServers: {
        exa: { type: "http", url: "https://exa.example/mcp" },
      },
    });
    initLoader({ dbPath, appRoot, vaultRoot, devMode: false });
    expect(readRows(dbPath).map((row) => row.slug)).toEqual(["exa"]);

    writeJson(join(vaultRoot, ".mcp.json"), { mcpServers: {} });
    const result = initLoader({ dbPath, appRoot, vaultRoot, devMode: false });

    expect(result.deleted).toBe(1);
    expect(readRows(dbPath)).toEqual([]);
  });

  it("does not delete existing rows for a source when that source is malformed", () => {
    writeJson(join(vaultRoot, ".mcp.json"), {
      mcpServers: {
        exa: { type: "http", url: "https://exa.example/mcp" },
      },
    });
    initLoader({ dbPath, appRoot, vaultRoot, devMode: false });

    writeFileSync(join(vaultRoot, ".mcp.json"), "{ bad json", "utf-8");
    const result = initLoader({ dbPath, appRoot, vaultRoot, devMode: false });

    expect(result.errors.join("\n")).toContain("failed to parse");
    expect(readRows(dbPath).map((row) => row.slug)).toEqual(["exa"]);
  });

  it("gates app-root dev config on devMode and purges dev rows in prod mode", () => {
    writeJson(join(appRoot, ".claude", "mcp_config.json"), {
      mcpServers: {
        devonly: { command: "node", args: ["dev-server.mjs"] },
      },
    });

    initLoader({ dbPath, appRoot, vaultRoot, devMode: false });
    expect(readRows(dbPath)).toEqual([]);

    initLoader({ dbPath, appRoot, vaultRoot, devMode: true });
    expect(readRows(dbPath)).toMatchObject([
      {
        slug: "devonly",
        source: "app-root-dev",
        transport: "stdio",
      },
    ]);

    const prodResult = initLoader({ dbPath, appRoot, vaultRoot, devMode: false });
    expect(prodResult.deleted).toBe(1);
    expect(readRows(dbPath)).toEqual([]);
  });
});
