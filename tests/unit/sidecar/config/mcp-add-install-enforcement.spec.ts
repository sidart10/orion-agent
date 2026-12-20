/**
 * Cross-layer MCP add/install enforcement coverage.
 *
 * These tests bind the browser-safe connector catalog and AddMcpDialog output
 * shapes to the sidecar canonical validator, runtime loader, and derived index.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "module";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";

import {
  addableConnectors,
  requiresStoreDomain,
  toAddPayload,
  toAddPayloadWithDomain,
  type ConnectorCatalogEntry,
} from "@/lib/studio/connectorCatalog";
import { connectorVarRef, mcpConnectorSlugFromName } from "@/lib/studio/connectorSecrets";
import { loadMcpConfig } from "../../../../src-tauri/sidecar/config/mcp-loader.mjs";
import { initLoader as initMcpIndexLoader } from "../../../../src-tauri/sidecar/config/mcp-index-loader.mjs";
import {
  normalizeServerEntry,
  validateServerEntry,
} from "../../../../src-tauri/sidecar/config/mcp-canonical.mjs";

const require_ = createRequire(import.meta.url);
const originalEnv = { ...process.env };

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
}> {
  const { DatabaseSync } = require_("node:sqlite");
  const db = new DatabaseSync(dbPath);
  const rows = db
    .prepare("SELECT slug, source, transport, auth_class, added_via FROM mcp_servers_index ORDER BY slug")
    .all();
  db.close();
  return rows;
}

function envRefForServerName(name: string): string {
  return connectorVarRef(mcpConnectorSlugFromName(name));
}

function fakeSecretFor(name: string): string {
  return `secret-for-${name}`;
}

function apiKeyEntryFor(connector: ConnectorCatalogEntry): Record<string, unknown> {
  const ref = envRefForServerName(connector.slug);
  if (connector.transport === "stdio") {
    return {
      command: connector.command,
      args: connector.args ?? [],
      env: { [connector.apiKeyEnvVar!]: ref },
    };
  }

  return {
    type: connector.transport,
    url: connector.endpoint,
    headers: { [connector.apiKeyHeader!]: ref },
  };
}

describe("MCP add/install enforcement across catalog, loader, and index", () => {
  let tmpRoot: string;
  let appRoot: string;
  let vaultRoot: string;
  let dbPath: string;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.ORION_DEV;
    tmpRoot = mkdtempSync(join(tmpdir(), "orion-test-mcp-install-"));
    appRoot = join(tmpRoot, "app");
    vaultRoot = join(tmpRoot, "vault");
    mkdirSync(join(appRoot, ".claude"), { recursive: true });
    mkdirSync(vaultRoot, { recursive: true });
    dbPath = setupTempDb(tmpRoot);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("keeps every one-shot catalog add payload inside the canonical safe writer contract", () => {
    const oneShot = addableConnectors().filter(
      (connector) => connector.auth !== "apikey" && !requiresStoreDomain(connector),
    );

    expect(oneShot.length).toBeGreaterThan(0);
    for (const connector of oneShot) {
      const payload = toAddPayload(connector);
      const validation = validateServerEntry(payload.name, payload.entry);

      expect(validation, `${payload.name} should validate`).toEqual({ ok: true });

      const normalized = normalizeServerEntry(payload.name, payload.entry, "catalog");
      expect(normalized.slug).toBe(payload.name);
      expect(normalized.transport).toBe("command" in payload.entry ? "stdio" : payload.entry.type);
      expect(normalized.authClass).toBe(payload.entry.auth === "oauth" ? "oauth-dcr" : "none");
      expect(normalized.flags).not.toContain("plaintext-secret");
    }
  });

  it("normalizes templated store-domain adds before they reach persistence", () => {
    const storefront = addableConnectors().find((connector) => requiresStoreDomain(connector));
    expect(storefront).toBeDefined();

    const payload = toAddPayloadWithDomain(storefront!, "acme");
    expect(payload.entry).toEqual({
      type: storefront!.transport,
      url: "https://acme.myshopify.com/api/mcp",
    });
    expect(validateServerEntry(payload.name, payload.entry)).toEqual({ ok: true });
    expect(normalizeServerEntry(payload.name, payload.entry, "catalog")).toMatchObject({
      slug: storefront!.slug,
      transport: storefront!.transport,
      authClass: "none",
      endpoint: "https://acme.myshopify.com/api/mcp",
      flags: [],
    });
  });

  it("loads key-backed AddMcpDialog shapes without persisting plaintext and indexes their auth classes", () => {
    const apiKeyConnectors = addableConnectors().filter((connector) => connector.auth === "apikey");
    expect(apiKeyConnectors.length).toBeGreaterThan(0);

    const mcpServers: Record<string, unknown> = {};
    for (const connector of apiKeyConnectors) {
      const entry = apiKeyEntryFor(connector);
      expect(validateServerEntry(connector.slug, entry), `${connector.slug} should validate`).toEqual({ ok: true });
      mcpServers[connector.slug] = entry;

      const envName = envRefForServerName(connector.slug).replace(/^\$\{|\}$/g, "");
      process.env[envName] = fakeSecretFor(connector.slug);
    }

    mcpServers.github = {
      type: "http",
      url: "https://api.githubcopilot.com/mcp/",
      headers: { Authorization: `Bearer ${envRefForServerName("github")}` },
    };
    process.env.ORION_CONNECTOR_MCP_GITHUB = fakeSecretFor("github");

    mcpServers.google = {
      type: "http",
      url: "https://google.example/mcp",
      auth: "oauth",
      oauthClient: {
        clientId: "registered-client-id",
        secretRef: "keychain:mcp-oauth-client:google",
        redirect: "loopback",
      },
    };

    writeJson(join(vaultRoot, ".mcp.json"), { mcpServers });
    process.env.ORION_VAULT_ROOT = vaultRoot;

    const persisted = readFileSync(join(vaultRoot, ".mcp.json"), "utf-8");
    for (const connector of apiKeyConnectors) {
      expect(persisted).toContain(envRefForServerName(connector.slug));
      expect(persisted).not.toContain(fakeSecretFor(connector.slug));
    }
    expect(persisted).not.toContain(fakeSecretFor("github"));

    const loaded = loadMcpConfig(appRoot);
    for (const connector of apiKeyConnectors) {
      const server = loaded.mcpServers[connector.slug] as Record<string, unknown>;
      const secret = fakeSecretFor(connector.slug);
      if (connector.transport === "stdio") {
        expect(server.env).toMatchObject({ [connector.apiKeyEnvVar!]: secret });
      } else {
        expect(server.headers).toMatchObject({ [connector.apiKeyHeader!]: secret });
      }
    }
    expect(loaded.mcpServers.github.headers).toMatchObject({
      Authorization: `Bearer ${fakeSecretFor("github")}`,
    });
    expect(loaded.mcpServers.google.oauthClient).toMatchObject({
      clientId: "registered-client-id",
      secretRef: "keychain:mcp-oauth-client:google",
    });

    const result = initMcpIndexLoader({ dbPath, appRoot, vaultRoot, devMode: false });
    expect(result.errors).toEqual([]);
    const rows = readRows(dbPath);
    for (const connector of apiKeyConnectors) {
      expect(rows).toContainEqual(
        expect.objectContaining({
          slug: connector.slug,
          source: "vault",
          transport: connector.transport,
          auth_class: connector.transport === "stdio" ? "apikey-env" : "apikey-header",
        }),
      );
    }
    expect(rows).toContainEqual(
      expect.objectContaining({ slug: "github", auth_class: "apikey-header" }),
    );
    expect(rows).toContainEqual(
      expect.objectContaining({ slug: "google", auth_class: "oauth-registered" }),
    );
  });

  it("fails closed when a key-backed server has no forwarded env var", () => {
    const exa = addableConnectors().find((connector) => connector.slug === "exa");
    expect(exa).toBeDefined();
    writeJson(join(vaultRoot, ".mcp.json"), {
      mcpServers: {
        exa: apiKeyEntryFor(exa!),
      },
    });
    process.env.ORION_VAULT_ROOT = vaultRoot;

    const loaded = loadMcpConfig(appRoot);
    expect(loaded.mcpServers).toEqual({});
    expect(loaded.allowedTools).toEqual([]);
  });

  it("rejects raw plaintext secrets while preserving a redacted read model for legacy audit/index paths", () => {
    const unsafe = {
      type: "http",
      url: "https://bad.example/mcp",
      headers: { Authorization: "Bearer plaintext-token" },
      env: { TOKEN: "raw-token" },
    };

    const validation = validateServerEntry("bad", unsafe);
    expect(validation.ok).toBe(false);
    expect(validation.errors.map((error: any) => error.code)).toEqual(
      expect.arrayContaining(["plaintext-secret"]),
    );

    const normalized = normalizeServerEntry("bad", unsafe, "vault");
    expect(JSON.stringify(normalized)).not.toContain("plaintext-token");
    expect(JSON.stringify(normalized)).not.toContain("raw-token");
    expect(normalized).toMatchObject({
      slug: "bad",
      authClass: "apikey-header",
      headers: { Authorization: "<redacted>" },
      env: { TOKEN: "<redacted>" },
    });
    expect(normalized.flags).toContain("plaintext-secret");
  });
});
