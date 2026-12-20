/**
 * PARA Operations
 *
 * Core implementation for all PARA entity, capture, and context operations.
 * All vault paths are resolved via getOrionHome() — NEVER hardcoded.
 * YAML mutations use the `yaml` npm package (parse/stringify) — NEVER regex.
 *
 * Each operation is an exported async function following the (invoke, log, args) pattern.
 * - invoke: Invoke bridge function for Rust IPC (DB operations)
 * - log: Logging function
 * - args: Operation-specific arguments (validated by schemas.mjs)
 *
 * Filesystem operations are performed directly (sidecar has FS access).
 * DB index updates go through the invoke bridge to Rust.
 */

import { join, dirname, basename, resolve, sep, isAbsolute, relative } from 'path';
import { createHash, randomUUID } from 'crypto';
import { existsSync, mkdirSync, writeFileSync, readFileSync, renameSync } from 'fs';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { getOrionHome, requireVaultRoot } from '../lib/paths.mjs';
import { ENTITY_TYPES, toSlug, generateId } from './constants.mjs';
// VAL-1B-CLICRON: route the PARA entity manifest READS through the both-format
// reader so an `index.md` (frontmatter fence + markdown body) resolves the same
// as a legacy `_meta.yaml`.
//
// VAL-1C: the create/update/archive WRITE paths now emit `index.md` for FRESH
// entities and rewrite the EXISTING manifest format (index.md if present, else
// legacy _meta.yaml) on update/archive — the both-format WRITE counterpart of
// the both-format READ re-routes. `splitFrontmatter` is the block-aware splitter
// used to carve the YAML fence off an `index.md` so the markdown body is
// preserved byte-for-byte on rewrite. (The contact/preferences `parseYaml` calls
// are NOT entity manifests.)
import { readManifest, splitFrontmatter } from './manifest-frontmatter.mjs';
import { enqueueVaultIndexMaintenance } from '../vault-index/reconcile-queue.mjs';
import { normalizeRelativePath } from '../vault-index/ignore-rules.mjs';

/**
 * Resolve a PARA entity's manifest path, preferring the new `index.md` over the
 * legacy `_meta.yaml`. Returns null when neither exists.
 * @param {string} entityDir
 * @returns {string|null}
 */
function resolveManifestPath(entityDir) {
  const indexPath = join(entityDir, 'index.md');
  if (existsSync(indexPath)) return indexPath;
  const metaPath = join(entityDir, '_meta.yaml');
  if (existsSync(metaPath)) return metaPath;
  return null;
}

const PAGE_VERSION_DIFF_LIMIT_BYTES = 4096;
const PAGE_VERSION_DIFF_LINE_LIMIT = 60;
const PAGE_VERSION_TRUNCATED_MARKER = '... (truncated; diff exceeded 4KB)';

function sha256Text(text) {
  return createHash('sha256').update(text, 'utf-8').digest('hex');
}

/**
 * VAL-003: fire the enqueue-only `index_path` reindex signal (AD1) for a file
 * a CLI op just wrote, so its body is searchable on the next query. Fail-soft +
 * fire-and-forget — a signal failure must NEVER break the (already-completed)
 * file write. Used by capture ops whose Rust invoke does NOT itself enqueue a
 * path reindex (e.g. captureDecision writes a Resources file with no entity CRUD).
 *
 * @param {function|null|undefined} invoke - Memory-invoke bridge `(command, args) => Promise`.
 * @param {string} path - Absolute path of the written file.
 * @param {object} [opts]
 * @param {string} [opts.source] - Index source tag (e.g. 'para').
 * @param {string} [opts.entityType] - Entity type hint (e.g. 'decision', 'contact').
 */
function signalReindex(invoke, path, { source = 'para', entityType } = {}) {
  if (typeof invoke !== 'function' || !path) return;
  try {
    Promise.resolve(
      invoke('index_path', { path, source, entityType }),
    ).catch(() => {});
  } catch {
    // synchronous throw from a misbehaving bridge — ignore (fail-soft)
  }
}

function bundlePathForVaultRelativePath(relPath) {
  const parts = normalizeRelativePath(relPath).split('/').filter(Boolean);
  if (parts.length === 0) return null;
  if (parts[0] === 'Archive' && parts.length >= 4) return parts.slice(0, 4).join('/');
  if (parts.length >= 3) return `${parts[0]}/${parts[1]}`;
  if (parts.length === 2 && !parts[1].includes('.')) return `${parts[0]}/${parts[1]}`;
  return parts[0];
}

function enqueueVaultIndexChange(targetPath, event = {}) {
  const vaultRoot = getOrionHome();
  if (!vaultRoot || !targetPath) return;
  const relPath = normalizeRelativePath(relative(vaultRoot, targetPath));
  if (!relPath || relPath.startsWith('..')) return;
  const bundlePath = bundlePathForVaultRelativePath(relPath);
  if (!bundlePath) return;
  try {
    enqueueVaultIndexMaintenance(vaultRoot, {
      kind: 'file_updated',
      ...event,
      path: relPath,
      bundlePath,
    });
  } catch {
    // Queueing is best-effort; successful PARA writes must not fail afterward.
  }
}

function splitLines(text) {
  return text.length === 0 ? [] : text.split('\n');
}

function truncateDiffSnippet(diffText) {
  if (Buffer.byteLength(diffText, 'utf8') <= PAGE_VERSION_DIFF_LIMIT_BYTES) {
    return diffText;
  }

  const lines = diffText.split('\n').slice(0, PAGE_VERSION_DIFF_LINE_LIMIT);
  let truncated = `${lines.join('\n')}\n${PAGE_VERSION_TRUNCATED_MARKER}`;
  while (
    lines.length > 0 &&
    Buffer.byteLength(truncated, 'utf8') > PAGE_VERSION_DIFF_LIMIT_BYTES
  ) {
    lines.pop();
    truncated = `${lines.join('\n')}\n${PAGE_VERSION_TRUNCATED_MARKER}`;
  }
  return truncated;
}

