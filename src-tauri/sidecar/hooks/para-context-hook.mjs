#!/usr/bin/env node
/**
 * PARA Context Hook -- UserPromptSubmit (Orchestrator)
 *
 * Fires on every user message. Provides:
 * 1. Ambient awareness: date/time, PARA snapshot, session context (~65 tokens)
 * 2. PARA classification: keyword-match user message to entities (Phase 2)
 * 3. Conditional reminders: inbox overflow, deadlines, stale projects (Phase 2)
 *
 * Target latency: <20ms (filesystem only, no API calls, aggressive caching).
 *
 * Input (via stdin): { hook_event_name, prompt, session_id, ... }  (SDK sends snake_case)
 * Output (to stdout): { hookSpecificOutput: { hookEventName, additionalContext } }  (SDK expects camelCase)
 * Note: This input/output naming asymmetry is an SDK convention, not a bug.
 *
 * Architecture: Functions are decomposed into context/*.mjs modules.
 * This file is the orchestrator -- it owns main() and context assembly.
 * All domain logic lives in the modules.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'fs';
import { join, basename, resolve } from 'path';
import { tmpdir } from 'os';
import { createRequire } from 'module';

// --- Context modules ---
import { renderReminder, PROMPTS_DIR } from './context/rendering.mjs';
import { loadAllReminderTemplates } from '../prompts/loader.mjs';
import { getDateTimeContext } from './context/datetime.mjs';
import { getSessionContext } from './context/session-context.mjs';
import {
  parseMetaFields,
  extractKeywords,
  formatDeduplicationGuard,
  scanEntityDir,
  scanContacts,
  buildParaState,
  formatParaSnapshot,
} from './context/para-snapshot.mjs';
import {
  classifyMessage,
  evaluateConditions,
} from './context/reminders.mjs';
import {
  loadEntityClaudeMd,
  parseContactCard,
  formatContactCard,
} from './context/entity-context.mjs';
import {
  getProjectArtifacts,
} from './context/modes.mjs';
import {
  getMemoryContext,
  getUserPreferences,
  getEnrichmentFromPriorTurn,
  getRecentAgentActivity,
} from './context/memory-recall.mjs';
import { ORION_DIR } from './context/constants.mjs';
import { getOrionHome, requireVaultRoot } from '../lib/paths.mjs';

const _require = createRequire(import.meta.url);

/**
 * Resolve the manifest file inside an entity directory, preferring the new
 * `index.md` over the legacy `_meta.yaml` during the migration window. Returns
 * the `index.md` path even when neither exists so callers keep their existing
 * "missing manifest" catch behavior.
 */
function resolveManifestPath(entityDir) {
  const indexMd = join(entityDir, 'index.md');
  if (existsSync(indexMd)) return indexMd;
  const legacy = join(entityDir, '_meta.yaml');
  if (existsSync(legacy)) return legacy;
  return indexMd;
}

// ---------------------------------------------------------------------------
// Keyword regexes — module-level so they're compiled once per process
// ---------------------------------------------------------------------------

const SCHEDULING_KEYWORDS = /\b(schedule|scheduling|scheduled|cron|automate|automation|recurring|every day|every week|every morning|every friday|set a reminder|set a timer|daily briefing|weekly review|morning briefing)\b/i;
const MEDIA_KEYWORDS = /\b(generate.*images?|create.*images?|make.*images?|images?.*generat|generate.*videos?|create.*videos?|make.*videos?|videos?.*generat|generate.*photos?|create.*photos?|draw.*pictures?|create.*pictures?|make.*pictures?|thumbnails?|infographics?|stat.?cards?|social.*cards?|hero.*images?|product.*shots?|portrait.*photos?|generate.*art|ai.*art|imagen|veo.*videos?)\b/i;
const CANVAS_KEYWORDS = /\b(canvas|dashboard|widget|spreadsheet|chart|table view|side panel|show.*in.*canvas|open.*canvas|render.*widget|data.*table|email.*draft|compose.*email|write.*email|interactive.*ui|calculator|visual.*explain|explain.*visual|build.*form|create.*form|survey|quiz|itinerary|plan.*trip|travel.*plan|comparison|compare.*options|budget|tracker|timeline|schedule.*view|project.*status|report|overview|breakdown|summary.*of|analyze.*data|visualize|diagram|flowchart|checklist|to.?do.*list|task.*list|recipe|menu|agenda|roster|inventory|portfolio|gallery|catalog|html.?artifact|artifact|interactive.?app|web.?app|single.?page|landing.?page)\b/i;
const SERVICES_KEYWORDS = /\b(email|gmail|calendar|slack|twitter|tweet|google drive|jira|linear|notion|todoist|send.*email|check.*calendar|post.*tweet|oauth|sign.?in|connect.*account|connect.*service)\b/i;

