/**
 * mcp-audit — read-only MCP inventory + health audit (Wave 1,
 * WFS-mcp-server-catalog-google-expansion, IMPL-1).
 *
 * Answers "why is each MCP server available or not?" in one deterministic
 * pass. HARD CONSTRAINTS (Review Amendments 1/3, approved 2026-07-03):
 *   - Read-only: never rewrites, migrates, or deletes any config it reports.
 *   - Redacted: header/env VALUES never appear in the report. `$VAR` /
 *     `${VAR}` references are shown as references; literal values become
 *     `<redacted>` and flag the entry `plaintext-secret`.
 *   - Source-aware: persisted config shape is reported, NOT the expanded
 *     runtime shape (expansion state is described, values never printed).
 *   - No network, no OAuth launch, no server connections. Exposure counts
 *     are STATIC PREDICTIONS of what the per-query catalog build
 *     (query/neutral-mcp-catalog.mjs) would do.
 *
 * All filesystem/env inputs are injected so tests run on fixtures
 * (temp-file convention Tier 4) with no live credentials.
 */
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import {
  classifyAuth,
  classifyTransport,
  envNameFromRef,
  extractEnvRefs,
  redactServerEntry,
} from "./mcp-canonical.mjs";
import { loadMcpProbeHealthSnapshot } from "./mcp-probe-store.mjs";

export { redactServerEntry } from "./mcp-canonical.mjs";

/** Servers created per-query by buildNeutralMcpCatalog (auto-trusted). */
export const INTERNAL_SERVERS = ["orion", "orion-tools", "canvas"];

/** Conditional web servers: name -> env var that gates creation. */
export const CONDITIONAL_WEB_SERVERS = { exa: "EXA_API_KEY", firecrawl: "FIRECRAWL_API_KEY" };

/** Reserved catalog slugs never addable from Browse (mirrors connectorCatalog.ts). */
const RESERVED_SLUGS = new Set([
  "services", "canvas", "orion", "orion-tools", "shadcn", "docs", "claude-code-docs",
]);

/** Pi flatten threshold (mirrors engine/mcp-bridge.mjs ORION_MCP_FLATTEN_MAX). */
const DEFAULT_FLATTEN_MAX = 60;

/** Read one config file's persisted (unexpanded) mcpServers map. */
function readConfigSource(path, source) {
  if (!existsSync(path)) return { path, source, exists: false, servers: [] };
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, "utf-8"));
  } catch (e) {
    return { path, source, exists: true, parseError: e.message, servers: [] };
  }
  const servers = Object.entries(parsed.mcpServers || {}).map(([name, raw]) => {
    const { entry, flags } = redactServerEntry(raw);
    const { transport, implicit } = classifyTransport(raw);
    if (implicit) flags.push("implicit-transport");
    const usesEnvRefs = extractEnvRefs({ headers: raw.headers, env: raw.env });
    return {
      name,
      source,
      transport,
      authClass: classifyAuth(raw),
      disabled: raw.disabled === true,
      chatEnabled: raw.chatEnabled !== false,
      flags,
      usesEnvRefs,
      persisted: entry,
    };
  });
  return { path, source, exists: true, servers };
}

/**
 * Port of connectorCatalog.ts::isAddable() for the audit (sidecar cannot
 * import the TS module). connectorCatalog.ts REMAINS CANONICAL — the spec
 * cross-checks this port against the live catalog's known 51/28 split so
 * drift fails loud.
 */