function buildDiffSnippet(previousContent, nextContent) {
  const previousLines = splitLines(previousContent);
  const nextLines = splitLines(nextContent);

  let prefix = 0;
  while (
    prefix < previousLines.length &&
    prefix < nextLines.length &&
    previousLines[prefix] === nextLines[prefix]
  ) {
    prefix += 1;
  }

  let previousSuffix = previousLines.length - 1;
  let nextSuffix = nextLines.length - 1;
  while (
    previousSuffix >= prefix &&
    nextSuffix >= prefix &&
    previousLines[previousSuffix] === nextLines[nextSuffix]
  ) {
    previousSuffix -= 1;
    nextSuffix -= 1;
  }

  const removed = previousLines.slice(prefix, previousSuffix + 1);
  const added = nextLines.slice(prefix, nextSuffix + 1);
  const startLine = prefix + 1;

  const diffLines = [
    '--- previous',
    '+++ current',
    `@@ -${startLine},${removed.length} +${startLine},${added.length} @@`,
    ...removed.map((line) => `-${line}`),
    ...added.map((line) => `+${line}`),
  ];

  return truncateDiffSnippet(diffLines.join('\n'));
}

async function recordClaudeMdVersion(invoke, claudeMdPath, newContent, previousContent = null) {
  const newHash = sha256Text(newContent);
  const latestHash = await invoke('page_version_latest_hash', { path: claudeMdPath });
  if (latestHash === newHash) return;

  await invoke('page_version_insert', {
    id: randomUUID(),
    path: claudeMdPath,
    hash: newHash,
    diffSnippet: previousContent == null ? null : buildDiffSnippet(previousContent, newContent),
  });
}

// ── Entity Operations ────────────────────────────────────────────────────

/**
 * List entities of a given type via DB query.
 * @param {function} invoke - Invoke bridge
 * @param {{type: string, filter?: {status?: string, areaId?: string}}} args
 */
export async function listEntities(invoke, { type, filter }) {
  if (type === 'all') {
    // Query all 3 types and merge
    const results = await Promise.all(
      ['project', 'area', 'resource'].map(async (t) => {
        const params = { type: t };
        if (filter?.status) params.status = filter.status;
        const result = await invoke('para_list_entities', params);
        // Tag each entity with its type
        const entities = (result?.entities || []).map(e => ({ ...e, entityType: t }));
        return entities;
      })
    );
    const all = results.flat().sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    return { entities: all, count: all.length, type: 'all' };
  }

  const params = { type };
  if (filter) {
    if (filter.status) params.status = filter.status;
    if (filter.areaId) params.areaId = filter.areaId;
  }
  return invoke('para_list_entities', params);
}

/**
 * Create a new PARA entity: directory + _meta.yaml + CLAUDE.md.
 * @param {function} invoke - Invoke bridge
 * @param {function} log - Logger
 * @param {{type: string, name: string, metadata?: Record<string, unknown>}} args
 */
export async function createEntity(invoke, log, { type, name, metadata }) {
  const config = ENTITY_TYPES[type];
  if (!config) {
    let hint = '';
    if (type === 'inbox') hint = "\n\nHint: Use 'orion para add-to-inbox' to add inbox items.";
    else if (type === 'archive') hint = "\n\nHint: Use 'orion para archive-entity <slug>' to archive.";
    throw new Error(`Invalid entity type: ${type}. Expected project, area, or resource.${hint}`);
  }

  const slug = toSlug(name);
  const id = generateId(config.prefix);
  const orionHome = requireVaultRoot();
  if (!orionHome) throw new Error('Cannot create entity: no active vault. Sign in first.');
  const entityDir = join(orionHome, config.dir, slug);

  if (existsSync(entityDir)) throw new Error(`Entity already exists: ${slug}`);

  // 1. Create directory structure
  mkdirSync(entityDir, { recursive: true });

  // 2. Write the manifest as a single `index.md` (frontmatter fence + body).
  //    VAL-1C: FRESH entities always get `index.md` — never `_meta.yaml` — so
  //    there is exactly ONE manifest per bundle (no dual manifest). The legacy
  //    `_meta.yaml` whole-file format is only emitted by update/archive when an
  //    EXISTING entity already carries one (see updateEntity/archiveEntity).
  const indexMd = buildIndexMd(type, { id, name, slug, ...metadata });
  writeFileSync(join(entityDir, 'index.md'), indexMd, 'utf-8');

  // 3. Scaffold CLAUDE.md — PROJECTS ONLY. Projects keep a separate working-
  //    context CLAUDE.md (SDK auto-loads it in project mode). Areas/Resources
  //    collapse to the single `index.md` (body carries their context) — no
  //    separate CLAUDE.md is written for non-projects (VAL-1C).
  if (type === 'project') {
    const claudeMd = scaffoldClaudeMd(type, name, metadata || {});
    const claudeMdPath = join(entityDir, 'CLAUDE.md');
    writeFileSync(claudeMdPath, claudeMd, 'utf-8');
    await recordClaudeMdVersion(invoke, claudeMdPath, claudeMd, null);
  }

  // 3b. Scaffold .claude/rules/ if template requested (projects only)
  if (type === 'project' && metadata?.template === 'full') {
    scaffoldProjectRules(entityDir);
  }

  // 4. DB index update via invoke bridge
  // Extract type-specific fields from metadata to pass as top-level invoke args
  const invokeArgs = { type, id, name, slug, path: entityDir, status: 'active' };

  if (metadata) {
    const projectFields = ['kind', 'priority', 'deadline', 'areaId', 'owner', 'goal', 'startDate', 'estimatedCompletion', 'progress', 'tags', 'heartbeatCadence', 'description'];
    const areaFields = ['reviewCadence', 'heartbeatCadence', 'tags', 'responsibility', 'goals', 'description'];
    const resourceFields = ['category', 'resourceType', 'sourceUrl', 'tags', 'description'];

    const typeFields = type === 'project' ? projectFields : type === 'area' ? areaFields : resourceFields;
    const remaining = { ...metadata };

    for (const f of typeFields) {
      if (f in metadata) {
        invokeArgs[f] = metadata[f];
        delete remaining[f];
      }
    }

    // Any leftover fields go into the metadata JSON blob
    if (Object.keys(remaining).length > 0) {
      invokeArgs.metadata = remaining;
    }
  }

  await invoke('para_upsert_entity', invokeArgs);

  enqueueVaultIndexChange(entityDir, { kind: 'entity_created', entityEvent: true });
  log(`[PARA] Created ${type}: ${name} (${slug})`);
  return { id, slug, name, path: entityDir };
}

/**
 * Update an existing entity's _meta.yaml and DB index.
 * @param {function} invoke - Invoke bridge
 * @param {function} log - Logger
 * @param {{slug: string, changes: Record<string, unknown>}} args
 */
