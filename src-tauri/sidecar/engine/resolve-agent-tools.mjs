/**
 * Shared agent tool resolver for Claude and Pi subagent definitions.
 *
 * Agent configs are authored in Claude-facing names (`Read`, `Bash`, `Task`)
 * plus bare Orion tool names (`knowledge_search`, `query_para`). Pi registers
 * its base coding tools with lowercase names and bridged MCP tools may carry
 * `mcp__server__tool` prefixes. This module centralizes that name matching so
 * engine-specific callers do not drift.
 */

export const CLAUDE_TO_PI_TOOLS = {
  Read: "read",
  Write: "write",
  Edit: "edit",
  Bash: "bash",
  Glob: "find",
  Grep: "grep",
  Agent: "spawn_subagent",
  Task: "spawn_subagent",
  AskUserQuestion: "ask_user_question",
};

function stripMcpPrefix(name) {
  if (!name.includes("__")) return name;
  return name.split("__").pop();
}

function normalizeToolToken(raw) {
  if (raw == null) return "";
  let token = String(raw).trim();
  if (!token) return "";
  token = token.replace(/^[\s,\[\]`"'{}]+|[\s,\[\]`"'{}]+$/g, "");
  token = token.replace(/\(\*\)$/u, "");
  token = token.replace(/\([^)]*\)$/u, "");
  return token.trim();
}

function shouldSkipToolToken(token, { keepSkillRefs = false } = {}) {
  return (
    !token ||
    token === "[]" ||
    token === "-" ||
    (!keepSkillRefs && token.startsWith("skill:")) ||
    token.startsWith("<") ||
    token.endsWith(":")
  );
}

function requestedToolNames(cfg, options = {}) {
  const rawTools = Array.isArray(cfg?.tools) ? cfg.tools : [];
  return rawTools
    .map(normalizeToolToken)
    .filter((token) => !shouldSkipToolToken(token, options));
}

function requestCandidates(token, engine) {
  const baseName = stripMcpPrefix(token);
  const candidates = new Set([token, baseName]);

  if (engine === "pi") {
    const mapped = CLAUDE_TO_PI_TOOLS[token] || CLAUDE_TO_PI_TOOLS[baseName];
    if (mapped) candidates.add(mapped);
    candidates.add(baseName.toLowerCase());
  }

  return candidates;
}

function availableCandidates(name, engine) {
  const baseName = stripMcpPrefix(name);
  const candidates = new Set([name, baseName]);

  if (engine === "pi") {
    candidates.add(baseName.toLowerCase());
  }

  return candidates;
}

function availableName(tool) {
  return typeof tool === "string" ? tool : tool?.name;
}

/**
 * Resolve an agent config's `tools:` declaration against a concrete available
 * tool list. Missing/null `tools:` means unrestricted and returns all available
 * tools. A restrictive list that matches no available tools returns an empty
 * list so callers fail closed.
 *
 * @param {{ slug?: string, name?: string, tools?: unknown[] }|null|undefined} cfg
 * @param {"claude"|"pi"} engine
 * @param {Array<string|{name?: string}>|null|undefined} available
 * @param {{ keepSkillRefs?: boolean, log?: (message: string) => void, logLabel?: string, toolKind?: string }} [options]
 * @returns {{ tools: Array<string|{name?: string}>|null, names: string[], matchedNames: string[], unrestricted: boolean }}
 */
export function resolveAgentTools(cfg, engine, available, options = {}) {
  const hasRestriction = Array.isArray(cfg?.tools);
  if (!hasRestriction) {
    return {
      tools: Array.isArray(available) ? available : null,
      names: [],
      matchedNames: [],
      unrestricted: true,
    };
  }

  const names = requestedToolNames(cfg, options);
  if (!Array.isArray(available)) {
    return {
      tools: null,
      names,
      matchedNames: [],
      unrestricted: false,
    };
  }

  const requested = new Set();
  for (const name of names) {
    for (const candidate of requestCandidates(name, engine)) {
      requested.add(candidate);
    }
  }

  const filtered = available.filter((tool) => {
    const name = availableName(tool);
    if (!name) return false;
    for (const candidate of availableCandidates(String(name), engine)) {
      if (requested.has(candidate)) return true;
    }
    return false;
  });

  if (filtered.length === 0) {
    const slug = cfg?.slug || cfg?.name || "unknown";
    const toolKind = options.toolKind || `${engine} tools`;
    const requestedText =
      names.length > 0 ? `unresolved tool(s): ${names.join(", ")}` : "empty tools list";
    options.log?.(
      `${options.logLabel || "[resolve-agent-tools]"} Agent "${slug}" tools filter matched no ${toolKind} (${requestedText}); disabling ${toolKind} instead of granting the full toolset`,
    );
  }

  return {
    tools: filtered,
    names,
    matchedNames: filtered
      .map((tool) => availableName(tool))
      .filter((name) => typeof name === "string"),
    unrestricted: false,
  };
}