const AUTO_EDGE_TYPE = 'related_to';
const AUTO_EDGE_STRENGTH = 0.4;
const AUTO_EDGE_MAX_PAIRS_PER_TURN = 10;
const AUTO_EDGE_CACHE_MAX_CONVERSATIONS = 100;
const AUTO_EDGE_ALLOWED_TYPES = new Set(['project', 'area', 'resource', 'contact', 'task']);
const AUTO_EDGE_ID_PREFIX = {
  project: 'proj',
  area: 'area',
  resource: 'res',
  contact: 'contact',
  task: 'task',
  inbox: 'inbox',
};

function logHook(message) {
  process.stderr.write(`${message}\n`);
}

/**
 * Build a sidecar-injected fact-block for the media-generation reminder.
 *
 * The media-generation system reminder can no longer hardcode the vault path
 * (the Firebase UID is not known at authoring time). Instead, when MEDIA_KEYWORDS
 * fire, the sidecar resolves the real vault root via getOrionHome() and appends a
 * structured fact-block so the agent never fabricates a `~/Orion/vaults/.../` path.
 *
 * Resources/media/{images,videos,audio} are the STRUCTURAL media dirs
 * (vault-directory-conventions.md). The block also names the list_media tool
 * (mcp__canvas__list_media, IMPL-002) so the agent discovers files tool-first.
 *
 * Read-path semantics (vault-directory-conventions.md): getOrionHome() falls back
 * to ~/Orion/ when no vault is active. requireVaultRoot() distinguishes the
 * "vault not yet activated" case so we can no-op gracefully (return ''), leaving
 * the reminder unchanged rather than advertising a stale legacy path.
 *
 * @returns {string} Fact-block to append (already prefixed with a newline), or
 *   '' when no vault is active (graceful no-op).
 */
export function buildMediaVaultFactBlock() {
  // Graceful no-op: when no vault is activated, requireVaultRoot() returns null.
  // Skip injection so the agent is told to call list_media instead of being
  // handed a legacy ~/Orion/ path it cannot trust.
  if (requireVaultRoot() === null) {
    return '';
  }
  const vaultRoot = getOrionHome();
  const mediaRoot = join(vaultRoot, 'Resources', 'media');
  return (
    `\n[FACT vault_media_root=${mediaRoot}] ` +
    `[FACT images_dir=${join(mediaRoot, 'images')}] ` +
    `[FACT videos_dir=${join(mediaRoot, 'videos')}] ` +
    `[FACT audio_dir=${join(mediaRoot, 'audio')}] ` +
    `[TOOL list_media=mcp__canvas__list_media] ` +
    `Call mcp__canvas__list_media({ category: 'images' | 'videos' | 'audio' }) to enumerate real files before referencing any local media path.`
  );
}

export function resolveConversationId(input = {}) {
  return input.conversation_id || input.conversationId || input.session_id || input.sessionId || null;
}

export function getAutoLinkCacheDir() {
  const vaultRoot = process.env.ORION_VAULT_ROOT;
  if (vaultRoot) {
    return join(vaultRoot, '.cache', 'para-auto-links');
  }
  return join(tmpdir(), 'orion-para-auto-links');
}

