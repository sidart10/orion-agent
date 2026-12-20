/**
 * Pi Agent Loader - Reads agent definitions from prompts/agents/.
 *
 * Provides a catalog of available agents for Pi engine system prompt injection
 * and individual agent lookup for the spawn_subagent tool.
 *
 * Two layouts are supported (folder takes precedence):
 *
 *   1. FOLDER (preferred — WFS-agent-folder-unification):
 *        prompts/agents/<slug>/
 *          AGENTS.md      # required - system prompt body
 *          config.yaml    # required - typed config
 *          SOUL.md        # optional - persona/voice
 *          MEMORY.md      # optional - static seed memory v1
 *
 *      Parsed via the engine-agnostic loader at agents/loader.mjs (IMPL-001).
 *
 *   2. LEGACY SINGLE-FILE (back-compat for unmigrated installs):
 *        prompts/agents/<slug>.md
 *          ---
 *          name: ...
 *          description: ...
 *          tools: ...
 *          ---
 *          <markdown body>
 *
 *      Parsed via gray-matter (existing behavior, preserved).
 *
 * D9 invariant: getAgentDefForSubagent strips SOUL.md + MEMORY.md from the
 * body so subagent dispatch only receives AGENTS.md. For legacy single-file
 * agents this is a no-op (no SOUL/MEMORY exists).
 *
 * D4 invariant: vault dirs override built-in dirs at the same slug.
 * D10 invariant: per-query rescan; the module-level cache is keyed on dir
 * paths and invalidated whenever those paths change.
 *
 * @module engine/pi-agent-loader
 */

import { readFileSync, existsSync, readdirSync } from 'fs';
import { join, basename } from 'path';
import matter from 'gray-matter';
import { resolveAgentsDir } from './agent-model.mjs';
import {
  ORION_AGENTS_FILENAME,
  ORION_CONFIG_FILENAME,
  readAgentWorkspace,
  assembleAgentBody,
} from '../agents/loader.mjs';
import { isArchived } from '../agents/archive-cache.mjs';
import { isDispatchable, resolveVisibility } from '../agents/visibility.mjs';

/**
 * @typedef {Object} AgentDef
 * @property {string} name - Agent name (from config.yaml/frontmatter or slug)
 * @property {string} description - First meaningful line of description (max 200 chars)
 * @property {string[]|null} tools - Parsed tool list, or null if not specified (means all tools)
 * @property {string|null} color - Color from frontmatter
 * @property {string} filePath - Absolute path to the agent file (folder for folder-layout, .md for legacy)
 * @property {string} body - Markdown content. For folder layout + getAgentDef: AGENTS+SOUL+MEMORY. For getAgentDefForSubagent: AGENTS only. For legacy: full .md body (no SOUL/MEMORY exists).
 * @property {string|null} thinking - Thinking budget level (off/minimal/low/medium/high/xhigh)
 * @property {string[]|null} fallbackModels - Ordered fallback model list for provider errors
 * @property {string|null} model - Specific model (provider/id) to run this agent on as a subagent/automation; null = inherit parent route
 * @property {string|null} output - Default output file path for this agent
 * @property {string[]|null} defaultReads - Files to read before starting the agent
 * @property {boolean|null} defaultProgress - Whether to emit progress events by default
 * @property {number|null} maxSubagentDepth - Maximum nesting depth for recursive subagents
 * @property {string} slug - Folder/file slug (canonical id; basename of dir or .md name)
 * @property {'chat'|'subagent'|'both'|null} visibility - Parsed config.yaml visibility (null = let resolver default)
 * @property {'builtin'|'vault'} sourceLayer - Which layer this def was read from (drives visibility default policy)
 */

// ---------------------------------------------------------------------------
// Catalog cache (top-level body variant only — subagent variants are uncached
// because spawn_subagent is comparatively rare and the body filtering is cheap).
// ---------------------------------------------------------------------------

/** @type {AgentDef[]|null} */
let _catalogCache = null;

/** @type {string|null} Cache key for current catalog (built-in dir + additional dirs) */
let _cachedKey = null;

