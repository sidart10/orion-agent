/**
 * Agent Folder Loader (engine-agnostic).
 *
 * Single source of truth for parsing the folder-per-agent layout that
 * unifies built-in and user-created agents (WFS-agent-folder-unification).
 *
 * Each agent lives in its own directory:
 *   <agentsDir>/<slug>/
 *     AGENTS.md      # required - system prompt body
 *     config.yaml    # required - typed config (name, model, tools, ...)
 *     SOUL.md        # optional - persona/voice (top-level only)
 *     MEMORY.md      # optional - static seed memory v1 (top-level only)
 *
 * The loader is consumed by Orion's Pi runtime surfaces:
 *   - Pi engine: feeds AgentDef into pi-agent-loader / pi-subagent-runner
 *   - Chat bootstrap: resolves top-level agent bodies for bound conversations
 *
 * Patterns ported from OpenClaw workspace.ts (~/Desktop/openclaw/src/agents/
 * workspace.ts, 305 LOC). Subset taken (~120 LOC):
 *   - WORKSPACE_FILE constants
 *   - writeFileIfMissing (atomic create-only via 'wx' flag)
 *   - loadWorkspaceBootstrapFiles → readAgentWorkspace
 *   - filterBootstrapFilesForSession (D9 invariant: subagent = AGENTS.md only)
 *
 * Locked decisions honored:
 *   D1: folder-per-agent
 *   D4: vault overrides bundle at query time (not merged)
 *   D7: DB is derived index (this loader doesn't touch DB)
 *   D8: MEMORY.md = static seed only v1
 *   D9: subagent body = AGENTS.md only
 *   D10: per-query rescan, no watcher
 *
 * @module agents/loader
 */

import { readFileSync, existsSync, readdirSync, writeFileSync } from "fs";
import { join, basename } from "path";
import { parse as parseYaml } from "yaml";

// ---------------------------------------------------------------------------
// Filename constants (Orion 4-file workspace, vs OpenClaw's 8-file workspace).
// ---------------------------------------------------------------------------

export const ORION_AGENTS_FILENAME = "AGENTS.md";
export const ORION_SOUL_FILENAME = "SOUL.md";
export const ORION_MEMORY_FILENAME = "MEMORY.md";
export const ORION_CONFIG_FILENAME = "config.yaml";

/** Valid thinking budget levels (mirrors pi-agent-loader). */
const THINKING_LEVELS = new Set(["off", "minimal", "low", "medium", "high", "xhigh"]);

/** Valid agent visibility values (chat picker / subagent dispatch surfaces). */
const VISIBILITY_LEVELS = new Set(["chat", "subagent", "both"]);

/**
 * Valid agent type values (TASK-001). First-class + orthogonal to visibility:
 *   persona = a NAMED specialist you talk to (full SOUL+MEMORY) AND that Orion
 *             can dispatch as a subagent (D9 strips soul → AGENTS.md capability).
 *   utility = an unnamed invoked helper (no SOUL).
 */
const AGENT_TYPE = new Set(["persona", "utility"]);

// ---------------------------------------------------------------------------
// Internal helpers.
// ---------------------------------------------------------------------------

