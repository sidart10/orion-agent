/**
 * MCP probe persistence helpers.
 *
 * The probe runner owns network/process work. This module is intentionally a
 * small SQLite boundary so runtime assembly can read health states without
 * importing MCP SDK transports or connecting to anything.
 */

import { createRequire } from "module";

const require_ = createRequire(import.meta.url);

function openDb(explicitPath) {
  const dbPath = explicitPath || process.env.ORION_DB_PATH;
  if (!dbPath) return null;
  try {
    const { DatabaseSync } = require_("node:sqlite");
    return new DatabaseSync(dbPath);
  } catch {
    return null;
  }
}

function tableColumns(db, table) {
  try {
    return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name));
  } catch {
    return new Set();
  }
}

function hasTable(db, table) {
  try {
    return Boolean(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?")
        .get(table),
    );
  } catch {
    return false;
  }
}

function sanitizeTools(tools) {
  return (Array.isArray(tools) ? tools : [])
    .filter((tool) => tool && typeof tool.name === "string" && tool.name.length > 0)
    .map((tool) => ({
      name: tool.name,
      description: typeof tool.description === "string" ? tool.description : "",
      annotations: tool.annotations && typeof tool.annotations === "object"
        ? {
            readOnly: tool.annotations.readOnly === true || tool.annotations.readOnlyHint === true,
            destructive: tool.annotations.destructive === true || tool.annotations.destructiveHint === true,
            openWorld: tool.annotations.openWorld === true || tool.annotations.openWorldHint === true,
          }
        : {},
      inputSchema: tool.inputSchema ?? null,
    }));
}

/**
 * Persist a single MCP probe result into the derived index.
 *
 * Fails soft when SQLite/node:sqlite/table/row are unavailable; a failed health
 * write must never block MCP config loading or a user query.
 */
export function persistMcpProbeResult({ dbPath, result, log = () => {} } = {}) {
  const slug = result?.slug || result?.server;
  if (!slug) return { updated: false, reason: "missing-slug" };

  const db = openDb(dbPath);
  if (!db) return { updated: false, reason: "db-unavailable" };

  try {
    if (!hasTable(db, "mcp_servers_index")) {
      return { updated: false, reason: "table-missing" };
    }
    const columns = tableColumns(db, "mcp_servers_index");
    const assignments = [];
    const values = [];
    const setIfPresent = (column, value) => {
      if (!columns.has(column)) return;
      assignments.push(`${column} = ?`);
      values.push(value);
    };

    const probedAt = result.probedAt || new Date().toISOString();
    setIfPresent("last_probe_at", probedAt);
    setIfPresent("health_status", result.status || "unknown");
    setIfPresent("health_reason", result.reason || null);
    setIfPresent("auth_state", result.authState || null);
    setIfPresent("probe_error_code", result.errorCode || null);

    if (Object.prototype.hasOwnProperty.call(result, "tools")) {
      const tools = sanitizeTools(result.tools);
      setIfPresent("tool_count", tools.length);
      setIfPresent("tools_json", JSON.stringify(tools));
      setIfPresent("last_successful_tools_at", result.healthy ? probedAt : null);
    }

    if (assignments.length === 0) return { updated: false, reason: "no-probe-columns" };
    values.push(slug);
    const update = db
      .prepare(`UPDATE mcp_servers_index SET ${assignments.join(", ")} WHERE slug = ?`)
      .run(...values);
    return { updated: Number(update?.changes ?? 0) > 0, changes: Number(update?.changes ?? 0) };
  } catch (err) {
    log(`[mcp-probe-store] persist failed for "${slug}": ${err?.message ?? err}`);
    return { updated: false, reason: "persist-failed" };
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
}

/**
 * Load persisted probe health statuses for runtime gating.
 *
 * This read is connection-free and intentionally excludes tools_json; assembly
 * only needs to know whether a previously probed server is known-bad.
 */
export function loadMcpProbeHealthSnapshot({ dbPath, log = () => {} } = {}) {
  const empty = { dbAvailable: false, statuses: new Map(), total: 0 };
  const db = openDb(dbPath);
  if (!db) return empty;

  try {
    if (!hasTable(db, "mcp_servers_index")) return { ...empty, dbAvailable: true };
    const columns = tableColumns(db, "mcp_servers_index");
    const select = [
      "slug",
      columns.has("health_status") ? "health_status" : "NULL AS health_status",
      columns.has("health_reason") ? "health_reason" : "NULL AS health_reason",
      columns.has("auth_state") ? "auth_state" : "NULL AS auth_state",
      columns.has("last_probe_at") ? "last_probe_at" : "NULL AS last_probe_at",
      columns.has("probe_error_code") ? "probe_error_code" : "NULL AS probe_error_code",
    ];
    const rows = db
      .prepare(`SELECT ${select.join(", ")} FROM mcp_servers_index WHERE health_status IS NOT NULL`)
      .all();
    const statuses = new Map();
    for (const row of rows) {
      statuses.set(row.slug, {
        status: row.health_status,
        reason: row.health_reason || null,
        authState: row.auth_state || null,
        lastProbeAt: row.last_probe_at || null,
        errorCode: row.probe_error_code || null,
      });
    }
    return { dbAvailable: true, statuses, total: statuses.size };
  } catch (err) {
    log(`[mcp-probe-store] health snapshot read failed: ${err?.message ?? err}`);
    return { dbAvailable: true, statuses: new Map(), total: 0, error: err?.message ?? String(err) };
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
}

