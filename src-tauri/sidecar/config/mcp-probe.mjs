/**
 * MCP probe framework.
 *
 * Probes are explicit and bounded: no OAuth browser launch, no silent config
 * rewrites, no mass stdio process fan-out unless the caller opts in. Tests
 * inject fake connect/challenge functions so coverage needs no real network or
 * credentials.
 */

import { existsSync, readFileSync } from "fs";
import { join } from "path";

import {
  classifyAuth,
  classifyTransport,
  envNameFromRef,
  extractEnvRefs,
  normalizeServerEntry,
  validateServerEntry,
} from "./mcp-canonical.mjs";
import { expandEnvVars, findDisallowedMcpEnvVars } from "./mcp-loader.mjs";
import { initLoader as initMcpIndexLoader } from "./mcp-index-loader.mjs";
import { persistMcpProbeResult } from "./mcp-probe-store.mjs";
import { ExternalMcpManager } from "../engine/external-mcp-manager.mjs";
import { sanitizeError } from "../engine/mcp-error-sanitize.mjs";

export const MCP_PROBE_STATUS = Object.freeze({
  HEALTHY: "healthy",
  DISABLED: "disabled",
  PROBE_SKIPPED: "probe_skipped",
  INVALID_CONFIG: "invalid_config",
  MISSING_SECRET: "missing_secret",
  AUTH_REQUIRED: "auth_required",
  REGISTERED_CLIENT_REQUIRED: "registered_client_required",
  UNREACHABLE: "unreachable",
  UNSUPPORTED_TRANSPORT: "unsupported_transport",
  BINARY_MISSING: "binary_missing",
  PACKAGE_MISSING: "package_missing",
  ERROR: "error",
});

function result({ name, raw, source, status, reason, authState = null, errorCode = null, tools, probedAt }) {
  const normalized = raw && typeof raw === "object" ? normalizeServerEntry(name, raw, source) : null;
  return {
    slug: name,
    server: name,
    source,
    transport: normalized?.transport ?? "unknown",
    authClass: normalized?.authClass ?? "unknown",
    status,
    healthy: status === MCP_PROBE_STATUS.HEALTHY,
    reason,
    authState,
    errorCode,
    tools,
    toolCount: Array.isArray(tools) ? tools.length : undefined,
    probedAt: probedAt || new Date().toISOString(),
  };
}

function missingEnvRefs(raw, env) {
  return extractEnvRefs(raw)
    .map((ref) => ({ ref, name: envNameFromRef(ref) }))
    .filter(({ name }) => !(name in env));
}

function readSource(filePath, source, { deleteWhenMissing = true } = {}) {
  if (!existsSync(filePath)) return { source, path: filePath, rows: [], errors: [], deleteWhenMissing };
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf-8"));
    const servers = parsed?.mcpServers;
    if (!servers || typeof servers !== "object" || Array.isArray(servers)) {
      return { source, path: filePath, rows: [], errors: [] };
    }
    return {
      source,
      path: filePath,
      rows: Object.entries(servers).map(([name, raw]) => ({ name, raw, source })),
      errors: [],
    };
  } catch (err) {
    return { source, path: filePath, rows: [], errors: [`${source}: ${err?.message ?? err}`] };
  }
}

export function collectMcpProbeTargets({
  appRoot,
  vaultRoot = process.env.ORION_VAULT_ROOT || null,
  devMode = process.env.ORION_DEV === "1",
} = {}) {
  const root = appRoot || process.env.ORION_DIR || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const sources = [readSource(join(root, ".mcp.json"), "app-root")];
  if (devMode) sources.push(readSource(join(root, ".claude", "mcp_config.json"), "app-root-dev"));
  if (vaultRoot) sources.push(readSource(join(vaultRoot, ".mcp.json"), "vault"));

  const effective = new Map();
  for (const source of sources) {
    for (const row of source.rows) effective.set(row.name, row);
  }
  return {
    targets: [...effective.values()],
    sources,
    errors: sources.flatMap((source) => source.errors),
  };
}