/** @type {string[]|null} Additional agent directories for current cache */
let _cachedAdditionalDirs = null;

// ---------------------------------------------------------------------------
// Frontmatter parsing helpers (used by legacy single-file path).
// ---------------------------------------------------------------------------

/**
 * Parse the description field from agent frontmatter.
 * Strips "Examples:" section and everything after, takes first meaningful line,
 * and truncates to 200 characters.
 *
 * Kept as a presentation helper for legacy single-file frontmatter that
 * historically embedded multiline descriptions with examples. The new
 * config.yaml format is expected to provide already-cleaned descriptions,
 * but we run them through the same normalizer for catalog consistency.
 *
 * @param {*} raw - Raw description value from frontmatter
 * @returns {string}
 */
function parseDescription(raw) {
  if (!raw || typeof raw !== 'string') return '';

  // Strip "Examples:" section and everything after it
  const exIdx = raw.indexOf('Examples:');
  const text = exIdx >= 0 ? raw.slice(0, exIdx) : raw;

  // Take first non-empty line
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  const first = lines.join(' ').trim();

  if (first.length > 200) {
    return first.slice(0, 197) + '...';
  }
  return first;
}

/**
 * Parse the tools field from agent frontmatter.
 * Comma-separated string -> string array, missing field -> null.
 *
 * @param {*} raw
 * @returns {string[]|null}
 */
function parseTools(raw) {
  if (raw === undefined || raw === null) return null;
  if (Array.isArray(raw)) {
    const arr = raw.map(t => String(t).trim()).filter(Boolean);
    return arr.length > 0 ? arr : null;
  }
  if (typeof raw !== 'string' || !raw.trim()) return null;
  return raw.split(',').map(t => t.trim()).filter(Boolean);
}

/**
 * Parse a comma-separated list into a string array (fallbackModels, defaultReads).
 *
 * @param {*} raw
 * @returns {string[]|null}
 */
function parseCommaSeparatedList(raw) {
  if (raw === undefined || raw === null) return null;
  if (Array.isArray(raw)) return raw.map(s => String(s).trim()).filter(Boolean);
  if (typeof raw !== 'string' || !raw.trim()) return null;
  return raw.split(',').map(s => s.trim()).filter(Boolean);
}

/** Valid thinking budget levels */
const THINKING_LEVELS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh']);

function parseThinking(raw) {
  if (raw === undefined || raw === null) return null;
  const val = String(raw).trim().toLowerCase();
  return THINKING_LEVELS.has(val) ? val : null;
}

function parseBoolean(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'boolean') return raw;
  const val = String(raw).trim().toLowerCase();
  if (val === 'true') return true;
  if (val === 'false') return false;
  return null;
}

function parseInteger(raw) {
  if (raw === undefined || raw === null) return null;
  const num = parseInt(String(raw), 10);
  return Number.isNaN(num) ? null : num;
}

// ---------------------------------------------------------------------------
// Folder-layout adapter — bridges new loader's AgentWorkspace into AgentDef.
// ---------------------------------------------------------------------------

/**
 * Convert an AgentWorkspace (from agents/loader.mjs) into an AgentDef.
 *
 * @param {import('../agents/loader.mjs').AgentWorkspace} ws
 * @param {{ isSubagent: boolean }} opts - When true, body excludes SOUL+MEMORY (D9)
 * @returns {AgentDef}
 */
function workspaceToAgentDef(ws, opts) {
  const cfg = ws.config;
  const body = assembleAgentBody(ws, { isSubagent: opts.isSubagent }).trim();
  return {
    name: cfg.name || ws.slug,
    description: parseDescription(cfg.description),
    tools: cfg.tools,
    color: cfg.color,
    filePath: ws.dir,
    body,
    thinking: cfg.thinking,
    fallbackModels: cfg.fallbackModels,
    model: cfg.model ?? null,
    output: cfg.output,
    defaultReads: cfg.defaultReads,
    defaultProgress: cfg.defaultProgress,
    maxSubagentDepth: cfg.maxSubagentDepth,
    // VAL-006: carry the fields the dispatch-visibility filters need.
    // `slug` is the folder basename (canonical id, distinct from display name).
    // `visibility` is the raw config.yaml value (null = let resolver default).
    // `sourceLayer` distinguishes built-in from vault so resolveVisibility can
    // apply the CHAT_ALLOWLIST default policy correctly.
    slug: ws.slug,
    visibility: cfg.visibility ?? null,
    sourceLayer: opts.sourceLayer === 'vault' ? 'vault' : 'builtin',
  };
}