export async function updateEntity(invoke, log, { slug, changes }) {
  // 1. Find entity on filesystem
  const { entityDir, type, currentMeta } = findEntityBySlug(slug);

  // 2. Write the format the entity ALREADY has (VAL-1C — no dual manifest).
  //    The READ already routes through readManifest (both-format) via
  //    findEntityBySlug, so re-detect the on-disk manifest and rewrite IT:
  //      - index.md present  -> mutate the FRONTMATTER, re-attach the ORIGINAL
  //        markdown body byte-for-byte (split via the block-aware splitter).
  //      - else _meta.yaml    -> whole-file YAML rewrite (legacy behavior).
  //    NEVER create an index.md next to an existing _meta.yaml.
  const manifestPath = resolveManifestPath(entityDir);
  const updatedMeta = { ...currentMeta, ...changes, updated_at: new Date().toISOString() };

  if (manifestPath && basename(manifestPath) === 'index.md') {
    // Preserve the markdown body exactly — only the fence changes.
    const { body } = splitFrontmatter(readFileSync(manifestPath, 'utf-8'));
    writeFileSync(manifestPath, `---\n${stringifyYaml(updatedMeta)}---\n${body}`, 'utf-8');
  } else {
    // Legacy `_meta.yaml` (or a manifest-less dir, defaulting to _meta.yaml):
    // whole-file rewrite, exactly the pre-migration behavior. This keeps live
    // _meta.yaml entities on _meta.yaml until the gated 1e cutover migrates them.
    const legacyPath = manifestPath || join(entityDir, '_meta.yaml');
    writeFileSync(legacyPath, stringifyYaml(updatedMeta), 'utf-8');
  }

  // 3. DB index update — pass id (required by Rust handler), not slug
  await invoke('para_update_entity', { id: currentMeta.id, type, changes });

  enqueueVaultIndexChange(entityDir, { kind: 'frontmatter_updated', frontmatterChanged: true });
  log(`[PARA] Updated ${type}: ${slug}`);
  return { slug, path: entityDir, ...updatedMeta };
}

/**
 * Build the agent-facing "open tasks need a decision" error message. The
 * agent must surface the choice to the USER (AI-with-you) — never pick
 * silently — then re-call with openTaskAction.
 */
function openTasksDecisionMessage(slug, openTasks) {
  const list = openTasks
    .slice(0, 10)
    .map((t) => `  - [${t.status}] ${t.title} (${t.id})`)
    .join('\n');
  const more = openTasks.length > 10 ? `\n  … and ${openTasks.length - 10} more` : '';
  return (
    `Project '${slug}' has ${openTasks.length} open task(s):\n${list}${more}\n\n` +
    `Archiving was NOT performed. Ask the user what to do with these tasks ` +
    `(do not decide for them), then retry with openTaskAction:\n` +
    `  - openTaskAction: 'archive' — freeze the open tasks with the project\n` +
    `  - openTaskAction: 'move' + moveToProjectId — re-parent them to a successor project`
  );
}

/**
 * Archive an entity: move to Archive/, update _meta.yaml, update DB.
 *
 * Open-tasks seam (projects): if the project has open tasks and no
 * `openTaskAction` was supplied, this throws BEFORE any write with the task
 * list — the agent must ask the user, then retry with the decision.
 *
 * @param {function} invoke - Invoke bridge
 * @param {function} log - Logger
 * @param {{slug: string, openTaskAction?: 'archive'|'move', moveToProjectId?: string}} args
 */
export async function archiveEntity(invoke, log, { slug, openTaskAction, moveToProjectId }) {
  // 1. Find entity (search Projects/, Areas/, Resources/)
  const { entityDir, type, category, currentMeta } = findEntityBySlug(slug);

  // 2. Open-tasks decision gate — BEFORE the manifest flip below, so an
  //    undecided archive leaves the manifest untouched.
  if (type === 'project' && !openTaskAction) {
    const check = await invoke('para_archive_entity_fs', {
      precheck: true,
      type,
      id: currentMeta.id,
    });
    const openTasks = (check && check.openTasks) || [];
    if (openTasks.length > 0) {
      throw new Error(openTasksDecisionMessage(slug, openTasks));
    }
  }

  // 3. Update the manifest status (parse -> modify -> serialize, NOT regex).
  //    READ routed through the both-format reader (VAL-1B-CLICRON). The status
  //    write-back preserves any markdown body so an index.md is not flattened to
  //    YAML (legacy _meta.yaml round-trips as before). Written IN PLACE here,
  //    BEFORE the move, so the updated manifest travels with the directory.
  const metaPath = resolveManifestPath(entityDir);
  let originalManifest = null;
  if (metaPath) {
    originalManifest = readFileSync(metaPath, 'utf-8');
    const { data, body, format } = readManifest(originalManifest);
    const meta = data || {};
    meta.status = 'archived';
    meta.archived_at = new Date().toISOString();
    meta.archived_from = category;
    if (format === 'index.md') {
      writeFileSync(metaPath, `---\n${stringifyYaml(meta)}---\n${body}`, 'utf-8');
    } else {
      writeFileSync(metaPath, stringifyYaml(meta), 'utf-8');
    }
  }

  // 4. SINGLE WRITER OF RECORD (RC3): the Rust bridge computes the canonical
  //    nested dest `Archive/<Category>/<YYYY-MM>/<slug>`, overwrite-guards,
  //    MOVES the directory, updates DB status/path + task cascade (open-tasks
  //    seam), reindexes, audits, and rolls the move back on DB failure. JS no
  //    longer does renameSync / dest / DB.
  const res = await invoke('para_archive_entity_fs', {
    type,
    id: currentMeta.id,
    sourcePath: entityDir,
    openTaskAction: openTaskAction || null,
    moveToProjectId: moveToProjectId || null,
  });

  // Race guard: a task created between the precheck and the archive re-raises
  // the decision. The dir was NOT moved — restore the manifest we flipped.
  if (res && res.needsDecision) {
    if (metaPath && originalManifest !== null) {
      try {
        writeFileSync(metaPath, originalManifest, 'utf-8');
      } catch {
        /* best-effort */
      }
    }
    throw new Error(openTasksDecisionMessage(slug, res.openTasks || []));
  }
  const newPath = (res && res.newPath) || null;

  enqueueVaultIndexChange(entityDir, { kind: 'entity_archived', entityEvent: true });
  enqueueVaultIndexChange(newPath, { kind: 'entity_archived', entityEvent: true });
  log(`[PARA] Archived ${type} "${slug}" from ${category}/ to Archive/`);
  return { slug, archivedFrom: category, newPath };
}

// ── Link Operations ─────────────────────────────────────────────────────

/**
 * Link two PARA entities (e.g., resource <-> project, resource <-> area).
 * Pure DB operation — no filesystem changes needed.
 * @param {function} invoke - Invoke bridge
 * @param {{fromId: string, toId: string, relationship?: string}} args
 */