export function parseWwwAuthenticate(header) {
  const text = typeof header === "string" ? header : "";
  const match = text.match(/\bresource_metadata\s*=\s*"?([^",\s]+)"?/i);
  return {
    hasBearer: /\bBearer\b/i.test(text),
    resourceMetadataUrl: match?.[1] || null,
  };
}

async function fetchJson(fetchFn, url, options) {
  const resp = await fetchFn(url, options);
  if (!resp || resp.status < 200 || resp.status >= 300) {
    return { ok: false, status: resp?.status ?? 0, json: null, response: resp };
  }
  return { ok: true, status: resp.status, json: await resp.json(), response: resp };
}

function authServerMetadataUrl(issuer) {
  try {
    const url = new URL(issuer);
    return `${url.origin}/.well-known/oauth-authorization-server${url.pathname === "/" ? "" : url.pathname}`;
  } catch {
    return null;
  }
}

export async function detectOAuthDcr({
  url,
  transport,
  fetchFn = globalThis.fetch,
  timeoutMs = 5000,
} = {}) {
  if (typeof fetchFn !== "function") {
    return { ok: false, status: MCP_PROBE_STATUS.UNREACHABLE, reason: "No fetch implementation is available." };
  }
  const signal =
    typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
      ? AbortSignal.timeout(timeoutMs)
      : undefined;
  let resp;
  try {
    resp = await fetchFn(url, {
      method: transport === "sse" ? "GET" : "POST",
      headers: {
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
      },
      body: transport === "sse"
        ? undefined
        : JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2025-06-18",
              capabilities: {},
              clientInfo: { name: "orion-mcp-probe", version: "1.0.0" },
            },
          }),
      signal,
    });
  } catch (err) {
    return {
      ok: false,
      status: MCP_PROBE_STATUS.UNREACHABLE,
      reason: sanitizeError(err) || "OAuth challenge probe failed.",
      errorCode: err?.code || err?.name || "network_error",
    };
  }

  const header = resp.headers?.get?.("www-authenticate") || resp.headers?.get?.("WWW-Authenticate") || "";
  const parsed = parseWwwAuthenticate(header);
  if (resp.status !== 401 || !parsed.hasBearer) {
    return {
      ok: true,
      dcr: false,
      httpStatus: resp.status,
      reason: "OAuth endpoint did not advertise an anonymous-DCR challenge.",
    };
  }
  if (!parsed.resourceMetadataUrl) {
    return {
      ok: true,
      dcr: false,
      httpStatus: resp.status,
      reason: "OAuth challenge did not include protected resource metadata.",
    };
  }

  const resource = await fetchJson(fetchFn, parsed.resourceMetadataUrl, { signal });
  const authServers = Array.isArray(resource.json?.authorization_servers)
    ? resource.json.authorization_servers
    : [];
  for (const issuer of authServers) {
    const metadataUrl = authServerMetadataUrl(issuer);
    if (!metadataUrl) continue;
    const metadata = await fetchJson(fetchFn, metadataUrl, { signal });
    if (typeof metadata.json?.registration_endpoint === "string") {
      return {
        ok: true,
        dcr: true,
        httpStatus: resp.status,
        authorizationServer: issuer,
        registrationEndpoint: metadata.json.registration_endpoint,
      };
    }
  }
  return {
    ok: true,
    dcr: false,
    httpStatus: resp.status,
    reason: "Authorization server metadata has no registration_endpoint.",
  };
}

async function defaultConnectAndListTools(name, raw, { timeoutMs, log }) {
  const disallowed = findDisallowedMcpEnvVars(raw);
  if (disallowed.length > 0) {
    throw new Error(
      `Disallowed env var reference(s) in MCP config for "${name}": ${disallowed.join(", ")}`,
    );
  }
  const expanded = expandEnvVars(raw);
  delete expanded.disabled;
  const manager = new ExternalMcpManager(
    { [name]: expanded },
    {
      log,
      emit: () => {},
      oauthSingleton: null,
      connectTimeoutMs: timeoutMs,
    },
  );
  try {
    const tools = await manager.listTools(name);
    return { tools };
  } finally {
    await manager.closeAll().catch(() => {});
  }
}