// ---------------------------------------------------------------------------
// Legacy single-file path (.md with YAML frontmatter via gray-matter).
// ---------------------------------------------------------------------------

/** Valid visibility values for legacy single-file frontmatter parsing. */
const VISIBILITY_VALUES = new Set(['chat', 'subagent', 'both']);

/**
 * Parse the visibility field from legacy agent frontmatter.
 * Invalid/missing -> null (resolver applies the default policy).
 *
 * @param {*} raw
 * @returns {'chat'|'subagent'|'both'|null}
 */
function parseVisibility(raw) {
  if (raw === undefined || raw === null) return null;
  const val = String(raw).trim().toLowerCase();
  return VISIBILITY_VALUES.has(val) ? val : null;
}

/**
 * Parse a single legacy agent markdown file into an AgentDef.
 *
 * @param {string} filePath - Absolute path to the .md file
 * @param {{ sourceLayer?: 'builtin'|'vault' }} [opts]
 * @returns {AgentDef|null}
 */
function parseLegacyAgentFile(filePath, opts = {}) {
  try {
    const content = readFileSync(filePath, 'utf8');
    const { data, content: body } = matter(content);

    const fileName = basename(filePath, '.md');
    const name = (data && typeof data.name === 'string' && data.name.trim())
      ? data.name.trim()
      : fileName;

    return {
      name,
      description: parseDescription(data?.description),
      tools: parseTools(data?.tools),
      color: (data && typeof data.color === 'string') ? data.color.trim() : null,
      filePath,
      body: body.trim(),
      thinking: parseThinking(data?.thinking),
      fallbackModels: parseCommaSeparatedList(data?.fallbackModels),
      model: (data && typeof data.model === 'string' && data.model.trim()) ? data.model.trim() : null,
      output: (data && typeof data.output === 'string' && data.output.trim()) ? data.output.trim() : null,
      defaultReads: parseCommaSeparatedList(data?.defaultReads),
      defaultProgress: parseBoolean(data?.defaultProgress),
      maxSubagentDepth: parseInteger(data?.maxSubagentDepth),
      // VAL-006: slug = filename (no extension); visibility from frontmatter.
      slug: fileName,
      visibility: parseVisibility(data?.visibility),
      sourceLayer: opts.sourceLayer === 'vault' ? 'vault' : 'builtin',
    };
  } catch {
    // Malformed frontmatter or read error -- skip this file
    return null;
  }
}

// ---------------------------------------------------------------------------
// Layout detection.
// ---------------------------------------------------------------------------

/**
 * Detect whether a given slug in `dir` uses the folder layout, the legacy
 * single-file layout, or neither. Folder takes precedence: when both exist
 * for the same slug (e.g. mid-migration) the folder wins per D1.
 *
 * @param {string} dir - Agents directory (e.g. prompts/agents/)
 * @param {string} slug - Agent slug (no extension)
 * @returns {'folder'|'legacy'|null}
 */
function detectAgentLayout(dir, slug) {
  if (!dir || !slug) return null;
  const folderAgentsPath = join(dir, slug, ORION_AGENTS_FILENAME);
  if (existsSync(folderAgentsPath)) return 'folder';

  const legacyPath = join(dir, `${slug}.md`);
  if (existsSync(legacyPath)) return 'legacy';

  return null;
}

// ---------------------------------------------------------------------------
// Directory scanning — walks one agents dir and returns top-level AgentDefs.
// ---------------------------------------------------------------------------