function getAutoLinkCachePath(cacheDir, conversationId) {
  return join(cacheDir, `${conversationId}.json`);
}

export function readAutoLinkedPairs(cacheDir, conversationId) {
  if (!cacheDir || !conversationId) return new Set();
  try {
    const cachePath = getAutoLinkCachePath(cacheDir, conversationId);
    if (!existsSync(cachePath)) return new Set();
    const raw = JSON.parse(readFileSync(cachePath, 'utf-8'));
    if (!Array.isArray(raw?.pairs)) return new Set();
    return new Set(raw.pairs.filter((pair) => typeof pair === 'string' && pair.length > 0));
  } catch {
    return new Set();
  }
}

export function pruneAutoLinkCache(cacheDir, maxConversations = AUTO_EDGE_CACHE_MAX_CONVERSATIONS) {
  if (!cacheDir || maxConversations < 1) return;
  try {
    if (!existsSync(cacheDir)) return;
    const files = readdirSync(cacheDir)
      .filter((name) => name.endsWith('.json'))
      .map((name) => {
        const path = join(cacheDir, name);
        return { name, path, mtimeMs: statSync(path).mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    for (const file of files.slice(maxConversations)) {
      try {
        unlinkSync(file.path);
      } catch {
        // Best-effort cache eviction.
      }
    }
  } catch {
    // Best-effort cache eviction.
  }
}

export function writeAutoLinkedPairs(cacheDir, conversationId, pairs) {
  if (!cacheDir || !conversationId) return;
  try {
    mkdirSync(cacheDir, { recursive: true });
    const cachePath = getAutoLinkCachePath(cacheDir, conversationId);
    writeFileSync(
      cachePath,
      JSON.stringify({
        conversationId,
        updatedAt: new Date().toISOString(),
        pairs: [...pairs],
      }),
    );
    pruneAutoLinkCache(cacheDir);
  } catch {
    // Best-effort cache persistence.
  }
}

export function createAutoLinkedPairKey(fromId, toId) {
  if (!fromId || !toId) return null;
  return fromId < toId ? `${fromId}|${toId}` : `${toId}|${fromId}`;
}

function normalizeAutoLinkedPair(fromId, toId) {
  const pairKey = createAutoLinkedPairKey(fromId, toId);
  if (!pairKey) return null;
  const [canonicalFromId, canonicalToId] = pairKey.split('|');
  return { pairKey, fromId: canonicalFromId, toId: canonicalToId };
}

function getEntityIdFallback(entity) {
  const prefix = AUTO_EDGE_ID_PREFIX[entity?.type];
  const slug = entity?.slug;
  if (!prefix || !slug) return null;
  return `${prefix}_${slug}`;
}

function resolveReferencedEntityId(entity) {
  if (!entity || !AUTO_EDGE_ALLOWED_TYPES.has(entity.type)) return null;
  if (typeof entity.id === 'string' && entity.id.length > 0) {
    return entity.id;
  }
  if (entity.path) {
    try {
      const metaPath = resolveManifestPath(entity.path);
      const metaContent = readFileSync(metaPath, 'utf-8');
      const meta = parseMetaFields(metaContent);
      if (meta?.id) {
        return meta.id;
      }
    } catch {
      // Fall through to the type+slug convention used across PARA entities.
    }
  }
  return getEntityIdFallback(entity);
}

function findEntityEncounterIndex(promptLower, entity, fallbackIndex) {
  const candidates = [];
  if (entity?.name) candidates.push(entity.name.toLowerCase());
  if (entity?.slug) {
    const slugLower = entity.slug.toLowerCase();
    candidates.push(slugLower, slugLower.replace(/-/g, ' '));
  }

  let earliest = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const idx = promptLower.indexOf(candidate);
    if (idx !== -1 && idx < earliest) {
      earliest = idx;
    }
  }

  return Number.isFinite(earliest) ? earliest : fallbackIndex;
}

export function collectReferencedParaEntities(prompt, classifications) {
  if (!prompt || !Array.isArray(classifications) || classifications.length === 0) {
    return [];
  }

  const promptLower = prompt.toLowerCase();
  const candidates = [];

  for (const [index, classification] of classifications.entries()) {
    const entity = classification?.entity;
    if (!entity) continue;
    const id = resolveReferencedEntityId(entity);
    if (!id) continue;
    candidates.push({
      id,
      type: entity.type,
      name: entity.name,
      slug: entity.slug,
      path: entity.path,
      encounterIndex: findEntityEncounterIndex(promptLower, entity, index),
      classificationIndex: index,
    });
  }

  candidates.sort((a, b) => {
    if (a.encounterIndex !== b.encounterIndex) {
      return a.encounterIndex - b.encounterIndex;
    }
    return a.classificationIndex - b.classificationIndex;
  });

  const seen = new Set();
  const referencedEntities = [];
  for (const entity of candidates) {
    if (seen.has(entity.id)) continue;
    seen.add(entity.id);
    referencedEntities.push(entity);
  }

  return referencedEntities;
}

export function enumerateAutoLinkPairs(referencedEntities, maxPairs = AUTO_EDGE_MAX_PAIRS_PER_TURN) {
  const pairs = [];
  const entities = Array.isArray(referencedEntities) ? referencedEntities : [];
  const totalPairCount = entities.length >= 2 ? (entities.length * (entities.length - 1)) / 2 : 0;

  for (let left = 0; left < entities.length - 1; left++) {
    for (let right = left + 1; right < entities.length; right++) {
      const normalized = normalizeAutoLinkedPair(entities[left]?.id, entities[right]?.id);
      if (!normalized) continue;
      pairs.push(normalized);
      if (pairs.length >= maxPairs) {
        return { pairs, totalPairCount };
      }
    }
  }

  return { pairs, totalPairCount };
}

function openWritableMemoryDb() {
  const dbPath = process.env.ORION_DB_PATH;
  if (!dbPath) return null;
  try {
    const { DatabaseSync } = _require('node:sqlite');
    return new DatabaseSync(dbPath);
  } catch {
    return null;
  }
}

const VALID_EDGE_SOURCES = new Set(['agent', 'inferred', 'user', 'yaml_sync']);

export async function linkKnowledgeGraphDirect(args) {
  if (!args?.from_id || !args?.to_id || !args?.edge_type) {
    throw new Error("knowledge_graph link requires from_id, to_id, and edge_type");
  }
  if (typeof args.strength !== 'number') {
    throw new Error('knowledge_graph link requires strength');
  }

  const db = openWritableMemoryDb();
  if (!db) {
    throw new Error('ORION_DB_PATH unavailable for auto-edge write');
  }

  // 2d (provenance fix, LG-3): the source is caller-supplied. The auto
  // co-reference hook passes 'inferred'; an explicit knowledge_graph link
  // defaults to 'agent'. Precedence: an 'inferred' write must NEVER downgrade an
  // existing explicit ('user'/'agent') or structural ('yaml_sync') edge — the
  // ON CONFLICT update is gated by a WHERE so it is skipped in that case (it
  // still refreshes a weaker existing 'inferred' edge).
  const source = VALID_EDGE_SOURCES.has(args.source) ? args.source : 'agent';

  try {
    db.prepare(
      `INSERT INTO memory_edges (from_id, to_id, edge_type, strength, source, conversation_id)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(from_id, to_id, edge_type) DO UPDATE SET
         strength = excluded.strength,
         source = excluded.source,
         conversation_id = excluded.conversation_id,
         updated_at = datetime('now')
       WHERE NOT (
         memory_edges.source IN ('user', 'agent', 'yaml_sync')
         AND excluded.source = 'inferred'
       )`,
    ).run(
      args.from_id,
      args.to_id,
      args.edge_type,
      args.strength,
      source,
      args.conversation_id ?? null,
    );

    return {
      created: true,
      edge: {
        fromId: args.from_id,
        toId: args.to_id,
        edgeType: args.edge_type,
        strength: args.strength,
        source,
        conversationId: args.conversation_id,
      },
    };
  } finally {
    try {
      db.close();
    } catch {
      // Ignore close errors.
    }
  }
}

export async function mcpInvoke(toolName, args) {
  if (toolName !== 'knowledge_graph') {
    throw new Error(`Unsupported hook MCP tool: ${toolName}`);
  }
  // The command hook runs in its own process and cannot reach the in-session SDK
  // MCP bridge, so we mirror the knowledge_graph link contract here.
  return linkKnowledgeGraphDirect(args);
}

/**
 * Emit weak `related_to` graph edges for PARA entities co-referenced in the
 * current turn, while suppressing pairs already written in the same session.
 *
 * @param {{
 *   referencedEntities?: Array<{ id: string }>,
 *   conversationId?: string | null,
 *   mcpInvokeFn?: (toolName: string, args: Record<string, unknown>) => Promise<unknown>,
 *   logger?: (message: string) => void,
 *   cacheDir?: string,
 * }} opts
 * @returns {Promise<{ attempted: number, linked: number, totalPairCount: number, capped: boolean }>}
 */
export async function autoLinkReferencedEntities({
  referencedEntities,
  conversationId,
  mcpInvokeFn = mcpInvoke,
  logger = logHook,
  cacheDir = getAutoLinkCacheDir(),
} = {}) {
  if (!Array.isArray(referencedEntities) || referencedEntities.length < 2) {
    return { attempted: 0, linked: 0, totalPairCount: 0, capped: false };
  }

  const autoLinkedPairs = readAutoLinkedPairs(cacheDir, conversationId);
  const { pairs, totalPairCount } = enumerateAutoLinkPairs(referencedEntities);
  const capped = totalPairCount > AUTO_EDGE_MAX_PAIRS_PER_TURN;
  let linked = 0;
  let mutated = false;

  if (capped) {
    logger(
      `[para-context-hook] auto-link cap hit: ${referencedEntities.length} entities -> 10 of ${totalPairCount} pairs linked`,
    );
  }

  for (const pair of pairs) {
    if (autoLinkedPairs.has(pair.pairKey)) {
      continue;
    }

    try {
      await mcpInvokeFn('knowledge_graph', {
        op: 'link',
        from_id: pair.fromId,
        to_id: pair.toId,
        edge_type: AUTO_EDGE_TYPE,
        strength: AUTO_EDGE_STRENGTH,
        source: 'inferred',
        conversation_id: conversationId,
      });
      autoLinkedPairs.add(pair.pairKey);
      linked++;
      mutated = true;
    } catch (err) {
      logger(
        `[para-context-hook] auto-link failed for ${pair.pairKey}: ${err?.message || err}`,
      );
    }
  }

  if (mutated && conversationId) {
    writeAutoLinkedPairs(cacheDir, conversationId, autoLinkedPairs);
  }

  return { attempted: pairs.length, linked, totalPairCount, capped };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  let inputData = '';

  for await (const chunk of process.stdin) {
    inputData += chunk;
  }

  let input;
  try {
    input = JSON.parse(inputData);
  } catch {
    process.stdout.write(JSON.stringify({}));
    process.exit(0);
  }

  process.stderr.write(`[para-context-hook] Fired: event=${input.hook_event_name || 'unknown'}\n`);

  // Only handle UserPromptSubmit
  if (input.hook_event_name !== 'UserPromptSubmit') {
    process.stdout.write(JSON.stringify({}));
    process.exit(0);
  }

  // Build PARA state (cached, single scan)
  const state = buildParaState();

  // Phase 1: Ambient context (always-on)
  const parts = [
    getDateTimeContext(),
    formatParaSnapshot(state),
    getSessionContext(input),
  ];

  // Phase 2: Classification + conditional reminders
  const classifications = classifyMessage(input.prompt, state.entities);
  const referencedEntities = collectReferencedParaEntities(input.prompt, classifications);
  await autoLinkReferencedEntities({
    referencedEntities,
    conversationId: resolveConversationId(input),
  });
  const conditionalReminders = evaluateConditions(state, input, classifications);

  if (conditionalReminders.length > 0) {
    parts.push(...conditionalReminders);
  }

  // Phase 1B: Always-on reminders (bulk-loaded from system-reminders)
  // Use PROMPTS_DIR (resolved via __dirname in context/rendering.mjs) — NOT CLAUDE_CONFIG_DIR
  // which points to the per-session dir that has no system-reminders/ symlink.
  try {
    if (PROMPTS_DIR) {
      const allReminders = loadAllReminderTemplates(PROMPTS_DIR);
      const SKIP_NAMES = new Set([
        'awareness-datetime',
        'awareness-para-snapshot',
        'awareness-session-context',
      ]);
      for (const reminder of allReminders) {
        if (reminder.trigger === 'always' && !SKIP_NAMES.has(reminder.name)) {
          parts.push(reminder.body);
        }
      }
    }
  } catch {
    // Fail silently — always-on reminders are nice-to-have
  }

  // Phase 3A: Canvas media context (fires when frontend passes canvasContext)
  if (input.canvasContext && input.canvasContext.activeWidget) {
    const w = input.canvasContext.activeWidget;
    const rendered = renderReminder('canvas-media-context', {
      MEDIA_TYPE: w.type || 'file',
      FILE_PATH: w.filePath || 'unknown',
      FILE_NAME: w.fileName || 'unknown',
    });
    if (rendered) parts.push(rendered);
  }

  // Phase 5: Conditional feature-guidance prompts (lazy-loaded from system-reminders)
  const msg = (input.prompt || '').toLowerCase();

  // Scheduling guidance -- only when user mentions cron/schedule/automate
  if (input.prompt && SCHEDULING_KEYWORDS.test(input.prompt)) {
    const rendered = renderReminder('scheduling-guidance', {});
    if (rendered) parts.push(rendered);
  }

  // Media generation guidance -- when user mentions image/video creation
  if (input.prompt && MEDIA_KEYWORDS.test(input.prompt)) {
    const rendered = renderReminder('media-generation', {});
    if (rendered) {
      // Append the resolved vault media path + list_media hint so the agent
      // never fabricates a `~/Orion/vaults/.../Resources/media/` path. The
      // fact-block is empty (no-op) when no vault is active. Appended at the
      // end of the reminder body -- never mid-template -- to keep it well-formed.
      parts.push(rendered + buildMediaVaultFactBlock());
    }
  }

  // Phase 5B: Onboarding context -- when user is going through the tour
  const onboardingName = process.env.ORION_ONBOARDING_NAME;
  const onboardingSteps = process.env.ORION_ONBOARDING_STEPS;
  if (onboardingName) {
    const rendered = renderReminder('onboarding-walkthrough', {
      DISPLAY_NAME: onboardingName,
      COMPLETED_STEPS: onboardingSteps || 'none',
    });
    if (rendered) parts.push(rendered);
  }

  // Canvas guidance -- only when user mentions canvas/dashboard/render
  if (input.prompt && CANVAS_KEYWORDS.test(input.prompt)) {
    const rendered = renderReminder('canvas-usage', {});
    if (rendered) parts.push(rendered);
  }

  // Connected services guidance -- only when user mentions external services
  if (input.prompt && SERVICES_KEYWORDS.test(input.prompt)) {
    const rendered = renderReminder('connected-services', {});
    if (rendered) parts.push(rendered);
  }

  // Connected service proactive awareness -- productivity-adjacent topics
  // TODO: Re-enable when MCP-based connection list is available as env var


  // Phase 3C: Context budget critical (enhanced warning for >90% usage)
  if (input.tokenUsage && input.tokenUsage.usedPercent > 90) {
    const rendered = renderReminder('context-budget-critical', {
      USED_PERCENT: String(Math.round(input.tokenUsage.usedPercent)),
      SUGGESTION: 'Consider wrapping up the current task',
    });
    if (rendered) parts.push(rendered);
  }

  // Dedup guard: list known entity slugs to prevent duplicate creation
  const dedupGuard = formatDeduplicationGuard(state);
  if (dedupGuard) {
    parts.push(dedupGuard);
  }

  // Agent state awareness: inject recent PARA agent activity (cached 30s).
  // Phase 3 · 3f — sourced from the first-class `para_task_runs` table instead
  // of regex-scraping the retired `.orion/agent-states/*.md` Post-it files.
  const agentActivity = getRecentAgentActivity();
  if (agentActivity) {
    parts.push(agentActivity);
  }

  // Auto-archive suggestion: check for review-due flag from weekly review cron
  // Flag is cleared after first display to prevent nagging on every message.
  try {
    const reviewFlagPath = join(ORION_DIR, '.orion', 'para-review-due.json');
    const flagContent = readFileSync(reviewFlagPath, 'utf-8');
    const flag = JSON.parse(flagContent);
    if (flag && flag.score != null && !flag.shown) {
      const parts2 = [];
      if (flag.score < 60) {
        parts2.push(`Vault health score is ${flag.score}/100 — consider running /vault-audit.`);
      }
      if (flag.staleCount > 5) {
        parts2.push(`${flag.staleCount} entities are stale (30+ days) — consider archiving inactive items.`);
      }
      if (parts2.length > 0) {
        parts.push(parts2.join(' '));
        // Mark as shown so it doesn't nag on subsequent messages
        try {
          writeFileSync(reviewFlagPath, JSON.stringify({ ...flag, shown: true }));
        } catch { /* best effort */ }
      }
    }
  } catch {
    // Flag doesn't exist or is malformed — skip
  }

  // Unified project dir: SDK provides `cwd` = effectiveCwd (user project dir or vault root).
  // Treat vault root as "no active project" -- only subdirectories are projects.
  const rawCwd = input.cwd || process.env.ORION_ACTIVE_PROJECT_DIR || null;
  const activeProjectDir = (rawCwd && rawCwd !== ORION_DIR) ? rawCwd : null;

  // Memory context (Epic 6 -- enhanced FTS5 with entity boosting + recency)
  const memoryCtx = getMemoryContext(input.prompt, activeProjectDir);
  if (memoryCtx) {
    parts.push(memoryCtx);
  }

  // User preferences (cached, from memory_chunks USER_PREFERENCE entries)
  const prefsCtx = getUserPreferences();
  if (prefsCtx) {
    parts.push(prefsCtx);
  }

  // Async enrichment from prior turn (Phase 3 -- hybrid vector+FTS results)
  const enrichmentCtx = getEnrichmentFromPriorTurn(input.conversationId);
  if (enrichmentCtx) {
    parts.push(enrichmentCtx);
  }

  // Project-Session Context Binding: inject active project directory
  // NOTE: process.cwd() returns the sidecar's launch dir (orion-butler/), NOT the SDK's cwd.
  // The SDK's cwd option affects Claude Code's subprocess, not the sidecar process.
  // activeProjectDir is already defined above (from input.cwd || process.env fallback).
  const resolvedProjectDir = activeProjectDir ? resolve(activeProjectDir) : null;
  if (resolvedProjectDir && resolvedProjectDir.startsWith(ORION_DIR) && resolvedProjectDir !== ORION_DIR) {
    parts.push(`You are working in the project directory: ${resolvedProjectDir}\nAll file operations should be relative to this directory unless the user requests otherwise.`);

    // 2B: Project session context -- read the manifest (index.md/_meta.yaml)
    // for rich project metadata.
    try {
      const metaPath = resolveManifestPath(resolvedProjectDir);
      const metaContent = readFileSync(metaPath, 'utf-8');
      const meta = parseMetaFields(metaContent);
      const rendered = renderReminder('para-project-context', {
        PROJECT_NAME: meta.name || basename(resolvedProjectDir),
        PROJECT_STATUS: meta.status || 'unknown',
        PROJECT_DEADLINE: meta.deadline || 'none',
        PROJECT_PRIORITY: meta.priority || 'unset',
      });
      if (rendered) parts.push(rendered);

      // Inject external paths -- tells Claude where the actual code lives
      if (meta.externalPaths && meta.externalPaths.length > 0) {
        parts.push(`Project code locations: ${meta.externalPaths.join(', ')}`);
      }

      // Inject integrations -- tells Claude about linked platform accounts
      if (meta.integrations) {
        const pairs = Object.entries(meta.integrations)
          .map(([k, v]) => `${k}: ${v}`)
          .join(', ');
        parts.push(`Project integrations: ${pairs}`);
      }

      // Inject identifiers -- tells Claude about tracking numbers
      if (meta.identifiers) {
        const pairs = Object.entries(meta.identifiers)
          .map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`)
          .join(', ');
        parts.push(`Project identifiers: ${pairs}`);
      }

      // Inject canvas artifacts for this project
      const projId = meta.id || `proj_${meta.slug || basename(resolvedProjectDir)}`;
      const artifactCtx = getProjectArtifacts(projId);
      if (artifactCtx) {
        parts.push(artifactCtx);
      }

    } catch {
      // _meta.yaml missing or unreadable -- gracefully skip
    }

    // Metadata extraction guidance -- when user mentions external paths, platforms, or tracking numbers
    // Keywords EXCLUDE jira/linear/notion/slack (handled by SERVICES_KEYWORDS above) to avoid double injection.
    const METADATA_KEYWORDS = /\b(github|figma|gitlab|bitbucket|confluence|trello|asana|uscis|receipt number|policy number|account number|tracking number|case number|member(?:ship)? (?:id|number)|repo(?:sitory)?|codebase|source code|code.*lives|working directory|project.*folder)\b/i;
    if (input.prompt && METADATA_KEYWORDS.test(input.prompt)) {
      const rendered = renderReminder('para-metadata-extraction', {});
      if (rendered) parts.push(rendered);
    }
  }

  const additionalContext = parts.join('\n');

  const output = {
    hookSpecificOutput: {
      hookEventName: 'UserPromptSubmit',
      additionalContext,
    },
  };

  process.stderr.write(`[para-context-hook] Output: ${parts.length} context parts, ${additionalContext.length} chars\n`);
  process.stdout.write(JSON.stringify(output));
}

// Only run when executed directly (not imported by tests).
// Detect direct execution by checking if process.argv[1] matches this file.
// Cannot use VITEST env guard because subprocess tests (execSync) inherit it.
const _thisFile = new URL(import.meta.url).pathname;
const _isDirectExecution = process.argv[1] && (
  process.argv[1] === _thisFile ||
  process.argv[1].endsWith('/para-context-hook.mjs')
);

if (_isDirectExecution) {
  main().catch((err) => {
    process.stderr.write(`[para-context-hook] Error: ${err.message}\n`);
    process.stdout.write(JSON.stringify({}));
    process.exit(0);
  });
}

// ---------------------------------------------------------------------------
// Exports -- backward compatibility for tests importing from this file
// ---------------------------------------------------------------------------

export {
  // From para-snapshot.mjs
  scanEntityDir,
  scanContacts,
  buildParaState,
  formatParaSnapshot,
  parseMetaFields,
  extractKeywords,
  formatDeduplicationGuard,
  // From reminders.mjs
  classifyMessage,
  evaluateConditions,
  // From rendering.mjs
  renderReminder,
  // From entity-context.mjs
  loadEntityClaudeMd,
  parseContactCard,
  formatContactCard,
};