export function classifyProbeFailure(err, { authClass = "unknown" } = {}) {
  const message = sanitizeError(err) || String(err?.message ?? err ?? "Probe failed.");
  const code = err?.code || err?.name || "probe_error";
  if (code === "ENOENT" || /command not found|no such file or directory/i.test(message)) {
    return { status: MCP_PROBE_STATUS.BINARY_MISSING, reason: message, errorCode: code };
  }
  if (/cannot find (module|package)|package .*not found|npm ERR! 404|not found in registry/i.test(message)) {
    return { status: MCP_PROBE_STATUS.PACKAGE_MISSING, reason: message, errorCode: code };
  }
  if (err?.name === "UnauthorizedError" || code === "UNAUTHORIZED" || /\b401\b|unauthorized/i.test(message)) {
    return {
      status: authClass === "oauth-dcr" ? MCP_PROBE_STATUS.AUTH_REQUIRED : MCP_PROBE_STATUS.AUTH_REQUIRED,
      reason: message,
      errorCode: code,
    };
  }
  if (/timeout|timed out|ECONNREFUSED|ENOTFOUND|fetch failed|network/i.test(message) || code === "AbortError") {
    return { status: MCP_PROBE_STATUS.UNREACHABLE, reason: message, errorCode: code };
  }
  if (/unsupported transport|missing explicit transport/i.test(message)) {
    return { status: MCP_PROBE_STATUS.UNSUPPORTED_TRANSPORT, reason: message, errorCode: code };
  }
  return { status: MCP_PROBE_STATUS.ERROR, reason: message, errorCode: code };
}