function safeReadText(filePath) {
  try {
    return readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function asTrimmedString(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asStringArray(raw) {
  if (raw === undefined || raw === null) return null;
  if (Array.isArray(raw)) {
    const arr = raw.map((s) => String(s).trim()).filter(Boolean);
    return arr.length > 0 ? arr : null;
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function asBoolean(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === "boolean") return raw;
  const val = String(raw).trim().toLowerCase();
  if (val === "true") return true;
  if (val === "false") return false;
  return null;
}

function asInteger(raw) {
  if (raw === undefined || raw === null) return null;
  const num = parseInt(String(raw), 10);
  return Number.isNaN(num) ? null : num;
}

function asThinking(raw) {
  if (raw === undefined || raw === null) return null;
  const val = String(raw).trim().toLowerCase();
  return THINKING_LEVELS.has(val) ? val : null;
}

function asVisibility(raw) {
  if (raw === undefined || raw === null) return null;
  const val = String(raw).trim().toLowerCase();
  return VISIBILITY_LEVELS.has(val) ? val : null;
}

function asAgentType(raw) {
  if (raw === undefined || raw === null) return null;
  const val = String(raw).trim().toLowerCase();
  return AGENT_TYPE.has(val) ? val : null;
}

// ---------------------------------------------------------------------------
// Atomic create-only write (port from OpenClaw workspace.ts:78-90).
// ---------------------------------------------------------------------------

/**
 * Write `content` to `filePath` only if the file does not already exist.
 * Uses the 'wx' flag so concurrent writers and existing user edits cannot be
 * silently clobbered. Returns true when the file was created, false when it
 * already existed.
 *
 * @param {string} filePath
 * @param {string} content
 * @returns {boolean} true if written, false if already existed
 */
export function writeFileIfMissing(filePath, content) {
  try {
    writeFileSync(filePath, content, { encoding: "utf8", flag: "wx" });
    return true;
  } catch (err) {
    if (err && err.code === "EEXIST") return false;
    throw err;
  }
}

// ---------------------------------------------------------------------------
// config.yaml parsing.
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} AgentConfig
 * @property {string} name
 * @property {string} description
 * @property {string|null} avatarEmoji
 * @property {string|null} provider
 * @property {string|null} model
 * @property {string[]|null} tools - null means "all available tools"
 * @property {string|null} color
 * @property {string|null} thinking
 * @property {string[]|null} fallbackModels
 * @property {string|null} output
 * @property {string[]|null} defaultReads
 * @property {boolean|null} defaultProgress
 * @property {number|null} maxSubagentDepth
 * @property {'chat'|'subagent'|'both'|null} visibility - null means "let the resolver default it"
 * @property {'persona'|'utility'|null} type - persona (talked-to + dispatchable) vs utility (invoked); null = unset (TASK-001)
 * @property {string|null} vibe - one-line tone descriptor (seeds SOUL voice + UI subtitle)
 * @property {string|null} role - title, e.g. 'Creative Director'
 * @property {string|null} born - lineage date
 * @property {string|null} version - semver, persona evolution
 * @property {string[]|null} connectors - MCP connectors/credentials the agent requires (provisioning)
 * @property {string|null} home - the agent's PARA bundle path (its project/resources home)
 */

/**
 * Parse `config.yaml` for one agent.
 *
 * Required: `name`, `description`. Returns null if either is missing or the
 * file is unreadable / malformed YAML. All other fields are optional.
 *
 * @param {string} configPath - Absolute path to config.yaml
 * @returns {AgentConfig|null}
 */
export function parseConfigYaml(configPath) {
  const text = safeReadText(configPath);
  if (text == null) return null;

  let data;
  try {
    data = parseYaml(text);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;

  const name = asTrimmedString(data.name);
  const description = asTrimmedString(data.description);
  if (!name || !description) return null;

  return {
    name,
    description,
    avatarEmoji: asTrimmedString(data.avatar_emoji ?? data.avatarEmoji),
    provider: asTrimmedString(data.provider),
    model: asTrimmedString(data.model),
    tools: asStringArray(data.tools),
    color: asTrimmedString(data.color),
    thinking: asThinking(data.thinking),
    fallbackModels: asStringArray(data.fallback_models ?? data.fallbackModels),
    output: asTrimmedString(data.output),
    defaultReads: asStringArray(data.default_reads ?? data.defaultReads),
    defaultProgress: asBoolean(data.default_progress ?? data.defaultProgress),
    maxSubagentDepth: asInteger(data.max_subagent_depth ?? data.maxSubagentDepth),
    visibility: asVisibility(data.visibility),
    // TASK-001 — type/identity/lineage/provisioning. All single-word keys, so
    // no snake/camel fallback is needed. Additive + back-compat (absent ⇒ null).
    type: asAgentType(data.type),
    vibe: asTrimmedString(data.vibe),
    role: asTrimmedString(data.role),
    born: asTrimmedString(data.born),
    version: asTrimmedString(data.version),
    connectors: asStringArray(data.connectors),
    home: asTrimmedString(data.home),
  };
}

// ---------------------------------------------------------------------------
// Single-agent workspace read (port of OpenClaw loadWorkspaceBootstrapFiles).
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} AgentWorkspace
 * @property {string} slug - Folder name (basename of dir)
 * @property {string} dir - Absolute path to the agent's folder
 * @property {AgentConfig} config - Parsed config.yaml
 * @property {string} agents - Content of AGENTS.md
 * @property {string|null} soul - Content of SOUL.md or null
 * @property {string|null} memory - Content of MEMORY.md or null
 */

/**
 * Read all four workspace files from an agent directory.
 *
 * Returns null if AGENTS.md or config.yaml is missing or config.yaml is
 * malformed — i.e. the directory is not a valid agent workspace. SOUL.md
 * and MEMORY.md are optional and reported as null when absent.
 *
 * @param {string} dir - Absolute path to an agent folder
 * @returns {AgentWorkspace|null}
 */
export function readAgentWorkspace(dir) {
  if (!dir || typeof dir !== "string") return null;
  if (!existsSync(dir)) return null;

  const agentsPath = join(dir, ORION_AGENTS_FILENAME);
  const configPath = join(dir, ORION_CONFIG_FILENAME);
  const soulPath = join(dir, ORION_SOUL_FILENAME);
  const memoryPath = join(dir, ORION_MEMORY_FILENAME);

  const agents = safeReadText(agentsPath);
  if (agents == null) return null;

  const config = parseConfigYaml(configPath);
  if (config == null) return null;

  // TASK-002: a utility agent has NO soul — the soul's PRESENCE is the
  // persona/utility signal. Strip soul at the read boundary (force null) so
  // every downstream consumer (assembleAgentBody, bootstrap files, top-level
  // body) stays consistent. Warn if a SOUL.md was authored on a utility by
  // mistake so the mislabel surfaces.
  let soul = safeReadText(soulPath);
  if (config.type === "utility" && soul != null) {
    console.warn(
      `[agents] "${basename(dir)}" is type:utility but has a SOUL.md — ignoring it (utility agents have no soul).`,
    );
    soul = null;
  }

  return {
    slug: basename(dir),
    dir,
    config,
    agents,
    soul,
    memory: safeReadText(memoryPath),
  };
}

// ---------------------------------------------------------------------------
// Body assembly (D9 invariant — subagent dispatch drops SOUL+MEMORY).
// ---------------------------------------------------------------------------

/**
 * Assemble the bootstrap body sent to the model from a workspace.
 *
 * D9: when isSubagent=true, only AGENTS.md is included (SOUL+MEMORY would
 * pollute a delegated helper's context). When isSubagent=false, SOUL is
 * appended under "## Voice" and MEMORY is appended under "## Memory" if
 * they are present.
 *
 * TASK-002 belt-and-braces: a utility agent (parts.config.type === 'utility')
 * NEVER contributes SOUL, even if a workspace was constructed with a stray
 * soul outside readAgentWorkspace (whose load-time guard already strips it).
 *
 * @param {Pick<AgentWorkspace, 'agents'|'soul'|'memory'|'config'>} parts
 * @param {{ isSubagent?: boolean }} [opts]
 * @returns {string}
 */
export function assembleAgentBody(parts, opts = {}) {
  const isSubagent = Boolean(opts.isSubagent);
  const agentsBody = (parts && typeof parts.agents === "string") ? parts.agents : "";

  if (isSubagent) {
    return agentsBody;
  }

  const isUtility = parts?.config?.type === "utility";

  const sections = [agentsBody];
  if (!isUtility && parts?.soul && parts.soul.trim()) {
    sections.push(`## Voice\n\n${parts.soul.trim()}`);
  }
  if (parts?.memory && parts.memory.trim()) {
    sections.push(`## Memory\n\n${parts.memory.trim()}`);
  }
  return sections.join("\n\n");
}

// ---------------------------------------------------------------------------
// Bootstrap-file representation + filter (closer port of OpenClaw API surface
// to satisfy D9 + IMPL-002 contracts. Keeps OpenClaw-shaped consumers happy).
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} BootstrapFile
 * @property {string} name - One of ORION_*_FILENAME
 * @property {string} path - Absolute path on disk
 * @property {string|undefined} content - File contents when present
 * @property {boolean} missing - True when the file was absent
 */

/** Allowlist of files included for subagent dispatch (D9). */
const SUBAGENT_BOOTSTRAP_ALLOWLIST = new Set([ORION_AGENTS_FILENAME]);

/**
 * Filter a bootstrap file list for a session.
 *
 * Mirrors OpenClaw's filterBootstrapFilesForSession (workspace.ts:295-305) but
 * keyed on a boolean isSubagent flag rather than a session-key parser since
 * Orion does not use the same session-key convention.
 *
 * @param {BootstrapFile[]} files
 * @param {boolean} isSubagent
 * @returns {BootstrapFile[]}
 */
export function filterBootstrapFilesForSession(files, isSubagent) {
  if (!Array.isArray(files)) return [];
  if (!isSubagent) return files;
  return files.filter((file) => SUBAGENT_BOOTSTRAP_ALLOWLIST.has(file.name));
}

/**
 * Convert an AgentWorkspace into the OpenClaw-shaped bootstrap-file array.
 * Useful for IMPL-002 callers that prefer the file-array shape.
 *
 * @param {AgentWorkspace} workspace
 * @returns {BootstrapFile[]}
 */
export function workspaceToBootstrapFiles(workspace) {
  if (!workspace) return [];
  const out = [
    {
      name: ORION_AGENTS_FILENAME,
      path: join(workspace.dir, ORION_AGENTS_FILENAME),
      content: workspace.agents,
      missing: false,
    },
  ];
  out.push({
    name: ORION_SOUL_FILENAME,
    path: join(workspace.dir, ORION_SOUL_FILENAME),
    content: workspace.soul ?? undefined,
    missing: workspace.soul == null,
  });
  out.push({
    name: ORION_MEMORY_FILENAME,
    path: join(workspace.dir, ORION_MEMORY_FILENAME),
    content: workspace.memory ?? undefined,
    missing: workspace.memory == null,
  });
  return out;
}

// ---------------------------------------------------------------------------
// Directory scan.
// ---------------------------------------------------------------------------

/**
 * Scan an agents directory for valid agent folders.
 *
 * Returns the AgentWorkspace for every subdirectory whose AGENTS.md +
 * config.yaml are both readable. Subdirectories missing either file are
 * silently skipped — they are not yet valid workspaces.
 *
 * Per D10 (no file watcher v1), callers re-invoke this on every query.
 *
 * @param {string} dir - Absolute path to an agents/ directory
 * @returns {AgentWorkspace[]}
 */
export function scanAgentDir(dir) {
  if (!dir || typeof dir !== "string") return [];
  // Missing directory is a normal state (fresh install, no vault yet) — return [].
  if (!existsSync(dir)) return [];

  // Real readdir failures (EACCES, EIO, EPERM, EMFILE, ...) are NOT a normal
  // state — the directory exists but cannot be enumerated. Throwing surfaces
  // the failure to initLoader's outer try/catch so the reconcile aborts
  // BEFORE the unconditional DELETE-for-missing-slugs phase. Without this,
  // a transient read error would wipe every agent row from the DB and trigger
  // a user-visible "all agents disappeared" flicker until the next successful
  // boot.
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    throw new Error(
      `scanAgentDir: failed to read ${dir}: ${err?.message ?? err}`,
    );
  }

  const out = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const ws = readAgentWorkspace(join(dir, entry.name));
    if (ws) out.push(ws);
  }
  out.sort((a, b) => a.slug.localeCompare(b.slug));
  return out;
}

