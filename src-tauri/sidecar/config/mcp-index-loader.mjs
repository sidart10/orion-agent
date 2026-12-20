/**
 * MCP servers index loader.
 *
 * `.mcp.json` remains the only persisted config store. This module materializes
 * a rebuildable SQLite mirror for later health/probe work, using the same
 * canonical normalization helpers as the read-only MCP audit.
 */

import { createRequire } from "module";
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { normalizeServerEntry } from "./mcp-canonical.mjs";

const _require = createRequire(import.meta.url);

function openDb(explicitPath) {
  const dbPath = explicitPath || process.env.ORION_DB_PATH;
  if (!dbPath) return null;
  try {
    const { DatabaseSync } = _require("node:sqlite");
    const db = new DatabaseSync(dbPath);
    try {
      db.exec("PRAGMA foreign_keys = ON");
    } catch {
      /* non-fatal */
    }
    return db;
  } catch {
    return null;
  }
}

function resolveAppRoot(explicitRoot) {
  return (
    explicitRoot ||
    process.env.ORION_DIR ||
    process.env.CLAUDE_PROJECT_DIR ||
    process.cwd()
  );
}

function sourceDefaultAddedVia(source) {
  switch (source) {
    case "vault":
      return "vault-config";
    case "app-root-dev":
      return "dev-config";
    case "app-root":
      return "app-config";
    default:
      return "config";
  }
}

function addedViaFromRaw(raw, source) {
  const value =
    raw?.provenance?.addedVia ||
    raw?.provenance?.source ||
    raw?.addedVia ||
    raw?.source;
  return typeof value === "string" && value.trim()
    ? value.trim().slice(0, 80)
    : sourceDefaultAddedVia(source);
}

function readConfigSource(filePath, source, { deleteWhenMissing = true } = {}) {
  if (!existsSync(filePath)) {
    return {
      path: filePath,
      source,
      rows: [],
      errors: [],
      deleteSource: deleteWhenMissing,
      exists: false,
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf-8"));
  } catch (err) {
    return {
      path: filePath,
      source,
      rows: [],
      errors: [`${source}: failed to parse ${filePath}: ${err?.message ?? err}`],
      deleteSource: false,
      exists: true,
    };
  }

  const servers = parsed?.mcpServers;
  if (servers === undefined) {
    return {
      path: filePath,
      source,
      rows: [],
      errors: [],
      deleteSource: true,
      exists: true,
    };
  }
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) {
    return {
      path: filePath,
      source,
      rows: [],
      errors: [`${source}: mcpServers must be an object in ${filePath}`],
      deleteSource: false,
      exists: true,
    };
  }

  const rows = [];
  const errors = [];
  const now = new Date().toISOString();
  for (const [name, raw] of Object.entries(servers)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      errors.push(`${source}:${name}: MCP server entry must be an object`);
      continue;
    }
    try {
      const record = normalizeServerEntry(name, raw, source);
      rows.push({
        slug: record.slug,
        source: record.source,
        transport: record.transport,
        authClass: record.authClass,
        addedVia: addedViaFromRaw(raw, source),
        addedAt: now,
      });
    } catch (err) {
      errors.push(`${source}:${name}: ${err?.message ?? err}`);
    }
  }

  return {
    path: filePath,
    source,
    rows,
    errors,
    deleteSource: errors.length === 0,
    exists: true,
  };
}

export function collectMcpIndexRows({
  appRoot,
  vaultRoot = process.env.ORION_VAULT_ROOT || null,
  devMode = process.env.ORION_DEV === "1",
} = {}) {
  const root = resolveAppRoot(appRoot);
  const sources = [
    readConfigSource(join(root, ".mcp.json"), "app-root"),
  ];

  if (devMode) {
    sources.push(
      readConfigSource(join(root, ".claude", "mcp_config.json"), "app-root-dev"),
    );
  } else {
    sources.push({
      path: join(root, ".claude", "mcp_config.json"),
      source: "app-root-dev",
      rows: [],
      errors: [],
      deleteSource: true,
      exists: existsSync(join(root, ".claude", "mcp_config.json")),
      skipped: true,
    });
  }

  if (vaultRoot) {
    sources.push(readConfigSource(join(vaultRoot, ".mcp.json"), "vault"));
  }

  const effective = new Map();
  for (const source of sources) {
    if (source.skipped) continue;
    for (const row of source.rows) {
      effective.set(row.slug, row);
    }
  }

  return {
    rows: [...effective.values()],
    sources,
    deleteSources: sources
      .filter((source) => source.deleteSource)
      .map((source) => source.source),
    errors: sources.flatMap((source) => source.errors),
  };
}

