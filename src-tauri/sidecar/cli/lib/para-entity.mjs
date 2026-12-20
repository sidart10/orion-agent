/**
 * PARA Entity CRUD (CLI)
 *
 * Filesystem + SQLite operations for PARA entity create/update/archive.
 * All functions accept `db` (DatabaseSync) as first argument for DI testability.
 * Vault root is passed explicitly — NEVER resolved via getOrionHome().
 *
 * Used by `orion para create-entity|update-entity|archive-entity` commands.
 */

import { join } from 'path';
import { randomUUID } from 'crypto';
import { existsSync, readFileSync, mkdirSync, writeFileSync, renameSync, rmSync } from 'fs';
import { stringify as stringifyYaml } from 'yaml';
import { ENTITY_TYPES, toSlug, generateId } from '../../para/constants.mjs';
import { buildIndexMd, scaffoldClaudeMd } from '../../para/operations.mjs';
// VAL-1B-CLICRON: route the manifest READ through the both-format reader so an
// `index.md` (frontmatter fence + markdown body) is parsed identically to a
// legacy `_meta.yaml`. The WRITE-back below (archiveEntity re-serialize) is a
// 1c concern; for now it preserves any markdown body so an index.md is not
// flattened to YAML.
import { readManifest, splitFrontmatter } from '../../para/manifest-frontmatter.mjs';

/**
 * Resolve an entity's manifest path, preferring the new `index.md` over the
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

// ---------------------------------------------------------------------------
// Entity table mapping (matches Rust entity_table())
// ---------------------------------------------------------------------------

const ENTITY_TABLES = {
  project: 'para_projects',
  area: 'para_areas',
  resource: 'para_resources',
};

// ---------------------------------------------------------------------------
// Seed rules for project template='full' (duplicated from operations.mjs
// because scaffoldProjectRules is not exported)
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Lookup
// ---------------------------------------------------------------------------

/**
 * Search PARA categories for an entity directory matching the given slug.
 *
 * @param {string} slug - Entity slug to find
 * @param {string} vaultRoot - Absolute path to the vault root
 * @returns {{ entityDir: string, type: string, category: string, currentMeta: object }}
 * @throws {Error} If entity not found
 */
export function findEntityBySlugCli(slug, vaultRoot) {
  if (!vaultRoot) throw new Error('vaultRoot is required');
  if (!slug) throw new Error('slug is required');

  for (const [type, config] of Object.entries(ENTITY_TYPES)) {
    const dir = join(vaultRoot, config.dir, slug);
    if (existsSync(dir)) {
      const manifestPath = resolveManifestPath(dir);
      const currentMeta = manifestPath
        ? (readManifest(readFileSync(manifestPath, 'utf-8')).data ?? {})
        : {};
      return { entityDir: dir, type, category: config.dir, currentMeta };
    }
  }

  // Also check Archive/
  const archiveDir = join(vaultRoot, 'Archive', slug);
  if (existsSync(archiveDir)) {
    const manifestPath = resolveManifestPath(archiveDir);
    const currentMeta = manifestPath
      ? (readManifest(readFileSync(manifestPath, 'utf-8')).data ?? {})
      : {};
    return { entityDir: archiveDir, type: 'archive', category: 'Archive', currentMeta };
  }

  throw new Error(`Entity not found: ${slug}`);
}

// ---------------------------------------------------------------------------
// camelCase → snake_case mapping for DB column names
// ---------------------------------------------------------------------------

const CAMEL_TO_SNAKE = {
  areaId: 'area_id',
  reviewCadence: 'review_cadence',
  sourceUrl: 'source_url',
  startDate: 'start_date',
  estimatedCompletion: 'estimated_completion',
  heartbeatCadence: 'heartbeat_cadence',
  resourceType: 'type',
};

// Allowlist of columns that can be updated (matches Rust handle_update_entity)
const ALLOWED_UPDATE_COLS = [
  // Shared
  'name', 'status', 'path', 'description', 'metadata',
  // Project-specific
  'kind', 'priority', 'deadline', 'area_id', 'owner', 'goal',
  'start_date', 'estimated_completion', 'progress',
  'tags', 'heartbeat_cadence',
  // Area-specific
  'review_cadence', 'responsibility', 'goals',
  // Resource-specific
  'category', 'type', 'source_url',
];

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

