/**
 * Prompt Loader — reads .md prompt files, parses frontmatter, interpolates variables
 * Part of Epic A5.X: System Reminder Infrastructure
 *
 * Replaces the hardcoded 248-line system prompt in langfuse-helpers.mjs with
 * external .md files that can be edited without touching JavaScript.
 *
 * Format (matching Claude Code's convention):
 *   <!--
 *   name: 'System: Identity'
 *   description: Orion Agent core identity
 *   variables: [VAR1, VAR2]
 *   -->
 *   Template body with ${VAR1} interpolation.
 */

import { readFileSync, readdirSync, statSync } from "fs";
import { join, extname } from "path";
import { replaceVaultPaths } from "../lib/paths.mjs";

// ---------------------------------------------------------------------------
// Cache
// ---------------------------------------------------------------------------

const cache = new Map();
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

function getCached(key) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.timestamp > CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  return entry.content;
}

function setCache(key, content) {
  cache.set(key, { content, timestamp: Date.now() });
}

/** Clear all cached entries (for testing) */
export function clearCache() {
  cache.clear();
}

// ---------------------------------------------------------------------------
// Frontmatter Parser
// ---------------------------------------------------------------------------

/**
 * Parse HTML-comment frontmatter from a prompt file.
 *
 * @param {string} content - Raw file content
 * @returns {{ meta: { name: string, description: string, variables: string[] }, body: string }}
 */
export function parseFrontmatter(content) {
  const meta = {
    name: "",
    description: "",
    variables: [],
    trigger: "",
    layer: "",
    engines: [],
    scope: "",
  };

  // Match <!-- ... --> block at start of file
  const fmMatch = content.match(/^<!--\s*\n([\s\S]*?)\n-->/);
  if (!fmMatch) {
    return { meta, body: content.trim() };
  }

  const fmBlock = fmMatch[1];
  const body = content.slice(fmMatch[0].length).trim();

  // Parse simple YAML-like key: value lines
  for (const line of fmBlock.split("\n")) {
    const trimmed = line.trim();

    const nameMatch = trimmed.match(/^name:\s*['"]?(.+?)['"]?\s*$/);
    if (nameMatch) {
      meta.name = nameMatch[1];
      continue;
    }

    const descMatch = trimmed.match(/^description:\s*(.+)$/);
    if (descMatch) {
      meta.description = descMatch[1].trim();
      continue;
    }

    const triggerMatch = trimmed.match(/^trigger:\s*(.+)$/);
    if (triggerMatch) {
      meta.trigger = triggerMatch[1].trim();
      continue;
    }

    // layer: identity | tools — the identity-vs-system-tools partition (5.1).
    // `identity` files swap out when a specialist agent is bound; `tools` files
    // are harness-level and survive on every agent (anti-leak, capability docs).
    const layerMatch = trimmed.match(/^layer:\s*(\w+)\s*$/);
    if (layerMatch) {
      meta.layer = layerMatch[1].toLowerCase();
      continue;
    }

    // engines: comma-separated list (e.g. "claude,pi" or "claude"). This is the
    // per-engine filter (replaces the old PI_SKIPPED_SYSTEM_FILES Set, 5.1c). An
    // ABSENT header (empty array) means the file loads on BOTH engines.
    const enginesMatch = trimmed.match(/^engines:\s*(.+)$/);
    if (enginesMatch) {
      meta.engines = enginesMatch[1]
        .split(",")
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean);
      continue;
    }

    // scope: floor — marks the security FLOOR (white-label / anti-leak) that
    // travels into delegated SUBAGENT prompts, not just top-level / agent-bind
    // contexts (5.1e). Selected by loadGuardrails(). Only 00-guardrails.md
    // carries it today; extensible if more floor docs appear.
    const scopeMatch = trimmed.match(/^scope:\s*(\w+)\s*$/);
    if (scopeMatch) {
      meta.scope = scopeMatch[1].toLowerCase();
      continue;
    }

    // variables as YAML list: "  - VAR_NAME"
    const varListMatch = trimmed.match(/^-\s+(\w+)$/);
    if (varListMatch) {
      meta.variables.push(varListMatch[1]);
      continue;
    }

    // variables as inline array: "variables: [A, B, C]"
    const varInlineMatch = trimmed.match(/^variables:\s*\[([^\]]+)\]/);
    if (varInlineMatch) {
      meta.variables = varInlineMatch[1].split(",").map((v) => v.trim());
      continue;
    }
  }

  return { meta, body };
}

// ---------------------------------------------------------------------------
// Interpolation
// ---------------------------------------------------------------------------

/**
 * Simple ${KEY} → value replacement. No eval, no expressions.
 *
 * @param {string} body - Template body with ${KEY} placeholders
 * @param {Record<string, string>} vars - Key-value map
 * @returns {string} Interpolated string
 */