export async function linkEntities(invoke, { fromId, toId, relationship }) {
  return invoke('para_link_entities', {
    fromId,
    toId,
    relationship,
  });
}

// ── Capture Operations ───────────────────────────────────────────────────

/**
 * Capture a decision as a markdown file in Resources/decisions/.
 * @param {function} invoke - Invoke bridge (unused for filesystem ops, kept for consistency)
 * @param {function} log - Logger
 * @param {{topic: string, content: string, context?: string}} args
 */
export async function captureDecision(invoke, log, { topic, content, context }) {
  const orionHome = requireVaultRoot();
  if (!orionHome) {
    log('[PARA] captureDecision skipped: no active vault');
    return { skipped: true, reason: 'no_vault' };
  }
  const decisionsDir = join(orionHome, 'Resources', 'decisions');
  mkdirSync(decisionsDir, { recursive: true });

  const date = new Date().toISOString().split('T')[0]; // YYYY-MM-DD
  const slug = toSlug(topic);
  const filename = `${date}-${slug}.md`;
  const filePath = join(decisionsDir, filename);

  // OKF typing (5.2c-c4): prepend a YAML frontmatter fence so the decision `.md`
  // carries `type: decision`. Built via stringifyYaml so a topic with a colon /
  // quote / special char is escaped (a raw `topic: ${topic}` would produce
  // invalid YAML). Decisions have NO strict code reader (only prompt
  // concept-refs), so the fence is safe; the body is preserved below verbatim.
  const md = [
    `---\n${stringifyYaml({ type: 'decision', topic, date })}---`,
    `# ${topic}`,
    '',
    `**Date:** ${date}`,
    context ? `**Context:** ${context}` : null,
    '',
    content,
    '',
  ].filter(Boolean).join('\n');

  writeFileSync(filePath, md, 'utf-8');
  // VAL-003: decisions live in Resources/ with NO entity CRUD invoke, so signal
  // the reindex queue explicitly (enqueue-only, fail-soft).
  signalReindex(invoke, filePath, { source: 'para', entityType: 'decision' });
  enqueueVaultIndexChange(filePath, { kind: 'file_added' });
  log(`[PARA] Decision captured: ${filename}`);
  return { filename, path: filePath };
}

/**
 * Capture or update a contact in Resources/contacts/.
 * @param {function} invoke - Invoke bridge
 * @param {function} log - Logger
 * @param {{name: string, details: Record<string, unknown>}} args
 */
export async function captureContact(invoke, log, { name, details }) {
  const orionHome = requireVaultRoot();
  if (!orionHome) {
    log('[PARA] captureContact skipped: no active vault');
    return { skipped: true, reason: 'no_vault' };
  }
  const contactsDir = join(orionHome, 'Resources', 'contacts');
  mkdirSync(contactsDir, { recursive: true });

  const slug = toSlug(name);
  const filePath = join(contactsDir, `${slug}.yaml`);
  const isUpdate = existsSync(filePath);

  // Build YAML
  const yaml = buildContactYaml(name, details, isUpdate ? filePath : null);
  writeFileSync(filePath, yaml, 'utf-8');

  // DB update (upsert into para_contacts)
  // Preserve existing ID on update to avoid INSERT OR REPLACE creating duplicate rows
  let id;
  if (isUpdate) {
    try {
      const existing = readManifest(readFileSync(filePath, 'utf-8')).data || {};
      id = existing?.id || generateId('contact_');
    } catch {
      id = generateId('contact_');
    }
  } else {
    id = generateId('contact_');
  }
  await invoke('para_upsert_contact', { id, name, slug, path: filePath, details });

  // VAL-003: para_upsert_contact updates the para_contacts DB row but does NOT
  // enqueue a body reindex of the contact card, so signal the reindex queue
  // explicitly (enqueue-only, fail-soft) for the written .yaml.
  signalReindex(invoke, filePath, { source: 'para', entityType: 'contact' });

  enqueueVaultIndexChange(filePath, { kind: isUpdate ? 'file_updated' : 'file_added' });
  log(`[PARA] Contact ${isUpdate ? 'updated' : 'created'}: ${slug}`);
  return { slug, path: filePath, action: isUpdate ? 'updated' : 'created' };
}

/**
 * Learn a user preference — store in Resources/preferences.yaml and memory DB.
 * Uses yaml library for serialization (NEVER string interpolation for YAML values).
 * @param {function} invoke - Invoke bridge
 * @param {function} log - Logger
 * @param {{key: string, value: string, context?: string}} args
 */
export async function learnPreference(invoke, log, { key, value, context }) {
  const orionHome = requireVaultRoot();
  if (!orionHome) {
    log('[PARA] learnPreference skipped: no active vault');
    return { skipped: true, reason: 'no_vault' };
  }
  const resourcesDir = join(orionHome, 'Resources');
  mkdirSync(resourcesDir, { recursive: true });
  const prefsPath = join(resourcesDir, 'preferences.yaml');

  // Parse existing preferences or start fresh, then serialize safely via yaml library
  let prefs = {};
  if (existsSync(prefsPath)) {
    prefs = parseYaml(readFileSync(prefsPath, 'utf-8')) || {};
  }
  // OKF typing (5.2c-c4): each preference entry carries `type: 'preference'`.
  // The ONLY readers of preferences.yaml are these two learnPreference writers
  // (sidecar + CLI), which re-parse only to merge (spread + overwrite by key) —
  // verified no reader iterates entries assuming a fixed shape, so the extra key
  // is safe. (The DB-side user_preferences table is separate and reads SQL rows.)
  prefs[key] = { type: 'preference', value, context: context || '', learned_at: new Date().toISOString() };
  writeFileSync(prefsPath, stringifyYaml(prefs), 'utf-8');

  // Also store in memory DB for semantic search
  await invoke('memory_store', {
    content: `User preference: ${key} = ${value}${context ? ` (${context})` : ''}`,
    memoryType: 'USER_PREFERENCE',
    tags: `preference,${key}`,
  });

  enqueueVaultIndexChange(prefsPath, { kind: 'file_updated' });
  log(`[PARA] Preference learned: ${key} = ${value}`);
  return { key, value, path: prefsPath };
}

// ── Context Operations ───────────────────────────────────────────────────

/**
 * Append session learnings to an entity's CLAUDE.md.
 * @param {function} invoke - Invoke bridge (unused, kept for consistency)
 * @param {function} log - Logger
 * @param {{entitySlug: string, learnings: string}} args
 */