/**
 * Create a new PARA entity: directory + index.md (OKF) + CLAUDE.md + DB row.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {object} opts
 * @param {string} opts.type - Entity type: project, area, resource
 * @param {string} opts.name - Human-readable name
 * @param {object} [opts.metadata] - Type-specific metadata fields
 * @param {string} [opts.template] - 'full' scaffolds .claude/rules/ (projects only)
 * @param {string} opts.vaultRoot - Absolute vault root path
 * @returns {{ id: string, slug: string, name: string, path: string }}
 */
export function createEntity(db, { type, name, metadata, template, vaultRoot }) {
  const config = ENTITY_TYPES[type];
  if (!config) {
    let hint = '';
    if (type === 'inbox') hint = "\n\nHint: Use 'orion para add-to-inbox' to add inbox items.";
    else if (type === 'archive') hint = "\n\nHint: Use 'orion para archive-entity <slug>' to archive.";
    throw new Error(`Invalid entity type: ${type}. Expected project, area, or resource.${hint}`);
  }
  if (!vaultRoot) throw new Error('Cannot create entity: no active vault. Sign in first.');

  const slug = toSlug(name);
  const id = generateId(config.prefix);
  const entityDir = join(vaultRoot, config.dir, slug);

  if (existsSync(entityDir)) throw new Error(`Entity already exists: ${slug}`);

  // 1. Create directory structure
  mkdirSync(entityDir, { recursive: true });

  try {
    // 2. Write the manifest as a single OKF `index.md` (frontmatter fence + body).
    //    Matches the MCP path (para/operations.mjs::createEntity) so CLI- and
    //    agent-created entities are byte-identical in shape — never `_meta.yaml`.
    const indexMd = buildIndexMd(type, { id, name, slug, ...metadata });
    writeFileSync(join(entityDir, 'index.md'), indexMd, 'utf-8');

    // 3. Scaffold CLAUDE.md
    const claudeMd = scaffoldClaudeMd(type, name, metadata || {});
    writeFileSync(join(entityDir, 'CLAUDE.md'), claudeMd, 'utf-8');

    // 3b. Scaffold .claude/rules/ if template requested (projects only)
    if (type === 'project' && template === 'full') {
      scaffoldProjectRules(entityDir);
    }

    // 4. DB insert — match the exact Rust SQL
    const now = new Date().toISOString();
    const description = metadata?.description || null;
    const metadataJson = metadata ? JSON.stringify(
      Object.fromEntries(
        Object.entries(metadata).filter(([k]) =>
          !['description', 'kind', 'priority', 'deadline', 'areaId', 'owner', 'goal',
            'startDate', 'estimatedCompletion', 'progress', 'tags', 'heartbeatCadence',
            'reviewCadence', 'responsibility', 'goals', 'category', 'resourceType',
            'sourceUrl', 'template'].includes(k)
        )
      )
    ) : null;

    if (type === 'project') {
      db.prepare(
        `INSERT OR REPLACE INTO para_projects
         (id, name, status, path, description, metadata, created_at, updated_at,
          kind, priority, deadline, area_id, owner, goal, start_date, estimated_completion,
          progress, tags, heartbeat_cadence)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id, name, 'active', entityDir, description, metadataJson, now, now,
        metadata?.kind || null,
        metadata?.priority || 'medium',
        metadata?.deadline || null,
        metadata?.areaId || null,
        metadata?.owner || null,
        metadata?.goal || null,
        metadata?.startDate || null,
        metadata?.estimatedCompletion || null,
        metadata?.progress ?? null,
        metadata?.tags || null,
        metadata?.heartbeatCadence || null,
      );
    } else if (type === 'area') {
      db.prepare(
        `INSERT OR REPLACE INTO para_areas
         (id, name, status, path, description, metadata, created_at, updated_at,
          review_cadence, heartbeat_cadence, tags, responsibility, goals)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id, name, 'active', entityDir, description, metadataJson, now, now,
        metadata?.reviewCadence || null,
        metadata?.heartbeatCadence || null,
        metadata?.tags || null,
        metadata?.responsibility || null,
        metadata?.goals || null,
      );
    } else if (type === 'resource') {
      db.prepare(
        `INSERT OR REPLACE INTO para_resources
         (id, name, status, path, description, metadata, created_at, updated_at,
          category, tags, type, source_url)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id, name, 'active', entityDir, description, metadataJson, now, now,
        metadata?.category || null,
        metadata?.tags || null,
        metadata?.resourceType || null,
        metadata?.sourceUrl || null,
      );
    }
  } catch (err) {
    // Rollback: remove the directory if DB insert fails to avoid orphaned dirs
    try { rmSync(entityDir, { recursive: true, force: true }); } catch { /* best-effort */ }
    throw err;
  }

  return { id, slug, name, path: entityDir };
}

// ---------------------------------------------------------------------------
// Update
// ---------------------------------------------------------------------------

/**
 * Update an existing entity's manifest (index.md / legacy _meta.yaml) and DB index.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} slug - Entity slug
 * @param {Record<string, unknown>} changes - Fields to update
 * @param {string} vaultRoot - Absolute vault root path
 * @returns {object} Updated meta object with slug
 */
export function updateEntity(db, slug, changes, vaultRoot) {
  const { entityDir, type, currentMeta } = findEntityBySlugCli(slug, vaultRoot);

  // 1. Update the manifest IN PLACE, in whatever format it already has — NEVER
  //    create a second manifest (no dual `index.md` + `_meta.yaml`). For an OKF
  //    `index.md`, rewrite ONLY the frontmatter fence and re-attach the markdown
  //    body byte-for-byte; for a legacy `_meta.yaml`, whole-file YAML rewrite.
  //    Mirrors para/operations.mjs::updateEntity.
  const updatedMeta = { ...currentMeta, ...changes, updated_at: new Date().toISOString() };
  const indexPath = join(entityDir, 'index.md');
  const manifestPath = resolveManifestPath(entityDir);
  if (manifestPath === indexPath) {
    const { body } = splitFrontmatter(readFileSync(indexPath, 'utf-8'));
    writeFileSync(indexPath, `---\n${stringifyYaml(updatedMeta)}---\n${body}`, 'utf-8');
  } else {
    writeFileSync(manifestPath || join(entityDir, '_meta.yaml'), stringifyYaml(updatedMeta), 'utf-8');
  }

  // 2. DB update — build dynamic SET clause
  const table = ENTITY_TABLES[type];
  if (!table || !currentMeta.id) {
    // If no table (e.g., archive type) or no id, skip DB update
    return { slug, path: entityDir, ...updatedMeta };
  }

  const setClauses = [];
  const params = [];

  for (const [key, val] of Object.entries(changes)) {
    const col = CAMEL_TO_SNAKE[key] || key;
    if (!ALLOWED_UPDATE_COLS.includes(col)) continue;

    setClauses.push(`${col} = ?`);
    params.push(val == null ? null : String(val));
  }

  // Always update updated_at
  setClauses.push('updated_at = ?');
  params.push(updatedMeta.updated_at);

  if (setClauses.length > 0) {
    params.push(currentMeta.id);
    db.prepare(
      `UPDATE ${table} SET ${setClauses.join(', ')} WHERE id = ?`
    ).run(...params);
  }

  return { slug, path: entityDir, ...updatedMeta };
}

// ---------------------------------------------------------------------------
// Archive
// ---------------------------------------------------------------------------

/**
 * Legacy→canonical task-status normalization — MUST mirror
 * `taskStatusSqlCase` in `src/lib/para/task-constants.ts` (migrations
 * 0034 + 0057) and `TASK_STATUS_NORMALIZED_SQL` in the Rust writer
 * (`para_invoke.rs`).
 */
const TASK_STATUS_NORMALIZED_SQL = `CASE status
  WHEN 'registered' THEN 'todo'
  WHEN 'planned' THEN 'todo'
  WHEN 'executing' THEN 'in_progress'
  WHEN 'paused' THEN 'blocked'
  WHEN 'failed' THEN 'blocked'
  WHEN 'completed' THEN 'done'
  ELSE status END`;

const OPEN_TASK_FILTER_SQL = `is_archived = 0 AND ${TASK_STATUS_NORMALIZED_SQL} IN ('todo','queued','in_progress','blocked')`;

/**
 * List a project's open (unarchived, not-done) tasks — the CLI arm of the
 * archive decision gate.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} projectId
 * @returns {Array<{id: string, title: string, status: string}>}
 */
export function listOpenTasksForProject(db, projectId) {
  return db
    .prepare(
      `SELECT id, title, status FROM para_tasks
       WHERE project_id = ? AND ${OPEN_TASK_FILTER_SQL}
       ORDER BY updated_at DESC`
    )
    .all(projectId);
}

/**
 * Archive an entity: move to Archive/, update _meta.yaml, update DB.
 *
 * Open-tasks seam (projects): if the project has open tasks and no
 * `options.openTaskAction` was supplied, this throws BEFORE any write with the
 * task list — the caller (agent or human) must decide, via
 * `--tasks archive` or `--tasks move:<projectId>` on the CLI. Tasks still
 * attached after the decision cascade `is_archived=1` in the same transaction
 * as the project-row flip (mirrors the Rust single writer of record).
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} slug - Entity slug
 * @param {string} vaultRoot - Absolute vault root path
 * @param {{openTaskAction?: 'archive'|'move', moveToProjectId?: string}} [options]
 * @returns {{ slug: string, archivedFrom: string, newPath: string }}
 */
export function archiveEntity(db, slug, vaultRoot, options = {}) {
  const { entityDir, type, category, currentMeta } = findEntityBySlugCli(slug, vaultRoot);

  // Canonical archive destination — MUST match the Rust single writer of record
  // (`para_invoke::compute_archive_destination`): Archive/<Category>/<YYYY-MM>/<slug>.
  // The CLI runs as a standalone process with NO IPC bridge to the Rust registry,
  // so it cannot call `para_archive_entity_fs`; it independently honors the SAME
  // path contract here so it never creates the legacy flat `Archive/<slug>`
  // orphans the reader had to special-case (RC3). Overwrite-guard (throw) mirrors
  // the Rust path — no silent timestamp suffix into the canonical bucket.
  const CATEGORY_DIRS = { project: 'Projects', area: 'Areas', resource: 'Resources' };
  const categoryDir = CATEGORY_DIRS[type];
  if (!categoryDir) {
    throw new Error(`archiveEntity: '${type}' is not a filesystem entity (project|area|resource)`);
  }

  // Open-tasks decision gate — BEFORE any manifest/fs/DB write. The user owns
  // this decision (AI-with-you): an undecided archive changes nothing.
  const { openTaskAction, moveToProjectId } = options;
  if (type === 'project' && currentMeta.id) {
    if (openTaskAction && !['archive', 'move'].includes(openTaskAction)) {
      throw new Error(
        `archiveEntity: invalid openTaskAction '${openTaskAction}' (allowed: 'archive', 'move')`
      );
    }
    if (openTaskAction === 'move') {
      if (!moveToProjectId) {
        throw new Error("archiveEntity: openTaskAction 'move' requires a target project id");
      }
      const target = db
        .prepare('SELECT status FROM para_projects WHERE id = ?')
        .get(moveToProjectId);
      if (!target) {
        throw new Error(`archiveEntity: move target '${moveToProjectId}' does not match any project`);
      }
      if (target.status === 'archived') {
        throw new Error(
          `archiveEntity: move target '${moveToProjectId}' is itself archived — open tasks cannot move there`
        );
      }
    }
    if (!openTaskAction) {
      const openTasks = listOpenTasksForProject(db, currentMeta.id);
      if (openTasks.length > 0) {
        const list = openTasks
          .slice(0, 10)
          .map((t) => `  - [${t.status}] ${t.title} (${t.id})`)
          .join('\n');
        const more = openTasks.length > 10 ? `\n  … and ${openTasks.length - 10} more` : '';
        throw new Error(
          `Project '${slug}' has ${openTasks.length} open task(s):\n${list}${more}\n\n` +
            `Nothing was archived. Ask the user what to do with these tasks, then retry with:\n` +
            `  --tasks archive              freeze the open tasks with the project\n` +
            `  --tasks move:<projectId>     re-parent them to a successor project`
        );
      }
    }
  }
  const yearMonth = new Date().toISOString().slice(0, 7); // YYYY-MM (UTC)
  const archiveDir = join(vaultRoot, 'Archive', categoryDir, yearMonth, slug);
  if (existsSync(archiveDir)) {
    throw new Error(
      `archiveEntity: an entity named '${slug}' is already archived for ${yearMonth}. ` +
        `Aborted to avoid overwriting it.`
    );
  }
  mkdirSync(join(vaultRoot, 'Archive', categoryDir, yearMonth), { recursive: true });

  // 1. Update the manifest status (index.md or legacy _meta.yaml).
  //    READ is routed through the both-format reader. The WRITE-back is a 1c
  //    concern; here we preserve any markdown body so an index.md is not
  //    flattened to YAML (legacy _meta.yaml round-trips byte-for-byte as before).
  const metaPath = resolveManifestPath(entityDir);
  if (metaPath) {
    const { data, body, format } = readManifest(readFileSync(metaPath, 'utf-8'));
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

  // 2. Move directory to Archive/
  renameSync(entityDir, archiveDir);

  // 3. DB update — wrapped in try/catch to rollback FS move on failure.
  //    Project-row flip + task cascade (open-tasks seam) commit or roll back
  //    TOGETHER: a cascade failure must not leave an archived project with
  //    live tasks (the exact leak this seam closes).
  const table = ENTITY_TABLES[type];
  if (table && currentMeta.id) {
    // Capture the previous status BEFORE the UPDATE so the audit row records a
    // faithful old_value. The manifest's `status` is the source of truth here
    // (the DB row mirrors it); default to 'active' when the manifest omits it.
    const previousStatus = currentMeta.status || 'active';
    try {
      const now = new Date().toISOString();
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare(
          `UPDATE ${table} SET status = 'archived', path = ?, updated_at = ? WHERE id = ?`
        ).run(archiveDir, now, currentMeta.id);
        if (type === 'project') {
          if (openTaskAction === 'move') {
            db.prepare(
              `UPDATE para_tasks SET project_id = ?, updated_at = ?
               WHERE project_id = ? AND ${OPEN_TASK_FILTER_SQL}`
            ).run(moveToProjectId, now, currentMeta.id);
          }
          // Freeze everything still attached (done + legacy rows; with
          // 'archive' this includes the open tasks).
          db.prepare(
            `UPDATE para_tasks SET is_archived = 1, updated_at = ?
             WHERE project_id = ? AND is_archived = 0`
          ).run(now, currentMeta.id);
        }
        db.exec('COMMIT');
      } catch (txErr) {
        try { db.exec('ROLLBACK'); } catch { /* no open tx */ }
        throw txErr;
      }
    } catch (err) {
      // Rollback: move directory back to original location
      try { renameSync(archiveDir, entityDir); } catch { /* best-effort */ }
      throw err;
    }

    // 4. Audit the status change — best-effort. The Rust archive path
    //    (handle_archive_entity) writes an entity_changes row, but this CLI
    //    archive path historically did not, leaving raw-CLI archives without an
    //    app-attributable audit trail (source='cli_archive' distinguishes it
    //    from the 'db_trigger' row that migration 0055's trigger also emits for
    //    the same UPDATE). NEVER let an audit-write failure break the archive or
    //    roll back the FS move — the entity_changes table may be absent in some
    //    contexts (e.g. a stripped test DB), so swallow + log.
    if (previousStatus !== 'archived') {
      try {
        const auditNow = new Date().toISOString();
        db.prepare(
          `INSERT INTO entity_changes (
             id, entity_id, entity_type, field_name, old_value, new_value,
             change_type, detected_at, source, conversation_id
           ) VALUES (?, ?, ?, 'status', ?, 'archived', 'status_change', ?, 'cli_archive', NULL)`
        ).run(randomUUID(), currentMeta.id, type, previousStatus, auditNow);
      } catch (auditErr) {
        console.error(
          `[para-entity] best-effort entity_changes audit write failed for ${type} ${currentMeta.id}: ${auditErr?.message || auditErr}`
        );
      }
    }
  }

  return { slug, archivedFrom: category, archivedFromPath: entityDir, newPath: archiveDir };
}