/**
 * Scan a single agents directory for both folder-layout and legacy-layout
 * agents. Folder layout wins when a slug is present in both forms.
 *
 * Top-level body variant — folders include SOUL+MEMORY when present.
 *
 * @param {string} dir - Absolute path to scan
 * @param {{ sourceLayer?: 'builtin'|'vault' }} [opts] - VAL-006: which layer
 *   this directory represents; stamped onto each AgentDef so the dispatch
 *   visibility filter can apply the correct default policy.
 * @returns {AgentDef[]}
 */
function scanAgentDir(dir, opts = {}) {
  if (!existsSync(dir)) return [];

  const sourceLayer = opts.sourceLayer === 'vault' ? 'vault' : 'builtin';

  /** @type {Map<string, AgentDef>} */
  const bySlug = new Map();
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  // Pass 1: folder-layout agents (preferred).
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const folderDir = join(dir, entry.name);
    const ws = readAgentWorkspace(folderDir);
    if (!ws) continue;
    bySlug.set(entry.name, workspaceToAgentDef(ws, { isSubagent: false, sourceLayer }));
  }

  // Pass 2: legacy single-file agents (skipped if folder already won).
  // Sort .md filenames so iteration order is deterministic across platforms.
  const mdFiles = entries
    .filter(e => e.isFile() && e.name.endsWith('.md'))
    .map(e => e.name)
    .sort();
  for (const file of mdFiles) {
    const slug = file.slice(0, -3);
    if (bySlug.has(slug)) continue;
    const def = parseLegacyAgentFile(join(dir, file), { sourceLayer });
    if (def) bySlug.set(slug, def);
  }

  // Stable ordering by slug, mirroring the new loader's scanAgentDir.
  return Array.from(bySlug.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, def]) => def);
}

// ---------------------------------------------------------------------------
// Public catalog API.
// ---------------------------------------------------------------------------

/**
 * Load the full agent catalog from the built-in agents directory plus any
 * additional directories (e.g. user vault agents).
 *
 * Vault agents override built-in agents of the same name (last directory wins),
 * mirroring the D4 vault-overrides-bundle invariant. Within a single directory,
 * folder-layout agents win over legacy single-file agents of the same slug.
 *
 * Results are cached at module level keyed on the directory list. Pass
 * different dirs (or call clearAgentCache()) to invalidate.
 *
 * @param {string} [agentsDir] - Override built-in agents directory (defaults to resolveAgentsDir())
 * @param {{ additionalAgentsDirs?: string[] }} [options]
 * @returns {AgentDef[]}
 */
export function loadAgentCatalog(agentsDir, options) {
  const dir = agentsDir || resolveAgentsDir();
  const additionalDirs = options?.additionalAgentsDirs || [];

  const cacheKey = [dir, ...additionalDirs].join('|');
  if (_catalogCache && _cachedKey === cacheKey) {
    return _catalogCache;
  }

  /** @type {Map<string, AgentDef>} */
  const agentsByName = new Map();

  // Built-in agents first.
  for (const agent of scanAgentDir(dir, { sourceLayer: 'builtin' })) {
    agentsByName.set(agent.name, agent);
  }

  // Vault dirs second — later entries override earlier ones (user overrides built-in).
  for (const extraDir of additionalDirs) {
    for (const agent of scanAgentDir(extraDir, { sourceLayer: 'vault' })) {
      if (agentsByName.has(agent.name)) {
        console.log(`[pi-agent-loader] Vault agent overrides built-in: ${agent.name} (from ${extraDir})`);
      }
      agentsByName.set(agent.name, agent);
    }
  }

  // VAL-006: dispatch-visibility + archive gate. This catalog feeds the Pi
  // engine's <available_agents> system-prompt advertisement (a spawn-target
  // list) AND the spawn_subagent compact description / agents_list tool. All
  // three are SUBAGENT-DISPATCH surfaces — chat-only personas must not appear.
  //   - Archived agents (runtime DB flag) are always excluded.
  //   - Effective visibility must be dispatchable ('subagent' or 'both').
  // resolveVisibility applies the default policy: built-in CHAT_ALLOWLIST
  // personas → 'both', other built-ins → 'subagent', vault agents → 'both';
  // only an explicit `visibility: chat` excludes an agent here.
  _catalogCache = Array.from(agentsByName.values()).filter((agent) => {
    if (isArchived(agent.slug)) return false;
    const effective = resolveVisibility(agent.slug, agent.visibility, {
      isBuiltin: agent.sourceLayer === 'builtin',
    });
    return isDispatchable(effective);
  });
  _cachedKey = cacheKey;
  _cachedAdditionalDirs = additionalDirs.length > 0 ? additionalDirs : null;
  return _catalogCache;
}