export async function updateContext(invoke, log, { entitySlug, learnings }) {
  const { entityDir } = findEntityBySlug(entitySlug);
  const claudeMdPath = join(entityDir, 'CLAUDE.md');

  const timestamp = new Date().toISOString().split('T')[0];
  const entry = `\n## Session Learnings (${timestamp})\n\n${learnings}\n`;
  let previousContent = null;
  let nextContent;

  if (existsSync(claudeMdPath)) {
    previousContent = readFileSync(claudeMdPath, 'utf-8');
    nextContent = previousContent + entry;
    writeFileSync(claudeMdPath, nextContent, 'utf-8');
  } else {
    nextContent = `# ${entitySlug}\n${entry}`;
    writeFileSync(claudeMdPath, nextContent, 'utf-8');
  }
  await recordClaudeMdVersion(invoke, claudeMdPath, nextContent, previousContent);

  enqueueVaultIndexChange(claudeMdPath, { kind: 'file_updated' });
  log(`[PARA] Context updated for: ${entitySlug}`);
  return { entitySlug, path: claudeMdPath };
}

/**
 * Write a file into an entity's directory.
 * @param {function} invoke - Invoke bridge (unused, kept for consistency)
 * @param {function} log - Logger
 * @param {{entitySlug: string, content: string, filename: string}} args
 */
export async function fileToEntity(invoke, log, { entitySlug, content, filename }) {
  const { entityDir } = findEntityBySlug(entitySlug);

  // Block absolute paths in filename (Node join strips leading / but intent is malicious)
  if (isAbsolute(filename)) {
    throw new Error('Path traversal blocked: filename must stay within entity directory');
  }

  const filePath = join(entityDir, filename);

  // Path containment check — block traversal attacks (e.g., ../../../etc/passwd)
  const resolved = resolve(filePath);
  const resolvedBase = resolve(entityDir);
  if (!resolved.startsWith(resolvedBase + sep) && resolved !== resolvedBase) {
    throw new Error('Path traversal blocked: filename must stay within entity directory');
  }

  // Create parent dirs if needed (e.g., notes/research.md)
  const parentDir = dirname(filePath);
  if (parentDir !== entityDir) mkdirSync(parentDir, { recursive: true });

  const isClaudeMdWrite = basename(filePath) === 'CLAUDE.md';
  const previousContent =
    isClaudeMdWrite && existsSync(filePath) ? readFileSync(filePath, 'utf-8') : null;

  writeFileSync(filePath, content, 'utf-8');
  if (isClaudeMdWrite) {
    await recordClaudeMdVersion(invoke, filePath, content, previousContent);
  }
  enqueueVaultIndexChange(filePath, { kind: 'file_added' });
  log(`[PARA] File written: ${filePath}`);
  return { path: filePath };
}

// ── Inbox Operations ──────────────────────────────────────────────────

/**
 * Add an item to the Inbox: create a file in Inbox/ + insert DB row.
 * @param {function} invoke - Invoke bridge
 * @param {function} log - Logger
 * @param {{type: string, content: string, title?: string, source?: string, priorityScore?: number}} args
 */
export async function addToInbox(invoke, log, { type, content, title, source, priorityScore }) {
  const orionHome = requireVaultRoot();
  if (!orionHome) throw new Error('Cannot add to inbox: no active vault. Sign in first.');
  const inboxDir = join(orionHome, 'Inbox');
  mkdirSync(inboxDir, { recursive: true });

  const id = generateId('inbox_');
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const displayTitle = title || content.split('\n')[0].slice(0, 60).replace(/[^a-zA-Z0-9 -]/g, '');
  const slug = toSlug(displayTitle);
  const filename = `${timestamp}-${type}-${slug}.md`;
  const filePath = join(inboxDir, filename);

  // Build file content — use stringifyYaml for frontmatter to prevent YAML injection
  const frontmatter = {
    id,
    type,
    ...(source ? { source } : {}),
    ...(priorityScore != null ? { priority_score: priorityScore } : {}),
    created_at: new Date().toISOString(),
  };
  const fileContent = `---\n${stringifyYaml(frontmatter)}---\n\n${content}\n`;

  writeFileSync(filePath, fileContent, 'utf-8');

  // DB insert
  const metadata = JSON.stringify({ title: displayTitle });
  await invoke('para_add_inbox', {
    id,
    itemType: type,
    path: filePath,
    source: source || 'conversation',
    priorityScore,
    metadata,
  });

  enqueueVaultIndexChange(filePath, { kind: 'file_added' });
  log(`[PARA] Inbox item added: ${filename} (${type})`);
  return { id, filename, path: filePath, type };
}

/**
 * List inbox items from DB.
 * @param {function} invoke - Invoke bridge
 * @param {{processed?: boolean, type?: string, limit?: number}} args
 */
export async function listInbox(invoke, { processed, type, limit }) {
  const params = {};
  if (processed !== undefined) params.processed = processed;
  if (type) params.itemType = type;
  if (limit) params.limit = limit;
  return invoke('para_list_inbox', params);
}

/**
 * Mark an inbox item as processed. Optionally move its file to a target entity.
 * @param {function} invoke - Invoke bridge
 * @param {function} log - Logger
 * @param {{itemId: string, targetEntitySlug?: string}} args
 */
export async function processInboxItem(invoke, log, { itemId, targetEntitySlug }) {
  // Phase 8 / R5: triage is now "AI proposes -> you accept -> file via a TYPED
  // sink verb" (capture-resource for links, create-entity for notes,
  // manage_task for tasks). Filing is therefore the accepted verb's job —
  // process-inbox only MARKS the item done so it leaves the needs-review queue.
  // The old mechanical renameSync (raw `.md` -> <entity>/inbox/, untyped) is
  // gone: it produced an un-provenanced move, not a real filing. `manage_inbox
  // add` (live capture) and the para_process_inbox DB-mark are unchanged.
  const result = await invoke('para_process_inbox', { itemId, targetEntitySlug });
  log(`[PARA] Inbox item marked processed: ${itemId}`);
  return result;
}

// ── Helper Functions ─────────────────────────────────────────────────────

/**
 * Search Projects/, Areas/, Resources/, and Archive/ for a directory matching slug.
 * @param {string} slug - Entity slug to find
 * @returns {{entityDir: string, type: string, category: string, currentMeta: object}}
 * @throws {Error} If entity not found
 */