export function classifyCatalogEntry(c) {
  if (RESERVED_SLUGS.has(c.slug)) return { addable: false, reason: "reserved-internal" };
  if (c.transport === "stdio") {
    const hasCmd = typeof c.command === "string" && c.command.trim().length > 0;
    if (!hasCmd) return { addable: false, reason: "stdio-no-command" };
    if (c.auth === "none") return { addable: true, reason: "no-auth-stdio" };
    if (c.auth === "apikey" && c.apiKeyEnvVar?.trim()) return { addable: true, reason: "apikey-env-stdio" };
    return { addable: false, reason: "apikey-no-env-var" };
  }
  const isRemote = c.transport === "http" || c.transport === "sse";
  if (!isRemote) return { addable: false, reason: "unsupported-transport" };
  const hasEndpoint = typeof c.endpoint === "string" && c.endpoint.trim().length > 0;
  if (hasEndpoint && c.auth === "oauth" && c.dcr === false) {
    // Live endpoint that rejects anonymous DCR — the Google-class rows.
    return { addable: false, reason: "requires_registered_client" };
  }
  if (hasEndpoint && c.auth === "oauth" && c.dcr === true) return { addable: true, reason: "oauth-dcr" };
  if (hasEndpoint && c.auth === "none") return { addable: true, reason: "no-auth-remote" };
  if (hasEndpoint && c.auth === "apikey" && c.apiKeyHeader?.trim()) {
    return { addable: true, reason: "apikey-header-remote" };
  }
  if (c.endpointTemplate && c.auth === "none") return { addable: true, reason: "no-auth-template" };
  if (!hasEndpoint) return { addable: false, reason: "needs-endpoint" };
  return { addable: false, reason: "oauth-no-dcr-or-missing-key-marker" };
}

/**
 * Run the full audit.
 * @param {object} opts
 * @param {string} opts.appRoot      App/project root (holds .mcp.json + .claude/mcp_config.json)
 * @param {string|null} opts.vaultRoot Vault root (holds vault .mcp.json + .orion/mcp-oauth/)
 * @param {object} opts.env          Env map (injected; defaults to process.env)
 * @param {string|null} opts.catalogPath Path to mcp-connectors-catalog.json (null = skip section)
 * @param {boolean} opts.devMode     Whether .claude/mcp_config.json counts as loaded (Decision 2: dev-only)
 * @param {Array<{name:string,path:string}>} opts.installedPlugins Enabled plugin entries (optional fixture/runtime input)
 * @param {string|null} opts.pluginRegistryPath Path to installed_plugins.json (optional; read-only)
 * @param {string|null} opts.dbPath Optional SQLite DB path for persisted probe health snapshots
 */