// ---------------------------------------------------------------------------
// Single-slug resolution (D4: vault wins over bundle).
// ---------------------------------------------------------------------------

/**
 * Walk `dirs` in order and return the first directory that contains a valid
 * agent workspace for `slug`. Validity = AGENTS.md present (config check is
 * done by readAgentWorkspace at load time).
 *
 * Caller passes [<vault>/agents, prompts/agents] for D4 vault-overrides-bundle
 * resolution. Returns null when no layer has the slug.
 *
 * @param {string} slug
 * @param {string[]} dirs - Ordered list, first match wins
 * @returns {string|null} The matching directory's absolute path, or null.
 */
export function resolveAgentDir(slug, dirs) {
  if (!slug || typeof slug !== "string") return null;
  if (!Array.isArray(dirs)) return null;
  // Reject path-traversal-shaped slugs.
  if (slug.includes("/") || slug.includes("\\") || slug.includes("..") || basename(slug) !== slug) {
    return null;
  }
  for (const dir of dirs) {
    if (!dir || typeof dir !== "string") continue;
    const candidate = join(dir, slug);
    if (existsSync(join(candidate, ORION_AGENTS_FILENAME))) {
      return candidate;
    }
  }
  return null;
}

/**
 * Load a single agent by slug, walking `dirs` in order. Returns the first
 * fully-readable AgentWorkspace, tagged with `sourceLayer` taken from
 * `layerLabels[i]` (defaults to the directory itself).
 *
 * @param {string} slug
 * @param {string[]} dirs - Ordered list (vault first, then bundle)
 * @param {string[]} [layerLabels] - Parallel array of layer names ('vault'/'builtin')
 * @returns {(AgentWorkspace & {sourceLayer: string})|null}
 */