export function findEntityBySlug(slug) {
  const orionHome = getOrionHome();
  for (const [type, config] of Object.entries(ENTITY_TYPES)) {
    const dir = join(orionHome, config.dir, slug);
    if (existsSync(dir)) {
      const manifestPath = resolveManifestPath(dir);
      const currentMeta = manifestPath
        ? (readManifest(readFileSync(manifestPath, 'utf-8')).data ?? {})
        : {};
      return { entityDir: dir, type, category: config.dir, currentMeta };
    }
  }
  // Also check Archive/
  const archiveDir = join(orionHome, 'Archive', slug);
  if (existsSync(archiveDir)) {
    const manifestPath = resolveManifestPath(archiveDir);
    const currentMeta = manifestPath
      ? (readManifest(readFileSync(manifestPath, 'utf-8')).data ?? {})
      : {};
    return { entityDir: archiveDir, type: 'archive', category: 'Archive', currentMeta };
  }
  throw new Error(`Entity not found: ${slug}`);
}

/**
 * Generate starter CLAUDE.md content based on entity type.
 * @param {string} type - Entity type (project, area, resource)
 * @param {string} name - Entity display name
 * @param {object} [metadata] - Optional metadata (goal, responsibility, etc.)
 * @returns {string} CLAUDE.md content
 */
export function scaffoldClaudeMd(type, name, metadata = {}) {
  if (type === 'project') return scaffoldProjectClaudeMd(name, metadata);
  if (type === 'area') return scaffoldAreaClaudeMd(name, metadata);
  if (type === 'resource') return scaffoldResourceClaudeMd(name, metadata);
  return `# ${name}\n`;
}

function scaffoldProjectClaudeMd(name, meta) {
  const kind = meta.kind || 'general';
  const goal = meta.goal ? `${meta.goal}` : '<!-- What is this project trying to achieve? -->';

  switch (kind) {
    case 'software': return `# ${name}

## Goal

${goal}

## Tech Stack

<!-- Languages, frameworks, key dependencies -->

## Architecture

<!-- Key modules, data flow, important constraints -->

## Key Files

<!-- Entry points, config files, important modules -->

## Conventions

<!-- Project-specific rules that differ from global conventions -->

## Key Decisions

<!-- Captured automatically by Orion via capture_decision -->

## Learnings

<!-- Captured automatically by Orion via update_context -->
`;

    case 'writing': return `# ${name}

## Goal

${goal}

## Genre & Audience

<!-- Genre, target readership, age group, comparable works -->

## Structure

<!-- Chapters/sections outline, word count targets, narrative arc -->

## Voice & Style

<!-- Tone, reading level, POV, tense, style comparisons -->

## Research Sources

<!-- Reference materials, interviews, data to gather -->

## Key Decisions

<!-- Captured automatically by Orion via capture_decision -->

## Progress

<!-- Captured automatically by Orion via update_context -->
`;

    case 'business': return `# ${name}

## Goal

${goal}

## Market

<!-- Target market, TAM/SAM/SOM, competitors, positioning -->

## Revenue Model

<!-- Pricing, channels, unit economics, projections -->

## Key Metrics

<!-- KPIs, measurable goals with timeframes -->

## Milestones

<!-- Major milestones with target dates -->

## Team & Resources

<!-- Budget, team, tools, infrastructure needed -->

## Key Decisions

<!-- Captured automatically by Orion via capture_decision -->

## Learnings

<!-- Captured automatically by Orion via update_context -->
`;

    case 'learning': return `# ${name}

## Goal

${goal}

## Prerequisites

<!-- What the learner should already know -->

## Curriculum

<!-- Modules, lessons, topics in order -->

## Resources

<!-- Textbooks, videos, courses, practice environments -->

## Schedule

<!-- Study timeline, milestones, review cadence -->

## Assessment Criteria

<!-- How to measure progress, definition of done -->

## Progress

<!-- Captured automatically by Orion via update_context -->
`;

    case 'creative': return `# ${name}

## Goal

${goal}

## Medium & Tools

<!-- Art form, software/hardware, materials -->

## Style References

<!-- Inspiration, mood boards, comparable works -->

## Production Pipeline

<!-- Ideation → draft → iterate → polish → publish -->

## Key Decisions

<!-- Captured automatically by Orion via capture_decision -->

## Portfolio

<!-- Links to published/completed pieces -->
`;

    case 'event': return `# ${name}

## Goal

${goal}

## Date & Location

<!-- When, where, duration, venue details -->

## Timeline

<!-- Countdown milestones: booking, invites, setup, day-of -->

## Budget

<!-- Categories with estimates and actuals -->

## Vendors & Contacts

<!-- Service providers, contracts, key contacts -->

## Guest Management

<!-- Invitations, RSVPs, dietary needs, seating -->

## Contingency

<!-- Backup plans for weather, cancellation, no-shows -->
`;

    case 'research': return `# ${name}

## Goal

${goal}

## Research Question

<!-- Hypothesis, significance, scope -->

## Methodology

<!-- Approach, data collection methods, analysis techniques -->

## Data Sources

<!-- Where data comes from, access requirements -->

## Literature

<!-- Prior work, gaps in knowledge, theoretical framework -->

## Findings

<!-- Key results, observations (updated as research progresses) -->

## Key Decisions

<!-- Captured automatically by Orion via capture_decision -->
`;

    default: return `# ${name}

## Goal

${goal}

## Key Information

<!-- Important context, references, links -->

## Key Decisions

<!-- Captured automatically by Orion via capture_decision -->

## Learnings

<!-- Captured automatically by Orion via update_context -->
`;
  }
}

function scaffoldAreaClaudeMd(name, meta) {
  const responsibility = meta.responsibility || '<!-- What does this area cover? -->';
  return `# ${name}

## Responsibility

${responsibility}

## Patterns & Routines

<!-- Regular processes, review cadences, workflows -->

## Key Contacts

<!-- People involved in this area -->

## Key Information

<!-- Important context, references, links -->
`;
}

function scaffoldResourceClaudeMd(name, meta) {
  return `# ${name}

## Purpose

<!-- What is this resource for? Who uses it? -->

## Notes

<!-- Key information, summaries, references -->
`;
}

// ── Project Rules Seeding ───────────────────────────────────────────────