export function auditMcp({
  appRoot,
  vaultRoot,
  env = process.env,
  catalogPath = null,
  devMode = false,
  installedPlugins = null,
  pluginRegistryPath = null,
  dbPath = null,
}) {
  // 1. Config sources (persisted shapes, vault-last precedence like mcp-loader.mjs)
  const sources = [
    readConfigSource(join(appRoot, ".mcp.json"), "app-root"),
    {
      ...readConfigSource(join(appRoot, ".claude", "mcp_config.json"), "app-root-dev"),
      // Decision 2 (approved 2026-07-03): dev-only source — reported always,
      // counted as loaded only in dev mode.
      loadedAtRuntime: devMode,
      note: "dev-only source (Decision 2) — not loaded in the shipped app",
    },
    ...(vaultRoot ? [readConfigSource(join(vaultRoot, ".mcp.json"), "vault")] : []),
  ];

  // Effective installed map: later sources override earlier by name (loader order),
  // skipping the dev source unless devMode.
  const effective = new Map();
  for (const src of sources) {
    if (src.source === "app-root-dev" && !devMode) continue;
    for (const s of src.servers) effective.set(s.name, s);
  }
  const installed = [...effective.values()];
  const probeHealthSnapshot = dbPath
    ? loadMcpProbeHealthSnapshot({ dbPath })
    : { statuses: new Map(), total: 0 };

  // 1b. Plugin MCP sources. Runtime discovery also validates/tamper-checks
  // plugins, but the audit is intentionally read-only and side-effect-free:
  // it either uses injected plugin entries or reads the registry shape without
  // seeding/migrating/syncing. Entries are source-aware and redacted.
  const plugins = auditPluginMcpSources({
    plugins: installedPlugins || readPluginRegistry(pluginRegistryPath),
    env,
    reserved: new Set([...INTERNAL_SERVERS, "exa", "firecrawl", ...RESERVED_SLUGS]),
  });

  // 2. Auth health (file-existence only — token VALUES are never read)
  for (const s of installed) {
    if (s.authClass === "oauth-dcr" && vaultRoot) {
      const tokenFile = join(vaultRoot, ".orion", "mcp-oauth", s.name, "tokens.json");
      s.authState = existsSync(tokenFile) ? "token-file-present" : "never-authenticated";
    } else if (s.usesEnvRefs.length > 0) {
      const missing = s.usesEnvRefs.filter((ref) => !env[ref.replace(/^\$\{?|\}?$/g, "")]);
      s.authState = missing.length ? `env-refs-missing:${missing.join(",")}` : "env-refs-resolved";
    } else {
      s.authState = "n/a";
    }
    const probe = probeHealthSnapshot.statuses.get(s.name);
    if (probe) {
      s.probeHealth = {
        status: probe.status,
        reason: probe.reason,
        authState: probe.authState,
        lastProbeAt: probe.lastProbeAt,
        errorCode: probe.errorCode,
      };
    }
  }

  // 3. Static runtime-exposure prediction (mirrors neutral-mcp-catalog.mjs gates)
  const chatExposed = installed.filter((s) => !s.disabled && s.chatEnabled);
  const flattenMax = Number(env.ORION_MCP_FLATTEN_MAX) > 0 ? Number(env.ORION_MCP_FLATTEN_MAX) : DEFAULT_FLATTEN_MAX;
  const exposure = {
    note: "static prediction from persisted config — not a live session snapshot",
    internal: INTERNAL_SERVERS,
    conditionalWeb: Object.fromEntries(
      Object.entries(CONDITIONAL_WEB_SERVERS).map(([n, v]) => [n, env[v] ? "active" : `inactive (${v} unset)`]),
    ),
    external: {
      installed: installed.length,
      chatExposed: chatExposed.length,
      excluded: installed
        .filter((s) => s.disabled || !s.chatEnabled)
        .map((s) => ({ name: s.name, reason: s.disabled ? "disabled" : "chatEnabled:false" })),
      piMode: chatExposed.length > flattenMax ? "proxy (over flatten max)" : "flattened",
      flattenMax,
    },
    pluginMcp: {
      total: plugins.servers.length,
      exposed: plugins.servers.filter((s) => s.runtimeState === "exposed").length,
      skipped: plugins.servers.filter((s) => s.runtimeState === "skipped").length,
      claude: "SDK-native plugin MCP servers, trusted by server name when exposed",
      pi: "plugin .mcp.json merged into Pi external MCP defs when exposed",
    },
  };

  // 4. Connector catalog addability
  let catalog = null;
  if (catalogPath && existsSync(catalogPath)) {
    const catalogFile = JSON.parse(readFileSync(catalogPath, "utf-8"));
    const rows = catalogFile.connectors || [];
    const classified = rows.map((c) => ({ slug: c.slug, ...classifyCatalogEntry(c) }));
    const byReason = {};
    for (const c of classified) byReason[c.reason] = (byReason[c.reason] || 0) + 1;
    catalog = {
      total: rows.length,
      addable: classified.filter((c) => c.addable).length,
      notAddable: classified.filter((c) => !c.addable).length,
      byReason,
      requiresRegisteredClient: classified
        .filter((c) => c.reason === "requires_registered_client")
        .map((c) => c.slug),
      registryCandidates: countRegistryCandidates(catalogFile),
    };
  }

  return {
    generatedAt: new Date().toISOString(),
    devMode,
    sources,
    plugins,
    installed,
    exposure,
    catalog,
    counts: {
      bySource: Object.fromEntries(sources.map((s) => [s.source, s.servers.length])),
      byTransport: countBy(installed, (s) => s.transport),
      byAuthClass: countBy(installed, (s) => s.authClass),
      byProbeHealth: countBy(
        installed.filter((s) => s.probeHealth),
        (s) => s.probeHealth.status,
      ),
      flagged: {
        plaintextSecret: installed.filter((s) => s.flags.includes("plaintext-secret")).length,
        legacyUnsafe: installed.filter((s) => s.flags.includes("legacy-unsafe")).length,
        implicitTransport: installed.filter((s) => s.flags.includes("implicit-transport")).length,
        pluginPlaintextSecret: plugins.servers.filter((s) => s.flags.includes("plaintext-secret")).length,
      },
    },
  };
}