// ---------------------------------------------------------------------------
// Single-agent lookup (top-level body — AGENTS+SOUL+MEMORY for folder layout).
// ---------------------------------------------------------------------------

/**
 * Resolve a single AgentDef by slug from `dir`, choosing the folder layout
 * when present and falling back to the legacy single-file layout otherwise.
 *
 * @param {string} dir
 * @param {string} slug
 * @param {{ isSubagent: boolean, sourceLayer?: 'builtin'|'vault' }} opts
 * @returns {AgentDef|null}
 */
function resolveSingleAgent(dir, slug, opts) {
  const layout = detectAgentLayout(dir, slug);
  if (layout === 'folder') {
    const ws = readAgentWorkspace(join(dir, slug));
    if (!ws) return null;
    return workspaceToAgentDef(ws, opts);
  }
  if (layout === 'legacy') {
    // Legacy single-file agents have no SOUL/MEMORY, so the isSubagent
    // distinction is a no-op — same body either way.
    return parseLegacyAgentFile(join(dir, `${slug}.md`), { sourceLayer: opts.sourceLayer });
  }
  return null;
}

/**
 * Validate `agentName` and reject path-traversal-shaped values. agentName
 * may be supplied by the model so we cannot trust it.
 *
 * @param {string} agentName
 * @returns {string|null} Sanitized slug, or null if rejected.
 */
function sanitizeAgentName(agentName) {
  if (!agentName || typeof agentName !== 'string') return null;
  const slug = agentName.endsWith('.md') ? agentName.slice(0, -3) : agentName;
  if (slug.includes('/') || slug.includes('\\') || slug.includes('..') || basename(slug) !== slug) {
    return null;
  }
  return slug;
}

/**
 * Get a single agent definition by name (top-level dispatch).
 *
 * Body field includes AGENTS.md + SOUL.md + MEMORY.md when the folder
 * layout is used. For legacy single-file agents, body is the full .md body.
 *
 * Vault dirs are checked first (user overrides built-in), then the built-in
 * directory.
 *
 * @param {string} agentName - Agent name (e.g. 'architect')
 * @param {string} [agentsDir] - Override built-in agents directory
 * @returns {AgentDef|null}
 */
export function getAgentDef(agentName, agentsDir) {
  const slug = sanitizeAgentName(agentName);
  if (!slug) return null;

  const dir = agentsDir || resolveAgentsDir();

  // Fast path: serve from catalog cache when its key still matches.
  const cacheKey = [dir, ...(_cachedAdditionalDirs || [])].join('|');
  if (_catalogCache && _cachedKey === cacheKey) {
    const cached = _catalogCache.find(a => a.name === slug);
    if (cached) return cached;
  }

  // Vault dirs first (user overrides built-in).
  if (_cachedAdditionalDirs) {
    for (let i = _cachedAdditionalDirs.length - 1; i >= 0; i--) {
      const def = resolveSingleAgent(_cachedAdditionalDirs[i], slug, { isSubagent: false, sourceLayer: 'vault' });
      if (def) return def;
    }
  }

  return resolveSingleAgent(dir, slug, { isSubagent: false, sourceLayer: 'builtin' });
}