const SEED_RULES = [
  {
    filename: 'conventions.md',
    content: `# Coding Conventions

## Naming

- <!-- Naming conventions for this project -->

## Formatting

- <!-- Indentation, quotes, trailing commas -->

## Patterns

- <!-- Preferred patterns: composition, early returns, etc. -->

## Error Handling

- <!-- Error handling strategy for this project -->
`,
  },
  {
    filename: 'architecture.md',
    content: `# Architecture Constraints

## Module Boundaries

- <!-- How modules are organized and separated -->

## Layer Separation

- <!-- Which layers exist, what can import what -->

## Key Dependencies

- <!-- External dependencies and their roles -->
`,
  },
  {
    filename: 'debug-notes.md',
    content: `# Debug Notes

## Known Issues

- <!-- Document known bugs and workarounds -->

## Common Gotchas

- <!-- Environment-specific pitfalls, platform differences -->

## Debugging Tips

- <!-- Key log locations, diagnostic commands -->
`,
  },
  {
    filename: 'test-conventions.md',
    content: `# Test Conventions

## Framework

- <!-- Test runner, assertion library, config locations -->

## Structure

- <!-- File naming (*.test.ts? *.spec.ts?), directory layout -->

## Coverage

- <!-- Minimum thresholds, excluded files -->

## Best Practices

- <!-- Unit vs integration, mocking strategy -->
`,
  },
];

/**
 * Scaffold .claude/rules/ with seed rule files for a project entity.
 * Idempotent — skips files that already exist.
 * @param {string} entityDir - Absolute path to the project entity directory
 */
function scaffoldProjectRules(entityDir) {
  const rulesDir = join(entityDir, '.claude', 'rules');
  mkdirSync(rulesDir, { recursive: true });

  for (const rule of SEED_RULES) {
    const filePath = join(rulesDir, rule.filename);
    if (!existsSync(filePath)) {
      writeFileSync(filePath, rule.content, 'utf-8');
    }
  }
}

/**
 * Build a valid _meta.yaml string with correct field ordering.
 * Uses yaml library stringify — NEVER string interpolation.
 * @param {string} type - Entity type
 * @param {object} fields - Fields to include in meta
 * @returns {string} YAML string
 */
export function buildMetaYaml(type, fields) {
  const meta = {
    id: fields.id,
    name: fields.name,
    // OKF full fidelity (5.2c-c2): `title` is ADDITIVE alongside `name` — NOT a
    // rename. Readers + the DB upsert use `name`; `title` makes the doc a
    // canonical OKF concept-doc. Defaults to `name` when no explicit title.
    title: fields.title || fields.name,
    slug: fields.slug,
    type,
    status: fields.status || 'active',
    created_at: fields.created_at || new Date().toISOString(),
    updated_at: fields.updated_at || new Date().toISOString(),
  };

  // Shared optional
  if (fields.description) meta.description = fields.description;
  if (fields.tags) meta.tags = fields.tags;

  // Project-specific
  if (type === 'project') {
    if (fields.kind) meta.kind = fields.kind;
    if (fields.priority) meta.priority = fields.priority;
    if (fields.deadline) meta.deadline = fields.deadline;
    if (fields.areaId || fields.area_id) meta.area_id = fields.areaId || fields.area_id;
    if (fields.owner) meta.owner = fields.owner;
    if (fields.goal) meta.goal = fields.goal;
    if (fields.startDate || fields.start_date) meta.start_date = fields.startDate || fields.start_date;
    if (fields.estimatedCompletion || fields.estimated_completion) meta.estimated_completion = fields.estimatedCompletion || fields.estimated_completion;
    if (fields.progress != null) meta.progress = fields.progress;
    if (fields.heartbeatCadence || fields.heartbeat_cadence) meta.heartbeat_cadence = fields.heartbeatCadence || fields.heartbeat_cadence;
  }

  // Area-specific
  if (type === 'area') {
    if (fields.reviewCadence || fields.review_cadence) meta.review_cadence = fields.reviewCadence || fields.review_cadence;
    if (fields.heartbeatCadence || fields.heartbeat_cadence) meta.heartbeat_cadence = fields.heartbeatCadence || fields.heartbeat_cadence;
    if (fields.responsibility) meta.responsibility = fields.responsibility;
    if (fields.goals) meta.goals = fields.goals;
  }

  // Resource-specific
  if (type === 'resource') {
    if (fields.category) meta.category = fields.category;
    // OKF validity (5.2c-c2-sharp-edge): the frontmatter `type` must stay the
    // ENTITY type (`resource`). The resource SUB-type (article/video/…) goes to
    // a distinct `resource_type` field instead of overwriting `type`. The DB
    // index reads `resourceType` from the structured invoke arg (createEntity
    // L220), NOT this frontmatter — verified no reader depends on the old
    // overwrite (para-formatters reads the DB entity object, not the manifest).
    if (fields.resourceType) meta.resource_type = fields.resourceType;
    if (fields.sourceUrl || fields.source_url) meta.source_url = fields.sourceUrl || fields.source_url;
  }

  return stringifyYaml(meta);
}

/**
 * VAL-1C: Build a valid `index.md` string — a leading `---` YAML frontmatter
 * fence (IDENTICAL field ordering + validation to {@link buildMetaYaml}) + a
 * markdown body. This is the new single-manifest format for FRESH PARA entities.
 *
 * The frontmatter is produced by delegating to `buildMetaYaml` (so the two
 * builders can never drift), then wrapped in `---\n{yaml}---\n{body}`.
 * `stringifyYaml` always ends with a trailing `\n`, so the closing fence sits
 * on its own line and the document round-trips through {@link readManifest}
 * (format `index.md`) with the body intact.
 *
 * @param {string} type - Entity type (project, area, resource)
 * @param {object} fields - Fields to include in frontmatter (same shape as buildMetaYaml)
 * @param {string} [body] - Markdown body. Defaults to a minimal valid scaffold
 *   (`# {name}\n\n{description or ''}\n`).
 * @returns {string} `index.md` content (frontmatter fence + body)
 */
export function buildIndexMd(type, fields, body) {
  const frontmatter = buildMetaYaml(type, fields);
  const scaffold = body != null ? body : buildIndexMdScaffold(type, fields);
  return `---\n${frontmatter}---\n${scaffold}`;
}

/**
 * Build the default `index.md` body scaffold (5.2c-c3) — a minimal-but-richer
 * structured concept-doc starter. Mirrors the section conventions in
 * `prompts/system-reminders/para-entity-templates.md` (one or two
 * type-appropriate starter section headers). The runtime bundle-contents
 * listing is a SEPARATE concern — this is creation-time scaffolding only, with
 * empty placeholder sections the agent fills in.
 *
 * Round-trips through {@link readManifest} (the body is never parsed as data).
 *
 * @param {string} type - Entity type (project, area, resource)
 * @param {object} fields - At least `{ name, description? }`
 * @returns {string} markdown body (no frontmatter fence)
 */