export function interpolate(body, vars) {
  let result = body;
  for (const [key, value] of Object.entries(vars)) {
    // Replace all occurrences of ${KEY}
    result = result.replaceAll("${" + key + "}", String(value));
  }
  return result;
}

// ---------------------------------------------------------------------------
// Fallback
// ---------------------------------------------------------------------------

const FALLBACK_PROMPT = `You are Orion Agent, a local-first AI second brain for personal productivity.

# PARA Filesystem Guide

You have access to the user's PARA-based file system at \`~/Orion/\`.

| Directory | Path | Purpose |
|-----------|------|---------|
| **Projects** | \`~/Orion/Projects/\` | Active projects with deadlines |
| **Areas** | \`~/Orion/Areas/\` | Ongoing responsibilities |
| **Resources** | \`~/Orion/Resources/\` | Reference material |
| **Archive** | \`~/Orion/Archive/\` | Completed or inactive items |
| **Inbox** | \`~/Orion/Inbox/\` | Capture point for unsorted items |

Use **Write** to create files, **Edit** to update, **Read** to view, **Glob** to find, **Grep** to search.

## Large File Handling

When reading files, the Read tool returns up to 2000 lines by default. Use offset and limit parameters to paginate. Prefer Grep over reading entire files.

## Asking Clarifying Questions

When you need clarification, use the **AskUserQuestion** tool for structured responses with clickable options.`;

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * True when a file's parsed `engines:` frontmatter permits the requested engine.
 * Replaces the old PI_SKIPPED_SYSTEM_FILES filename Set (5.1c): the per-engine
 * exclusion now lives in each file's `engines:` header (e.g. `08-tools.md` is
 * `engines: claude` because it documents Claude-SDK `mcp__server__tool` names Pi
 * cannot call). A file with NO `engines:` header (empty array) loads on BOTH
 * engines. When `engine` is undefined (caller wants the whole surface), always
 * true.
 *
 * This is ORTHOGONAL to `meta.layer` (identity vs tools): `engines` decides
 * which engine may see the file; `layer` decides whether it survives an
 * agent-bind swap.
 *
 * @param {{ engines: string[] }} meta - parsed frontmatter
 * @param {'pi'|'claude'} [engine] - requested engine (undefined = include all)
 * @returns {boolean}
 */
function engineAllows(meta, engine) {
  if (!engine) return true;
  if (!meta.engines || meta.engines.length === 0) return true;
  return meta.engines.includes(engine);
}

/**
 * Load all system prompt parts from prompts/system/*.md, sorted alphabetically.
 * Strips frontmatter, concatenates bodies with double newline.
 * Returns FALLBACK_PROMPT if directory is missing or empty.
 *
 * @param {string} promptsDir - Path to the prompts/ directory
 * @param {object} [options]
 * @param {'pi'|'claude'} [options.engine] - When given, skips files whose
 *   `engines:` frontmatter excludes this engine (e.g. `08-tools.md` is
 *   `engines: claude` so it is dropped for Pi). Default/unset = include all.
 * @returns {string} Concatenated prompt body
 */
export function loadSystemPromptParts(promptsDir, options = {}) {
  const engine = options.engine;
  const cacheKey = `system:${promptsDir}:${engine || "all"}`;
  const cached = getCached(cacheKey);
  if (cached !== null) return cached;

  const systemDir = join(promptsDir, "system");

  let files;
  try {
    files = readdirSync(systemDir)
      .filter((f) => extname(f) === ".md")
      .sort();
  } catch {
    // Directory missing — return fallback
    const fallback = replaceVaultPaths(FALLBACK_PROMPT);
    setCache(cacheKey, fallback);
    return fallback;
  }

  const parts = [];
  for (const file of files) {
    try {
      const content = readFileSync(join(systemDir, file), "utf-8");
      const { meta, body } = parseFrontmatter(content);
      if (!engineAllows(meta, engine)) continue;
      if (body) parts.push(replaceVaultPaths(body));
    } catch {
      // Skip unreadable files
    }
  }

  const result =
    parts.length > 0 ? parts.join("\n\n") : replaceVaultPaths(FALLBACK_PROMPT);
  setCache(cacheKey, result);
  return result;
}

