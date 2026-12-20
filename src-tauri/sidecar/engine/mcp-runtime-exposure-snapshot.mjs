/**
 * Runtime MCP exposure snapshots.
 *
 * These helpers make the Claude/Pi parity contract explicit without requiring
 * both engines to expose MCP through the same mechanism. Claude can be native
 * MCP while Pi can be named-tool flattening, lazy proxy, or deferred OAuth.
 */

export function namespacedMcpToolName(serverName, toolName) {
  return `mcp__${serverName}__${toolName}`;
}

function toolNames(tools) {
  return (Array.isArray(tools) ? tools : [])
    .map((tool) => String(tool?.name || ""))
    .filter(Boolean);
}

function uniqueServerNames(serverNames) {
  return [...new Set((Array.isArray(serverNames) ? serverNames : []).filter(Boolean))];
}

function flattenDefsByServer(defs) {
  const out = new Map();
  for (const def of Array.isArray(defs) ? defs : []) {
    const serverName = def?.serverName;
    if (typeof serverName !== "string" || !serverName) continue;
    const tools = (Array.isArray(def.tools) ? def.tools : [])
      .filter((tool) => tool && typeof tool.name === "string" && tool.name)
      .map((tool) => namespacedMcpToolName(serverName, tool.name));
    out.set(serverName, tools);
  }
  return out;
}

export function buildPiMcpExposureSnapshot({
  serverNames = [],
  tools = [],
  externalMcpToolDefs = [],
  deferredOAuthServers = [],
  engineLimitServers = [],
  externalProxyFallback = false,
  externalFlattenMax = 60,
  proxyInternalMcp,
} = {}) {
  const allToolNames = toolNames(tools);
  const proxyAvailable = allToolNames.includes("mcp");
  const flattened = flattenDefsByServer(externalMcpToolDefs);
  const deferred = new Set(deferredOAuthServers);
  const engineLimited = new Set(engineLimitServers);
  const byServer = {};

  for (const serverName of uniqueServerNames(serverNames)) {
    if (flattened.has(serverName)) {
      byServer[serverName] = {
        exposure: "flattened_named_tools",
        visibleTools: flattened.get(serverName),
        parityLabel: "pass",
      };
      continue;
    }
    if (deferred.has(serverName)) {
      byServer[serverName] = {
        exposure: "deferred",
        visibleTools: [],
        parityLabel: "deferred",
        reason: "oauth_or_auth_required_until_explicit_use",
      };
      continue;
    }
    if (engineLimited.has(serverName)) {
      byServer[serverName] = {
        exposure: "engine_limit",
        visibleTools: [],
        parityLabel: "engine_limit",
        reason: "engine_limit",
      };
      continue;
    }
    if (proxyAvailable && (externalProxyFallback || proxyInternalMcp !== false)) {
      byServer[serverName] = {
        exposure: "equivalent_via_proxy",
        visibleTools: ["mcp"],
        parityLabel: "equivalent_via_proxy",
        reason: externalProxyFallback ? "external_flatten_threshold_exceeded" : "pi_proxy_mode",
      };
      continue;
    }
    byServer[serverName] = {
      exposure: "excluded",
      visibleTools: [],
      parityLabel: "excluded",
    };
  }

  return {
    engine: "pi",
    proxyAvailable,
    externalProxyFallback,
    externalFlattenMax,
    serverCount: uniqueServerNames(serverNames).length,
    flattenedToolCount: [...flattened.values()].reduce((n, names) => n + names.length, 0),
    deferredOAuthServers: [...deferred],
    engineLimitServers: [...engineLimited],
    byServer,
  };
}

export function buildMcpRuntimeParitySnapshot({
  serverNames = [],
  claudeServers = {},
  piExposure = null,
  skipReasons = {},
} = {}) {
  const rows = [];
  for (const serverName of uniqueServerNames(serverNames)) {
    const claudeVisible = Boolean(claudeServers?.[serverName]);
    const pi = piExposure?.byServer?.[serverName] || {
      exposure: "excluded",
      visibleTools: [],
      parityLabel: "excluded",
    };
    const claude = claudeVisible
      ? { exposure: "native_mcp", visibleTools: [`mcp__${serverName}__*`] }
      : { exposure: "excluded", visibleTools: [] };
    const parity =
      claudeVisible && ["flattened_named_tools", "equivalent_via_proxy", "deferred", "engine_limit"].includes(pi.exposure)
        ? pi.parityLabel || "pass"
        : claudeVisible === (pi.exposure !== "excluded")
          ? "pass"
          : "mismatch";
    rows.push({
      server: serverName,
      skipReason: skipReasons[serverName] || null,
      claude,
      pi,
      parity,
    });
  }
  return {
    generatedAt: new Date().toISOString(),
    servers: rows,
    counts: {
      total: rows.length,
      pass: rows.filter((row) => row.parity === "pass").length,
      equivalentViaProxy: rows.filter((row) => row.parity === "equivalent_via_proxy").length,
      deferred: rows.filter((row) => row.parity === "deferred").length,
      engineLimit: rows.filter((row) => row.parity === "engine_limit").length,
      mismatch: rows.filter((row) => row.parity === "mismatch").length,
    },
  };
}