function reconcile(db, rows, deleteSources) {
  const summary = { inserted: 0, replaced: 0, deleted: 0 };
  const existingRows = db.prepare("SELECT slug FROM mcp_servers_index").all();
  const existingSlugs = new Set(existingRows.map((row) => row.slug));
  const incomingSlugs = new Set(rows.map((row) => row.slug));

  db.exec("BEGIN");
  try {
    const upsert = db.prepare(
      `INSERT INTO mcp_servers_index (
          slug, source, transport, auth_class, added_via, added_at,
          last_probe_at, health_status, health_reason, auth_state,
          last_successful_tools_at, tool_count, tools_json, probe_error_code
        ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, 0, NULL, NULL)
        ON CONFLICT(slug) DO UPDATE SET
          last_probe_at = CASE
            WHEN source != excluded.source
              OR transport != excluded.transport
              OR auth_class != excluded.auth_class
            THEN NULL
            ELSE last_probe_at
          END,
          health_status = CASE
            WHEN source != excluded.source
              OR transport != excluded.transport
              OR auth_class != excluded.auth_class
            THEN NULL
            ELSE health_status
          END,
          health_reason = CASE
            WHEN source != excluded.source
              OR transport != excluded.transport
              OR auth_class != excluded.auth_class
            THEN NULL
            ELSE health_reason
          END,
          auth_state = CASE
            WHEN source != excluded.source
              OR transport != excluded.transport
              OR auth_class != excluded.auth_class
            THEN NULL
            ELSE auth_state
          END,
          last_successful_tools_at = CASE
            WHEN source != excluded.source
              OR transport != excluded.transport
              OR auth_class != excluded.auth_class
            THEN NULL
            ELSE last_successful_tools_at
          END,
          tool_count = CASE
            WHEN source != excluded.source
              OR transport != excluded.transport
              OR auth_class != excluded.auth_class
            THEN 0
            ELSE tool_count
          END,
          tools_json = CASE
            WHEN source != excluded.source
              OR transport != excluded.transport
              OR auth_class != excluded.auth_class
            THEN NULL
            ELSE tools_json
          END,
          probe_error_code = CASE
            WHEN source != excluded.source
              OR transport != excluded.transport
              OR auth_class != excluded.auth_class
            THEN NULL
            ELSE probe_error_code
          END,
          source = excluded.source,
          transport = excluded.transport,
          auth_class = excluded.auth_class,
          added_via = excluded.added_via`,
    );

    for (const row of rows) {
      upsert.run(
        row.slug,
        row.source,
        row.transport,
        row.authClass,
        row.addedVia,
        row.addedAt,
      );
      if (existingSlugs.has(row.slug)) {
        summary.replaced++;
      } else {
        summary.inserted++;
      }
    }

    if (deleteSources.length > 0) {
      const sourcePlaceholders = deleteSources.map(() => "?").join(", ");
      if (incomingSlugs.size > 0) {
        const slugPlaceholders = [...incomingSlugs].map(() => "?").join(", ");
        const result = db
          .prepare(
            `DELETE FROM mcp_servers_index
             WHERE source IN (${sourcePlaceholders})
               AND slug NOT IN (${slugPlaceholders})`,
          )
          .run(...deleteSources, ...incomingSlugs);
        summary.deleted = Number(result?.changes ?? 0);
      } else {
        const result = db
          .prepare(
            `DELETE FROM mcp_servers_index
             WHERE source IN (${sourcePlaceholders})`,
          )
          .run(...deleteSources);
        summary.deleted = Number(result?.changes ?? 0);
      }
    }

    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* swallow secondary failure */
    }
    throw err;
  }

  return summary;
}

export function initLoader({
  dbPath,
  appRoot,
  vaultRoot = process.env.ORION_VAULT_ROOT || null,
  devMode = process.env.ORION_DEV === "1",
  log = () => {},
} = {}) {
  const result = {
    inserted: 0,
    replaced: 0,
    deleted: 0,
    total: 0,
    scanned: 0,
    errors: [],
    dbAvailable: false,
  };

  const db = openDb(dbPath);
  if (!db) {
    log(
      "[mcp-index] DB unavailable — skipping reconcile (ORION_DB_PATH unset or node:sqlite missing)",
    );
    return result;
  }
  result.dbAvailable = true;

  try {
    const tableRow = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='mcp_servers_index'",
      )
      .get();
    if (!tableRow) {
      log("[mcp-index] mcp_servers_index table missing — skipping reconcile");
      return result;
    }

    const { rows, deleteSources, errors } = collectMcpIndexRows({
      appRoot,
      vaultRoot,
      devMode,
    });
    result.scanned = rows.length;
    result.errors.push(...errors);

    const summary = reconcile(db, rows, deleteSources);
    result.inserted = summary.inserted;
    result.replaced = summary.replaced;
    result.deleted = summary.deleted;

    const totalRow = db
      .prepare("SELECT COUNT(*) AS c FROM mcp_servers_index")
      .get();
    result.total = Number(totalRow?.c ?? 0);
    log(
      `[mcp-index] reconciled ${rows.length} MCP server(s) → inserted=${summary.inserted} replaced=${summary.replaced} deleted=${summary.deleted} db_total=${result.total}`,
    );
    for (const error of errors) {
      log(`[mcp-index] warning: ${error}`);
    }
  } catch (err) {
    const msg = `[mcp-index] reconcile failed: ${err?.message ?? err}`;
    log(msg);
    result.errors.push(msg);
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }

  return result;
}