/**
 * Get a single agent definition by name for SUBAGENT dispatch (D9 variant).
 *
 * Identical to getAgentDef except the body field excludes SOUL.md +
 * MEMORY.md when the folder layout is used. For legacy single-file agents
 * (which have no SOUL/MEMORY) this returns the same body as getAgentDef.
 *
 * Use this in pi-subagent-runner / spawn_subagent dispatch — the persona
 * (SOUL) and seed memory (MEMORY) belong to top-level sessions only and
 * would pollute a delegated helper's context.
 *
 * @param {string} agentName
 * @param {string} [agentsDir]
 * @param {string[]} [additionalAgentsDirs] - Plugin staging + vault dirs the
 *   caller threads explicitly. Searched directly (last-wins) so plugin/vault
 *   subagents resolve regardless of the module-global cache state. Falls back
 *   to `_cachedAdditionalDirs` when omitted (backward-compatible).
 * @returns {AgentDef|null}
 */
export function getAgentDefForSubagent(agentName, agentsDir, additionalAgentsDirs) {
  const slug = sanitizeAgentName(agentName);
  if (!slug) return null;

  const dir = agentsDir || resolveAgentsDir();

  // Prefer the dir set the caller threads explicitly (plugin staging + vault).
  // Relying on the module-global _cachedAdditionalDirs is fragile: a no-extras
  // loadAgentCatalog(agentsDir) call (agents_list / agent_info /
  // buildCompactAgentList) resets it to null, after which a plugin- or
  // vault-ONLY subagent resolves as "not found" and a vault-OVERRIDE agent
  // silently dispatches the built-in body. The threaded set is immune to that.
  const extraDirs =
    Array.isArray(additionalAgentsDirs) && additionalAgentsDirs.length > 0
      ? additionalAgentsDirs
      : _cachedAdditionalDirs;

  // No catalog cache hit — the cache stores top-level bodies only. Subagent
  // variants always re-resolve so the body is recomputed without SOUL+MEMORY.
  if (extraDirs) {
    for (let i = extraDirs.length - 1; i >= 0; i--) {
      const def = resolveSingleAgent(extraDirs[i], slug, { isSubagent: true, sourceLayer: 'vault' });
      if (def) return def;
    }
  }

  return resolveSingleAgent(dir, slug, { isSubagent: true, sourceLayer: 'builtin' });
}

// ---------------------------------------------------------------------------
// Catalog formatting (system prompt injection).
// ---------------------------------------------------------------------------

function escXml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Format the agent catalog as an XML string for system prompt injection.
 *
 * Produces the same structural pattern as the Pi SDK's AgentSkills format
 * used by the skill loader.
 *
 * @param {AgentDef[]} agents - Agent definitions to format
 * @returns {string}
 */
export function formatAgentCatalogForPrompt(agents) {
  if (!agents || agents.length === 0) return '';

  const entries = agents.map(a => {
    const toolsStr = a.tools ? a.tools.join(', ') : 'all available tools';
    const lines = [
      '  <agent>',
      `    <name>${escXml(a.name)}</name>`,
      `    <description>${escXml(a.description)}</description>`,
      `    <tools>${escXml(toolsStr)}</tools>`,
    ];
    if (a.thinking) {
      lines.push(`    <thinking>${escXml(a.thinking)}</thinking>`);
    }
    if (a.fallbackModels && a.fallbackModels.length > 0) {
      lines.push(`    <fallbackModels>${escXml(a.fallbackModels.join(', '))}</fallbackModels>`);
    }
    lines.push('  </agent>');
    return lines.join('\n');
  });

  const xml = `<available_agents>\n${entries.join('\n')}\n</available_agents>`;

  const instructions = [
    '',
    'To delegate work to a specific agent, use the spawn_subagent tool with the agentName parameter.',
    'Example: spawn_subagent({ agentName: "architect", prompt: "Scaffold a new project for..." })',
    'When no specific agent fits, use spawn_subagent without agentName for a general-purpose subagent.',
  ].join('\n');

  return xml + instructions;
}

/**
 * Clear the agent catalog cache.
 * Call after agent files are modified or for testing.
 */
export function clearAgentCache() {
  _catalogCache = null;
  _cachedKey = null;
  _cachedAdditionalDirs = null;
}