export function loadAgent(slug, dirs, layerLabels) {
  if (!slug || typeof slug !== "string") return null;
  if (!Array.isArray(dirs)) return null;
  if (slug.includes("/") || slug.includes("\\") || slug.includes("..") || basename(slug) !== slug) {
    return null;
  }
  for (let i = 0; i < dirs.length; i++) {
    const dir = dirs[i];
    if (!dir || typeof dir !== "string") continue;
    const candidate = join(dir, slug);
    const ws = readAgentWorkspace(candidate);
    if (ws) {
      const sourceLayer = (layerLabels && layerLabels[i]) || dir;
      return { ...ws, sourceLayer };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Layered resolution (D4: vault overrides bundle, no merge).
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} LayeredResolution
 * @property {Map<string, AgentWorkspace & {sourceLayer: string}>} bySlug
 * @property {Array<AgentWorkspace & {sourceLayer: string}>} list
 */

/**
 * Build a slug→AgentWorkspace catalog from a built-in dir, an optional plugin
 * layer, and an optional vault dir.
 *
 * Precedence (DESIGN-T3 D3): builtin → plugin → vault, where a later layer
 * REPLACES an earlier one for the same slug. So vault overrides plugin
 * overrides builtin. With D1 namespacing (plugin agent slugs are
 * `<pluginId>__<slug>`), a plugin slug rarely collides with a builtin/vault
 * slug; D3 governs only the (rare) exact-match path.
 *
 * D4 invariant: a higher layer overrides a lower one ENTIRELY (not merged) —
 * the whole AgentWorkspace is replaced; we never mix files across layers.
 *
 * `pluginDir` is the reconcile-materialized staging dir (one dir containing
 * namespaced folder workspaces — see plugins/pi-contributions.mjs). A missing
 * dir is tolerated (scanAgentDir returns []).
 *
 * @param {{builtinDir?: string, pluginDir?: string|null, vaultDir?: string|null}} params
 * @returns {LayeredResolution}
 */
export function resolveAgentLayered(params = {}) {
  const bySlug = new Map();

  if (params.builtinDir) {
    for (const ws of scanAgentDir(params.builtinDir)) {
      bySlug.set(ws.slug, { ...ws, sourceLayer: "builtin" });
    }
  }

  // Plugin layer (D3): scanned between builtin and vault so vault still wins.
  if (params.pluginDir) {
    for (const ws of scanAgentDir(params.pluginDir)) {
      bySlug.set(ws.slug, { ...ws, sourceLayer: "plugin" });
    }
  }

  if (params.vaultDir) {
    for (const ws of scanAgentDir(params.vaultDir)) {
      bySlug.set(ws.slug, { ...ws, sourceLayer: "vault" });
    }
  }

  const list = Array.from(bySlug.values()).sort((a, b) => a.slug.localeCompare(b.slug));
  return { bySlug, list };
}

// ---------------------------------------------------------------------------
// VAL-A5: Top-level agent body resolution (shared between chat bootstrap + Pi loader).
// ---------------------------------------------------------------------------

/**
 * Resolve the FULL top-level agent body (AGENTS + SOUL + MEMORY) for a slug.
 *
 * This is the single source of truth used by Orion's top-level chat bootstrap
 * in handler.mjs when the user binds a conversation to a specific agent
 * (options.agentSlug). It uses assembleAgentBody({isSubagent:false}) so
 * SOUL.md and MEMORY.md are appended under "## Voice" and "## Memory"
 * — the full identity the agent has when the user is talking to it
 * directly, NOT when it is dispatched as a subagent helper (D9).
 *
 * Returns null when the slug does not resolve in either the bundle or
 * vault layer (caller falls back to the default system prompt and logs).
 *
 * Token-cost note (VAL-A5 E2 measurement): bundled agents currently ship
 * with no SOUL.md or MEMORY.md, so the body is just AGENTS.md (which is
 * already counted as the agent's system prompt elsewhere). User-created
 * vault agents may add SOUL+MEMORY content; size is reported by callers
 * via `soulMemoryTokens`.
 *
 * @param {string} slug - The agent slug to resolve.
 * @param {{builtinDir?: string, pluginDir?: string|null, vaultDir?: string|null}} opts
 * @returns {{body: string, soulMemoryTokens: number, sourceLayer: string, slug: string}|null}
 */
export function resolveTopLevelAgentBody(slug, opts = {}) {
  if (!slug || typeof slug !== "string") return null;

  const { bySlug } = resolveAgentLayered({
    builtinDir: opts.builtinDir,
    pluginDir: opts.pluginDir,
    vaultDir: opts.vaultDir,
  });

  const ws = bySlug.get(slug);
  if (!ws) return null;

  // D9 inverse: isSubagent:false → full AGENTS+SOUL+MEMORY body. This is
  // the top-level chat path that keeps persona voice/seed memory intact.
  const body = assembleAgentBody(ws, { isSubagent: false });

  // Rough token estimate for SOUL+MEMORY portions only (AGENTS.md is the
  // base prompt and is already accounted for elsewhere). Chars/4 is the
  // standard cheap heuristic; precise tokenization isn't needed for the
  // observability surface this powers.
  const soulChars = ws.soul ? ws.soul.length : 0;
  const memoryChars = ws.memory ? ws.memory.length : 0;
  const soulMemoryTokens = Math.ceil((soulChars + memoryChars) / 4);

  return {
    body,
    soulMemoryTokens,
    sourceLayer: ws.sourceLayer || "unknown",
    slug: ws.slug,
  };
}