/**
 * Load the SYSTEM-TOOLS (harness) layer — every `prompts/system/*.md` whose
 * frontmatter is `layer: tools`. This is the layer that SURVIVES an agent-bind
 * swap: the Claude-SDK tool inventory (`08-tools.md`), tool-discovery,
 * memory/recall, PARA context, the memory graph, AND the white-label / anti-leak
 * guardrails (`00-guardrails.md`). It is the complement of `loadOrionIdentity`
 * (`layer: identity`): together they cover every file `loadSystemPromptParts`
 * emits for a given engine, with no overlap.
 *
 * Used by getToolsOnlySystemPrompt (langfuse-helpers.mjs) to build the base
 * `append` when the user binds the conversation to a specific agent: the Orion
 * persona/identity is dropped (the agent's body becomes the identity), but the
 * harness surface — tool machinery AND anti-leak protection — MUST survive.
 * (5.1: fixes the live bug where a bound specialist dropped all anti-leak.)
 *
 * @param {string} promptsDir - Path to the prompts/ directory
 * @param {object} [options]
 * @param {'pi'|'claude'} [options.engine] - drops files excluded by `engines:`
 *   (Pi gets the harness layer MINUS `08-tools.md`; Pi documents its own tool
 *   surface at runtime via pi-system-prompt.mjs). Default/unset = include all.
 * @returns {string} Concatenated tools-layer body (empty string if none present)
 */
export function loadToolsDoc(promptsDir, options = {}) {
  const engine = options.engine;
  const cacheKey = `tools-doc:${promptsDir}:${engine || "all"}`;
  const cached = getCached(cacheKey);
  if (cached !== null) return cached;

  const systemDir = join(promptsDir, "system");

  let files;
  try {
    files = readdirSync(systemDir)
      .filter((f) => extname(f) === ".md")
      .sort();
  } catch {
    setCache(cacheKey, "");
    return "";
  }

  const parts = [];
  for (const file of files) {
    try {
      const content = readFileSync(join(systemDir, file), "utf-8");
      const { meta, body } = parseFrontmatter(content);
      if (meta.layer !== "tools") continue;
      if (!engineAllows(meta, engine)) continue;
      if (body) parts.push(replaceVaultPaths(body));
    } catch {
      // Skip unreadable files
    }
  }

  const result = parts.join("\n\n");
  setCache(cacheKey, result);
  return result;
}

/**
 * Load the IDENTITY layer — every `prompts/system/*.md` whose frontmatter is
 * `layer: identity` (Orion persona/voice: thesis, default-stance, persona,
 * output-discipline, and the self-identity half of `00-identity.md`). This is
 * the layer that is DROPPED when a specialist agent is bound (the agent body
 * becomes the operative identity). Inverse selection of `loadToolsDoc`
 * (`layer: tools`): together they cover every file `loadSystemPromptParts`
 * emits for a given engine, with no overlap.
 *
 * NOTE: identity-only — it does NOT include the tools/harness layer. The full
 * default (loadFullSystemPrompt) is identity + tools; loadOrionIdentity is the
 * "drop the harness" complement. The Pi engine (run-pi-engine / autopilot /
 * cron) loads this as the swappable persona and `loadToolsDoc(...,{engine:'pi'})`
 * as the always-on harness, passing both to buildOrionSystemPrompt (5.1).
 *
 * @param {string} promptsDir - Path to the prompts/ directory
 * @param {object} [options]
 * @param {'pi'|'claude'} [options.engine] - drops files excluded by `engines:`.
 * @returns {string} Concatenated identity body (FALLBACK_PROMPT if dir missing)
 */
export function loadOrionIdentity(promptsDir, options = {}) {
  const engine = options.engine;
  const cacheKey = `identity:${promptsDir}:${engine || "all"}`;
  const cached = getCached(cacheKey);
  if (cached !== null) return cached;

  const systemDir = join(promptsDir, "system");

  let files;
  try {
    files = readdirSync(systemDir)
      .filter((f) => extname(f) === ".md")
      .sort();
  } catch {
    const fallback = replaceVaultPaths(FALLBACK_PROMPT);
    setCache(cacheKey, fallback);
    return fallback;
  }

  const parts = [];
  for (const file of files) {
    try {
      const content = readFileSync(join(systemDir, file), "utf-8");
      const { meta, body } = parseFrontmatter(content);
      if (meta.layer !== "identity") continue;
      if (!engineAllows(meta, engine)) continue;
      if (body) parts.push(replaceVaultPaths(body));
    } catch {
      // Skip unreadable files
    }
  }

  const result =
    parts.length > 0 ? parts.join("\n\n") : replaceVaultPaths(FALLBACK_PROMPT);
  setCache(cacheKey, result);
  return result;
}

