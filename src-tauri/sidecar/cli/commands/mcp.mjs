/**
 * CLI MCP Commands
 *
 * Implements `orion mcp audit` (Wave 1) and `orion mcp probe` (Wave 3).
 * `audit` is read-only: it reports every MCP source, installed server, auth
 * state, catalog addability, predicted runtime exposure, and optional persisted
 * probe state with all secret values redacted (safe to paste into an issue).
 * `probe` explicitly checks selected installed servers and persists health/tool
 * snapshots when ORION_DB_PATH is available.
 */
import { join } from "path";
import { output } from "../output.mjs";
import { exitWithUsage } from "../errors.mjs";
import { auditMcp } from "../../config/mcp-audit.mjs";
import { probeConfiguredMcpServers } from "../../config/mcp-probe.mjs";
import { INSTALLED_PLUGINS_FILE } from "../../plugins/constants.mjs";

const USAGE = `orion mcp <subcommand>

Subcommands:
  audit    Inventory + health report for every MCP source (read-only, redacted)
           [--json] [--dev]  (--dev: treat .claude/mcp_config.json as loaded)
  probe    Probe installed MCP server health and tools/list metadata
           <server...> | --all [--stdio] [--dev] [--timeout-ms N] [--json]
`;

export async function run(command, positional, flags, jsonMode) {
  if (command === "audit") {
    return handleAudit(flags, jsonMode);
  }
  if (command === "probe") {
    return await handleProbe(positional, flags, jsonMode);
  }
  if (command !== "audit") {
    exitWithUsage(USAGE);
    return;
  }
}

function resolveRoots() {
  // App root: the repo root in dev (commands/ -> cli -> sidecar -> src-tauri
  // -> repo root = four levels up), overridable for packaged/test contexts.
  const appRoot =
    process.env.ORION_PROJECT_DIR ||
    join(new URL(".", import.meta.url).pathname, "..", "..", "..", "..");
  const vaultRoot = process.env.ORION_VAULT_ROOT || null;
  return { appRoot, vaultRoot };
}

function handleAudit(flags, jsonMode) {
  const { appRoot, vaultRoot } = resolveRoots();
  const catalogPath = join(appRoot, "src", "lib", "generated", "mcp-connectors-catalog.json");

  const report = auditMcp({
    appRoot,
    vaultRoot,
    env: process.env,
    catalogPath,
    devMode: flags.dev === true || flags.dev === "true",
    pluginRegistryPath: INSTALLED_PLUGINS_FILE,
    dbPath: flags.db || process.env.ORION_DB_PATH || null,
  });

  if (jsonMode) {
    output(report, true);
    return;
  }

  // Human summary — the full detail is available via --json.
  const lines = [
    `MCP Audit (${report.generatedAt})${report.devMode ? " [dev mode]" : ""}`,
    ``,
    `Sources:`,
    ...report.sources.map(
      (s) =>
        `  ${s.source.padEnd(14)} ${s.exists ? `${s.servers.length} server(s)` : "absent"}` +
        (s.parseError ? `  PARSE ERROR: ${s.parseError}` : "") +
        (s.note ? `  (${s.note})` : ""),
    ),
    ``,
    `Installed (effective, vault-last precedence): ${report.installed.length}`,
    ...report.installed.map(
      (s) =>
        `  ${s.name.padEnd(22)} ${s.transport.padEnd(9)} ${s.authClass.padEnd(14)} ` +
        `auth:${s.authState.padEnd(24)} ${s.disabled ? "DISABLED " : ""}${!s.chatEnabled ? "chat:off " : ""}` +
        (s.probeHealth ? `health:${s.probeHealth.status} ` : "") +
        (s.flags.length ? `flags:[${s.flags.join(",")}]` : ""),
    ),
    ``,
    `Plugin MCP: ${report.plugins.counts.exposed}/${report.plugins.counts.servers} exposed across ${report.plugins.counts.plugins} plugin(s)`,
    ...report.plugins.servers.map(
      (s) =>
        `  ${s.plugin}/${s.name}` +
        ` ${s.transport} ${s.authClass} ${s.runtimeState}` +
        (s.skipReasons.length ? ` (${s.skipReasons.join("; ")})` : "") +
        (s.flags.length ? ` flags:[${s.flags.join(",")}]` : ""),
    ),
    ``,
    `Exposure (predicted): chat-exposed ${report.exposure.external.chatExposed}/${report.exposure.external.installed} external, Pi mode ${report.exposure.external.piMode}`,
    ...report.exposure.external.excluded.map((e) => `  excluded: ${e.name} (${e.reason})`),
    ``,
  ];
  if (report.catalog) {
    lines.push(
      `Catalog: ${report.catalog.total} rows — ${report.catalog.addable} addable, ${report.catalog.notAddable} not addable`,
      ...Object.entries(report.catalog.byReason).map(([r, n]) => `  ${r}: ${n}`),
      `  requires_registered_client: ${report.catalog.requiresRegisteredClient.join(", ") || "none"}`,
    );
  }
  lines.push(
    ``,
    `Flags: ${report.counts.flagged.plaintextSecret} plaintext-secret, ` +
      `${report.counts.flagged.legacyUnsafe} legacy-unsafe, ` +
      `${report.counts.flagged.implicitTransport} implicit-transport`,
  );
  output(lines.join("\n"), false);
}

async function handleProbe(positional, flags, jsonMode) {
  const targetNames = Array.isArray(positional) ? positional.filter(Boolean) : [];
  const probeAll = flags.all === true || flags.all === "true";
  if (!probeAll && targetNames.length === 0) {
    exitWithUsage(USAGE);
    return;
  }

  const { appRoot, vaultRoot } = resolveRoots();
  const report = await probeConfiguredMcpServers({
    appRoot,
    vaultRoot,
    dbPath: flags.db || process.env.ORION_DB_PATH || null,
    devMode: flags.dev === true || flags.dev === "true",
    targetNames,
    all: probeAll,
    allowStdio: flags.stdio === true || flags.stdio === "true",
    timeoutMs: Number(flags.timeoutMs || flags["timeout-ms"]) || undefined,
    env: process.env,
  });

  if (jsonMode) {
    output(report, true);
    return;
  }

  const lines = [
    `MCP Probe (${report.generatedAt})`,
    `Scanned ${report.scanned} installed server(s), probed ${report.probed}.`,
    ...(report.errors.length ? report.errors.map((err) => `  warning: ${err}`) : []),
    ``,
    ...report.results.map((r) =>
      `  ${r.server.padEnd(22)} ${r.transport.padEnd(9)} ${r.authClass.padEnd(18)} ` +
      `${r.status.padEnd(28)} tools:${String(r.toolCount ?? 0).padEnd(3)} ${r.reason || ""}`,
    ),
  ];
  output(lines.join("\n"), false);
}