function buildIndexMdScaffold(type, fields) {
  const head = `# ${fields.name}\n\n${fields.description ? `${fields.description}\n\n` : ''}`;
  // One type-appropriate starter section header per the entity-templates
  // conventions. Empty placeholders are intentional (the agent fills them).
  const sections = type === 'project'
    ? ['## Purpose', '## Success criteria']
    : type === 'area'
      ? ['## Purpose', '## Current focus']
      : ['## Topic', '## Key takeaways'];
  return `${head}${sections.map((s) => `${s}\n`).join('\n')}`;
}

/**
 * Build contact YAML, merging with existing data if updating.
 * Uses yaml library for serialization — safe for values with special chars.
 * @param {string} name - Contact name
 * @param {Record<string, unknown>} details - Contact details
 * @param {string|null} existingPath - Path to existing file (null for new contacts)
 * @returns {string} YAML string
 */
export function buildContactYaml(name, details, existingPath) {
  let existing = {};
  let existingBody = "";
  if (existingPath) {
    try {
      const read = readManifest(readFileSync(existingPath, 'utf-8'));
      existing = read.data || {};
      existingBody = read.body || "";
    } catch {
      // If parse fails, start fresh
    }
  }

  const cleanDetails = Object.fromEntries(
    Object.entries(details || {}).filter(([key]) => !key.startsWith('__')),
  );
  const contact = {
    // OKF typing (5.2c-c4): the contact card carries `type: contact` (the ENTITY
    // type). Set last so it always wins for the frontmatter type, even if a
    // caller passes a `details.type` sub-type (person/org). The DB-significant
    // person/org sub-type still flows through the separate `para_upsert_contact`
    // path (`details.type || 'person'`), which is untouched. `parseContactCard`
    // already reads a `type:` field per-field, so this is safe + expected.
    type: 'contact',
    ...existing,
    name,
    ...cleanDetails,
    updated_at: new Date().toISOString(),
  };

  // Entity type always wins over any caller/existing sub-type for the manifest.
  contact.type = 'contact';

  if (!existing.created_at) {
    contact.created_at = new Date().toISOString();
  }

  const body = buildContactDossierBody(name, contact, existingBody);
  return `---\n${stringifyYaml(contact)}---\n\n${body}`;
}

const CONTACT_DOSSIER_SECTIONS = [
  {
    title: "State",
    keys: ["state", "facts", "hard_facts", "bio", "notes"],
  },
  {
    title: "What They Believe",
    keys: ["beliefs", "believes", "what_they_believe", "opinions"],
  },
  {
    title: "What They're Building",
    keys: ["building", "what_theyre_building", "projects"],
  },
  {
    title: "What Motivates Them",
    keys: ["motivations", "motivates", "what_motivates_them", "ambition"],
  },
  {
    title: "Hobby Horses",
    keys: ["hobby_horses", "hobbyHorses", "recurring_themes", "interests"],
  },
  {
    title: "Assessment",
    keys: ["assessment"],
  },
  {
    title: "Trajectory",
    keys: ["trajectory", "arc"],
  },
  {
    title: "Network",
    keys: ["network", "connections"],
  },
  {
    title: "Open Threads",
    keys: ["open_threads", "openThreads", "next_steps"],
  },
];

const EMPTY_DOSSIER_SECTION = "[No data yet]";

/**
 * Build the human-readable contact dossier body. The frontmatter remains flat
 * for the DB/UI index; this markdown is the rich second-brain surface.
 *
 * @param {string} name
 * @param {Record<string, unknown>} contact
 * @param {string} existingBody
 * @returns {string}
 */
export function buildContactDossierBody(name, contact, existingBody = "") {
  const lines = [`<!-- Dossier for ${name} -->`, ""];

  for (const section of CONTACT_DOSSIER_SECTIONS) {
    const value = firstMeaningful([
      valueFromKeys(contact, section.keys),
      extractExistingDossierSection(existingBody, section.title),
    ]);
    lines.push(`## ${section.title}`, "", value || EMPTY_DOSSIER_SECTION, "");
  }

  const timeline = firstMeaningful([
    formatTimeline(contact.timeline),
    extractExistingTimeline(existingBody),
  ]);

  lines.push("---", "", "## Timeline", "", timeline || EMPTY_DOSSIER_SECTION, "");
  return lines.join("\n");
}

function valueFromKeys(source, keys) {
  for (const key of keys) {
    const value = formatDossierValue(source?.[key]);
    if (value) return value;
  }
  return "";
}

function firstMeaningful(values) {
  for (const value of values) {
    const text = typeof value === "string" ? value.trim() : "";
    if (text && text !== EMPTY_DOSSIER_SECTION) return text;
  }
  return "";
}

function formatDossierValue(value) {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) {
    const items = value.map((item) => formatDossierValue(item)).filter(Boolean);
    return items.length > 0 ? items.map((item) => `- ${item.replace(/^\s*-\s+/, "")}`).join("\n") : "";
  }
  if (typeof value === "object") {
    return Object.entries(value)
      .map(([key, nested]) => {
        const text = formatDossierValue(nested);
        return text ? `- **${humanizeKey(key)}:** ${text.replace(/\n/g, "\n  ")}` : "";
      })
      .filter(Boolean)
      .join("\n");
  }
  const text = String(value).trim();
  return text.length > 0 ? text : "";
}

function formatTimeline(value) {
  if (!value) return "";
  const entries = Array.isArray(value) ? value : [value];
  return entries
    .map((entry) => {
      if (typeof entry === "string") return entry.trim();
      if (!entry || typeof entry !== "object") return "";
      const date = String(entry.date || entry.when || "").trim();
      const event = String(entry.event || entry.text || entry.note || "").trim();
      const source = String(entry.source || entry.provenance || "").trim();
      if (!date && !event) return "";
      const prefix = date ? `**${date}** | ` : "";
      const suffix = source ? ` [Source: ${source}]` : "";
      return `- ${prefix}${event || "Update"}${suffix}`;
    })
    .filter(Boolean)
    .join("\n");
}

function extractExistingDossierSection(body, title) {
  if (!body) return "";
  const pattern = new RegExp(
    `(?:^|\\n)## ${escapeRegExp(title)}\\n\\n?([\\s\\S]*?)(?=\\n## |\\n---\\n|$)`,
  );
  const match = body.match(pattern);
  return match ? match[1].trim() : "";
}

function extractExistingTimeline(body) {
  if (!body) return "";
  const match = body.match(/(?:^|\n)## Timeline\n\n?([\s\S]*?)$/);
  return match ? match[1].trim() : "";
}

function humanizeKey(key) {
  return String(key)
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (m) => m.toUpperCase());
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