export async function probeMcpServer(name, raw, {
  source = "unknown",
  env = process.env,
  allowStdio = false,
  timeoutMs = Number(process.env.ORION_MCP_PROBE_TIMEOUT_MS) > 0
    ? Number(process.env.ORION_MCP_PROBE_TIMEOUT_MS)
    : 5000,
  connectAndListTools = defaultConnectAndListTools,
  detectOAuth = detectOAuthDcr,
  log = () => {},
} = {}) {
  const probedAt = new Date().toISOString();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return result({
      name,
      raw: null,
      source,
      status: MCP_PROBE_STATUS.INVALID_CONFIG,
      reason: "MCP server entry must be an object.",
      errorCode: "invalid-entry",
      probedAt,
    });
  }
  if (raw.disabled === true) {
    return result({
      name,
      raw,
      source,
      status: MCP_PROBE_STATUS.DISABLED,
      reason: "Server is disabled in .mcp.json.",
      probedAt,
    });
  }

  const validation = validateServerEntry(name, raw);
  if (!validation.ok) {
    return result({
      name,
      raw,
      source,
      status: MCP_PROBE_STATUS.INVALID_CONFIG,
      reason: validation.errors.map((error) => `${error.field}:${error.code}`).join("; "),
      errorCode: validation.errors[0]?.code || "invalid-config",
      probedAt,
    });
  }

  const missing = missingEnvRefs(raw, env).map(({ ref }) => ref);
  if (missing.length > 0) {
    return result({
      name,
      raw,
      source,
      status: MCP_PROBE_STATUS.MISSING_SECRET,
      reason: `Missing required env var reference(s): ${missing.join(", ") || "unknown"}.`,
      authState: "env-refs-missing",
      errorCode: "missing-env",
      probedAt,
    });
  }

  const { transport } = classifyTransport(raw);
  const authClass = classifyAuth(raw);
  if (!["http", "sse", "stdio"].includes(transport)) {
    return result({
      name,
      raw,
      source,
      status: MCP_PROBE_STATUS.UNSUPPORTED_TRANSPORT,
      reason: `Unsupported or unprobed transport: ${transport}.`,
      errorCode: "unsupported-transport",
      probedAt,
    });
  }

  if (transport === "stdio" && !allowStdio) {
    return result({
      name,
      raw,
      source,
      status: MCP_PROBE_STATUS.PROBE_SKIPPED,
      reason: "stdio probe skipped; pass --stdio or probe this server explicitly to spawn local commands.",
      errorCode: "stdio-not-opted-in",
      probedAt,
    });
  }

  if (authClass === "oauth-registered") {
    return result({
      name,
      raw,
      source,
      status: MCP_PROBE_STATUS.AUTH_REQUIRED,
      reason: "Registered OAuth client metadata is present; user authorization tokens are still required before runtime exposure.",
      authState: "oauth-registered-client-configured",
      errorCode: "oauth-token-required",
      probedAt,
    });
  }

  if (authClass === "oauth-dcr") {
    const challenge = await detectOAuth({
      url: raw.url,
      transport,
      timeoutMs,
    });
    if (challenge.status === MCP_PROBE_STATUS.UNREACHABLE) {
      return result({
        name,
        raw,
        source,
        status: MCP_PROBE_STATUS.UNREACHABLE,
        reason: challenge.reason,
        errorCode: challenge.errorCode || "network_error",
        probedAt,
      });
    }
    if (challenge.dcr === true) {
      return result({
        name,
        raw,
        source,
        status: MCP_PROBE_STATUS.AUTH_REQUIRED,
        reason: "OAuth anonymous DCR is available; user authorization is required before tools can be listed.",
        authState: "oauth-dcr-available",
        probedAt,
      });
    }
    return result({
      name,
      raw,
      source,
      status: MCP_PROBE_STATUS.REGISTERED_CLIENT_REQUIRED,
      reason: challenge.reason || "OAuth server does not advertise anonymous Dynamic Client Registration.",
      authState: "oauth-dcr-unavailable",
      errorCode: "registration_endpoint_missing",
      probedAt,
    });
  }

  try {
    const connected = await connectAndListTools(name, raw, { timeoutMs, log });
    const tools = Array.isArray(connected?.tools) ? connected.tools : [];
    return result({
      name,
      raw,
      source,
      status: MCP_PROBE_STATUS.HEALTHY,
      reason: `initialize + tools/list succeeded (${tools.length} tool(s)).`,
      authState: extractEnvRefs(raw).length > 0 ? "env-refs-resolved" : "n/a",
      tools,
      probedAt,
    });
  } catch (err) {
    const failure = classifyProbeFailure(err, { authClass });
    return result({
      name,
      raw,
      source,
      status: failure.status,
      reason: failure.reason,
      errorCode: failure.errorCode,
      authState: failure.status === MCP_PROBE_STATUS.AUTH_REQUIRED ? "auth-required" : null,
      probedAt,
    });
  }
}

export async function probeConfiguredMcpServers({
  appRoot,
  vaultRoot = process.env.ORION_VAULT_ROOT || null,
  dbPath = process.env.ORION_DB_PATH || null,
  devMode = process.env.ORION_DEV === "1",
  env = process.env,
  targetNames = [],
  all = false,
  allowStdio = false,
  timeoutMs,
  connectAndListTools,
  detectOAuth,
  log = () => {},
} = {}) {
  if (dbPath) {
    initMcpIndexLoader({ dbPath, appRoot, vaultRoot, devMode, log });
  }

  const collected = collectMcpProbeTargets({ appRoot, vaultRoot, devMode });
  const byName = new Map(collected.targets.map((target) => [target.name, target]));
  const requested = Array.isArray(targetNames) ? targetNames.filter(Boolean) : [];
  const selected = requested.length > 0
    ? requested.map((name) => byName.get(name) || { name, raw: null, source: "missing" })
    : all
      ? collected.targets
      : [];

  const results = [];
  for (const target of selected) {
    const explicit = requested.includes(target.name);
    const probe = await probeMcpServer(target.name, target.raw, {
      source: target.source,
      env,
      allowStdio: allowStdio || explicit,
      timeoutMs,
      connectAndListTools,
      detectOAuth,
      log,
    });
    results.push(probe);
    if (dbPath) persistMcpProbeResult({ dbPath, result: probe, log });
  }

  return {
    generatedAt: new Date().toISOString(),
    scanned: collected.targets.length,
    probed: results.length,
    errors: collected.errors,
    results,
  };
}