/**
 * The registryCandidates lane was removed 2026-07-12 (non-installable discovery
 * rows). The audit still reports the count so the release gate can fail loud if
 * the lane ever reappears in a generated catalog.
 */
function countRegistryCandidates(catalogFile) {
  const rows = Array.isArray(catalogFile.registryCandidates)
    ? catalogFile.registryCandidates
    : [];
  return { total: rows.length };
}

function readPluginRegistry(pluginRegistryPath) {
  if (!pluginRegistryPath || !existsSync(pluginRegistryPath)) return [];
  try {
    const registry = JSON.parse(readFileSync(pluginRegistryPath, "utf-8"));
    return (registry.plugins || [])
      .filter((p) => p?.enabled !== false)
      .map((p) => ({
        name: p.name,
        path: p.path || p.installPath,
      }))
      .filter((p) => p.name && p.path);
  } catch {
    return [];
  }
}

function auditPluginMcpSources({ plugins = [], env, reserved }) {
  const sources = [];
  const exposedOwners = new Map();
  for (const plugin of plugins || []) {
    const mcpPath = join(plugin.path, ".mcp.json");
    const source = {
      plugin: plugin.name,
      path: mcpPath,
      exists: existsSync(mcpPath),
      servers: [],
    };
    if (!source.exists) {
      sources.push(source);
      continue;
    }

    let parsed;
    try {
      parsed = JSON.parse(readFileSync(mcpPath, "utf-8"));
    } catch (e) {
      source.parseError = e.message;
      sources.push(source);
      continue;
    }

    for (const [serverName, raw] of Object.entries(parsed.mcpServers || {})) {
      const { entry, flags } = redactServerEntry(raw);
      const { transport, implicit } = classifyTransport(raw);
      if (implicit) flags.push("implicit-transport");
      const envRefs = extractEnvRefs(raw).filter(
        (ref) => ref !== "${CLAUDE_PLUGIN_ROOT}" && ref !== "$CLAUDE_PLUGIN_ROOT",
      );
      const missingRefs = envRefs.filter((ref) => !env[envNameFromRef(ref)]);
      const skipReasons = [];
      if (raw?.disabled === true) skipReasons.push("disabled");
      if (reserved.has(serverName)) skipReasons.push("reserved-collision");
      if (missingRefs.length > 0) skipReasons.push(`env-refs-missing:${missingRefs.join(",")}`);
      if (skipReasons.length === 0 && exposedOwners.has(serverName)) {
        skipReasons.push(`duplicate-plugin-server:first-owner:${exposedOwners.get(serverName)}`);
      }
      if (skipReasons.length === 0) exposedOwners.set(serverName, plugin.name);
      source.servers.push({
        name: serverName,
        source: "plugin",
        plugin: plugin.name,
        transport,
        authClass: classifyAuth(raw),
        disabled: raw?.disabled === true,
        flags,
        usesEnvRefs: envRefs,
        authState: missingRefs.length ? `env-refs-missing:${missingRefs.join(",")}` : "n/a",
        runtimeState: skipReasons.length > 0 ? "skipped" : "exposed",
        skipReasons,
        persisted: entry,
      });
    }
    sources.push(source);
  }

  const servers = sources.flatMap((s) => s.servers);
  return {
    sources,
    servers,
    counts: {
      plugins: sources.length,
      servers: servers.length,
      exposed: servers.filter((s) => s.runtimeState === "exposed").length,
      skipped: servers.filter((s) => s.runtimeState === "skipped").length,
      byTransport: countBy(servers, (s) => s.transport),
      byAuthClass: countBy(servers, (s) => s.authClass),
      bySkipReason: countSkipReasons(servers),
    },
  };
}

function countBy(items, keyFn) {
  const out = {};
  for (const i of items) out[keyFn(i)] = (out[keyFn(i)] || 0) + 1;
  return out;
}

function countSkipReasons(servers) {
  const out = {};
  for (const s of servers) {
    for (const reason of s.skipReasons || []) {
      const key = reason.startsWith("env-refs-missing:")
        ? "env-refs-missing"
        : reason.startsWith("duplicate-plugin-server:")
          ? "duplicate-plugin-server"
          : reason;
      out[key] = (out[key] || 0) + 1;
    }
  }
  return out;
}