/**
 * Load the SECURITY FLOOR — every `prompts/system/*.md` whose frontmatter is
 * `scope: floor` (today only `00-guardrails.md`: white-label / adversarial-probe
 * / anti-leak). This is the SUBSET of the tools layer that travels into
 * DELEGATED SUBAGENT prompts (5.1e): a dispatched helper's output is
 * user-visible (SubAgentPanel), so the anti-leak protection must hold there too,
 * but the helper does NOT need the full capability docs (its AGENTS.md scopes
 * its tools). Header-driven (NOT a hardcoded filename) so it stays consistent
 * with the layer/engines partition.
 *
 * @param {string} promptsDir - Path to the prompts/ directory
 * @param {object} [options]
 * @param {'pi'|'claude'} [options.engine] - drops files excluded by `engines:`.
 * @returns {string} Concatenated floor body (empty string if none present)
 */
export function loadGuardrails(promptsDir, options = {}) {
  const engine = options.engine;
  const cacheKey = `guardrails:${promptsDir}:${engine || "all"}`;
  const cached = getCached(cacheKey);
  if (cached !== null) return cached;

  const systemDir = join(promptsDir, "system");

  let files;
  try {
    files = readdirSync(systemDir)
      .filter((f) => extname(f) === ".md")
      .sort();
  } catch {
    setCache(cacheKey, "");
    return "";
  }

  const parts = [];
  for (const file of files) {
    try {
      const content = readFileSync(join(systemDir, file), "utf-8");
      const { meta, body } = parseFrontmatter(content);
      if (meta.scope !== "floor") continue;
      if (!engineAllows(meta, engine)) continue;
      if (body) parts.push(replaceVaultPaths(body));
    } catch {
      // Skip unreadable files
    }
  }

  const result = parts.join("\n\n");
  setCache(cacheKey, result);
  return result;
}

/**
 * Load the full system prompt from prompts/system/*.md.
 * This becomes the `append` value in { type: 'preset', preset: 'claude_code', append }.
 *
 * (Tool descriptions are part of the system prompts since the Plan H prompt-layer
 * migration consolidated them into prompts/system/08-tools.md; the former separate
 * prompts/tools/*.md scheme and its loadToolDescriptions() loader were removed.)
 *
 * @param {string} promptsDir - Path to the prompts/ directory
 * @param {object} [options]
 * @param {'pi'|'claude'} [options.engine] - When 'pi', skips Claude-SDK-only
 *   system prompt files (see loadSystemPromptParts, IMPL-020).
 * @returns {string} Full concatenated prompt
 */
export function loadFullSystemPrompt(promptsDir, options = {}) {
  const engine = options.engine;
  const cacheKey = `full:${promptsDir}:${engine || "all"}`;
  const cached = getCached(cacheKey);
  if (cached !== null) return cached;

  const result = loadSystemPromptParts(promptsDir, { engine });

  setCache(cacheKey, result);
  return result;
}

/**
 * Load all reminder templates from prompts/system-reminders/*.md.
 *
 * @param {string} promptsDir - Path to the prompts/ directory
 * @returns {Array<{ name: string, meta: object, body: string, trigger: string }>}
 */
export function loadAllReminderTemplates(promptsDir) {
  const remindersDir = join(promptsDir, "system-reminders");

  let files;
  try {
    files = readdirSync(remindersDir)
      .filter((f) => extname(f) === ".md")
      .sort();
  } catch {
    return [];
  }

  const templates = [];
  for (const file of files) {
    try {
      const content = readFileSync(join(remindersDir, file), "utf-8");
      const { meta, body } = parseFrontmatter(content);
      const trigger = extractTrigger(meta);
      templates.push({
        name: file.replace(".md", ""),
        meta,
        body: replaceVaultPaths(body),
        trigger,
      });
    } catch {
      // Skip unreadable files
    }
  }

  return templates;
}

/**
 * Extract trigger type from frontmatter meta.
 * Uses the explicit `trigger` frontmatter field first, falls back to description heuristic.
 */
function extractTrigger(meta) {
  // Prefer explicit trigger field from frontmatter (e.g., trigger: condition, trigger: always)
  if (meta.trigger) {
    return meta.trigger;
  }
  // Fallback: infer from description text
  const desc = (meta.description || "").toLowerCase();
  if (
    desc.includes("every message") ||
    desc.includes("always-on") ||
    desc.includes("always on")
  ) {
    return "always";
  }
  return "condition";
}

/**
 * Load a single reminder template by name.
 *
 * @param {string} promptsDir - Path to the prompts/ directory
 * @param {string} name - Template name (without .md extension)
 * @returns {{ meta: { name: string, description: string, variables: string[] }, body: string } | null}
 */
export function loadReminderTemplate(promptsDir, name) {
  const filePath = join(promptsDir, "system-reminders", `${name}.md`);
  try {
    const content = readFileSync(filePath, "utf-8");
    const parsed = parseFrontmatter(content);
    if (parsed && parsed.body) parsed.body = replaceVaultPaths(parsed.body);
    return parsed;
  } catch {
    return null;
  }
}

// Re-export fallback for testing
export { FALLBACK_PROMPT };
