/**
 * PARA metadata parsing, scanning, and snapshot functions.
 *
 * Contains:
 * - parseMetaFields: _meta.yaml parsing without a YAML library
 * - extractKeywords: searchable keyword extraction from entity metadata
 * - formatDeduplicationGuard: machine-readable entity slug listing
 * - getTaskSummary: SQLite query for open/overdue task counts
 * - scanEntityDir: scan a PARA directory for entity metadata
 * - scanContacts / scanInbox: wrappers for entity-context scanners
 * - buildParaState: full PARA state scan (cached 30s)
 * - formatParaSnapshot: ambient snapshot string for context injection
 */

import { readdirSync, readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { readManifest } from '../../para/manifest-frontmatter.mjs';
import { openMemoryDb } from './memory-recall.mjs';
import { renderReminder } from './rendering.mjs';
import {
  scanInbox as _scanInbox,
  scanContacts as _scanContacts,
} from './entity-context.mjs';
import {
  ORION_DIR,
  PROJECTS_DIR,
  AREAS_DIR,
  RESOURCES_DIR,
  INBOX_DIR,
  CONTACTS_DIR,
  CACHE_TTL_MS,
  INBOX_OVERFLOW_THRESHOLD,
  DEADLINE_HORIZON_DAYS,
  STALE_THRESHOLD_DAYS,
  MIN_KEYWORD_LENGTH,
  ENTITY_TYPE_TO_DIR,
  STOPWORDS,
} from './constants.mjs';

const TASK_STATUS_SQL_CASE = `CASE status
  WHEN 'registered' THEN 'todo'
  WHEN 'planned' THEN 'todo'
  WHEN 'executing' THEN 'in_progress'
  WHEN 'paused' THEN 'blocked'
  WHEN 'failed' THEN 'blocked'
  WHEN 'completed' THEN 'done'
  ELSE status
END`;
const TASK_OPEN_STATUS_SQL = `${TASK_STATUS_SQL_CASE} IN ('todo', 'queued', 'in_progress', 'blocked')`;
const TASK_ACTIONABLE_STATUS_SQL = `${TASK_STATUS_SQL_CASE} IN ('todo', 'queued', 'in_progress')`;
const TASK_NOT_ARCHIVED_SQL = `COALESCE(is_archived, 0) = 0`;

function getLocalDateString(date = new Date()) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

function hasTable(db, tableName) {
  const row = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name = ?"
  ).get(tableName);
  return Boolean(row);
}

// ---------------------------------------------------------------------------
// Manifest path resolution
// ---------------------------------------------------------------------------

/**
 * Resolve the manifest file inside an entity directory, preferring the new
 * `index.md` over the legacy `_meta.yaml` during the migration window. Returns
 * the `index.md` path even when neither exists, so callers preserve their
 * "missing manifest" catch behavior (the read throws → fall back to dir name).
 */
function resolveManifestPath(entityDir) {
  const indexMd = join(entityDir, 'index.md');
  if (existsSync(indexMd)) return indexMd;
  const legacy = join(entityDir, '_meta.yaml');
  if (existsSync(legacy)) return legacy;
  return indexMd;
}

// ---------------------------------------------------------------------------
// Meta field parsing
// ---------------------------------------------------------------------------

/**
 * Extract fields from a PARA manifest (legacy `_meta.yaml` whole-file YAML OR
 * new `index.md` `---` frontmatter fence). Routes through the both-format-aware
 * {@link readManifest} so a markdown body line that merely looks like
 * frontmatter (e.g. `id: not-this`) is NEVER surfaced — only the fence block
 * (or the whole legacy YAML) feeds the parser.
 *
 * Returns null for missing/scalar fields, [] for missing list fields, and null
 * for missing map fields — preserving the prior contract for callers.
 */
export function parseMetaFields(content) {
  const data = readManifest(content).data || {};

  // Scalar field: null when absent. Coerce to a trimmed string so numeric/date
  // YAML scalars (e.g. an unquoted deadline) match the prior regex's string
  // shape rather than leaking a Date/number to callers.
  const field = (name) => {
    const v = data[name];
    if (v === undefined || v === null) return null;
    return typeof v === 'string' ? v.trim() : String(v);
  };

  // List field: always an array (matches prior []-for-missing contract).
  const listField = (name) => {
    const v = data[name];
    if (!Array.isArray(v)) return [];
    return v.map((item) => (typeof item === 'string' ? item.trim() : String(item)));
  };

  // Map field: null when absent/empty (matches prior null-for-missing contract).
  const mapField = (name) => {
    const v = data[name];
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const result = {};
    for (const [k, val] of Object.entries(v)) {
      result[k] = typeof val === 'string' ? val.trim() : String(val);
    }
    return Object.keys(result).length > 0 ? result : null;
  };

  return {
    id: field('id'),
    name: field('name'),
    slug: field('slug'),
    status: field('status'),
    priority: field('priority'),
    deadline: field('deadline'),
    updatedAt: field('updated_at'),
    reviewCadence: field('review_cadence'),
    tags: listField('tags'),
    externalPaths: listField('external_paths'),
    integrations: mapField('integrations'),
    identifiers: mapField('identifiers'),
    areaId: field('area_id'),
  };
}

// ---------------------------------------------------------------------------
// Keyword extraction
// ---------------------------------------------------------------------------

/**
 * Extract searchable keywords from entity name, slug, and tags.
 */
export function extractKeywords(name, slug, tags) {
  const words = new Set();

  // Split name into words (handles "Mom's Crochet Business" -> ["mom's", "crochet", "business"])
  if (name) {
    for (const w of name.toLowerCase().split(/[\s&,/\\-]+/)) {
      const clean = w.replace(/[^a-z0-9']/g, '');
      if (clean.length >= MIN_KEYWORD_LENGTH && !STOPWORDS.has(clean)) {
        words.add(clean);
      }
    }
  }

  // Split slug on hyphens
  if (slug) {
    for (const w of slug.toLowerCase().split('-')) {
      if (w.length >= MIN_KEYWORD_LENGTH && !STOPWORDS.has(w)) {
        words.add(w);
      }
    }
  }

  // Add tags directly
  if (tags) {
    for (const tag of tags) {
      const clean = tag.toLowerCase().trim();
      if (clean.length >= MIN_KEYWORD_LENGTH) {
        words.add(clean);
      }
    }
  }

  return [...words];
}

// ---------------------------------------------------------------------------
// Task summary (from SQLite)
// ---------------------------------------------------------------------------

/**
 * Query para_tasks table for open task counts + overdue.
 * Returns { totalOpen, overdue, overdueItems, todayItems } or null if DB unavailable.
 */
export function getTaskSummary() {
  const t0 = Date.now();
  const db = openMemoryDb();
  if (!db) return null;

  try {
    if (!hasTable(db, 'para_tasks')) { db.close(); return null; }

    const today = getLocalDateString();

    const row = db.prepare(`
      SELECT
        COUNT(*) as total_open,
        SUM(CASE
          WHEN due_date IS NOT NULL
            AND due_date < ?
            AND ${TASK_ACTIONABLE_STATUS_SQL}
          THEN 1 ELSE 0
        END) as overdue
      FROM para_tasks
      WHERE ${TASK_NOT_ARCHIVED_SQL}
        AND ${TASK_OPEN_STATUS_SQL}
    `).get(today);

    const overdueItems = db.prepare(`
      SELECT id, title, due_date FROM para_tasks
      WHERE ${TASK_NOT_ARCHIVED_SQL}
        AND ${TASK_ACTIONABLE_STATUS_SQL}
        AND due_date IS NOT NULL
        AND due_date < ?
      ORDER BY due_date ASC LIMIT 3
    `).all(today);

    const todayItems = db.prepare(`
      SELECT id, title FROM para_tasks
      WHERE ${TASK_NOT_ARCHIVED_SQL}
        AND ${TASK_ACTIONABLE_STATUS_SQL}
        AND (do_date = ? OR due_date = ?)
      LIMIT 5
    `).all(today, today);

    db.close();
    process.stderr.write(`[para-context-hook] task query ${Date.now() - t0}ms\n`);

    return {
      totalOpen: row?.total_open || 0,
      overdue: row?.overdue || 0,
      overdueItems: overdueItems || [],
      todayItems: todayItems || [],
    };
  } catch {
    try { db.close(); } catch { /* ignore */ }
    return null;
  }
}

/**
 * Query para_inbox_items for canonical unprocessed inbox count.
 * Returns { unprocessed } or null if the DB/table is unavailable.
 */
export function getInboxSummary() {
  const db = openMemoryDb();
  if (!db) return null;

  try {
    if (!hasTable(db, 'para_inbox_items')) { db.close(); return null; }
    const row = db.prepare(`
      SELECT COUNT(*) as unprocessed
      FROM para_inbox_items
      WHERE COALESCE(processed, 0) = 0
    `).get();
    db.close();
    return { unprocessed: row?.unprocessed || 0 };
  } catch {
    try { db.close(); } catch { /* ignore */ }
    return null;
  }
}

// ---------------------------------------------------------------------------
// Deduplication Guard
// ---------------------------------------------------------------------------

/**
 * Build a machine-readable dedup guard listing all known entity slugs.
 * This prevents Claude from creating duplicate project/area folders.
 */
export function formatDeduplicationGuard(state) {
  const projectSlugs = (state.projects || state.activeProjects || []).map(p => p.slug).sort();
  const areaSlugs = (state.areas || []).map(a => a.slug).sort();
  const resourceSlugs = (state.resources || []).map(r => r.slug).sort();

  if (projectSlugs.length === 0 && areaSlugs.length === 0 && resourceSlugs.length === 0) return '';

  let guard = '\nPARA Known Entities (DO NOT create duplicates):';
  if (projectSlugs.length > 0) {
    guard += `\nProjects: ${projectSlugs.join(', ')}`;
  }
  if (areaSlugs.length > 0) {
    guard += `\nAreas: ${areaSlugs.join(', ')}`;
  }
  if (resourceSlugs.length > 0) {
    guard += `\nResources: ${resourceSlugs.join(', ')}`;
  }
  return guard;
}

// ---------------------------------------------------------------------------
// PARA State Scanner (single pass, cached)
// ---------------------------------------------------------------------------

/**
 * Scan a PARA directory (Projects/ or Areas/) and return entity metadata.
 */
export function scanEntityDir(dir, entityType) {
  const entities = [];
  try {
    const dirs = readdirSync(dir, { withFileTypes: true })
      .filter(d => d.isDirectory() && !d.name.startsWith('.'));

    for (const d of dirs) {
      const entityPath = join(dir, d.name);
      const metaPath = resolveManifestPath(entityPath);
      try {
        const content = readFileSync(metaPath, 'utf-8');
        const meta = parseMetaFields(content);
        const name = meta.name || d.name;
        const slug = meta.slug || d.name;

        entities.push({
          type: entityType,
          name,
          slug,
          path: join(ORION_DIR, ENTITY_TYPE_TO_DIR[entityType] || entityType, d.name),
          status: meta.status || 'unknown',
          priority: meta.priority || null,
          deadline: meta.deadline || null,
          updatedAt: meta.updatedAt || null,
          reviewCadence: meta.reviewCadence || null,
          keywords: extractKeywords(name, slug, meta.tags),
        });
      } catch {
        // No _meta.yaml -- still index by directory name
        entities.push({
          type: entityType,
          name: d.name,
          slug: d.name,
          path: join(ORION_DIR, ENTITY_TYPE_TO_DIR[entityType] || entityType, d.name),
          status: 'unknown',
          priority: null,
          deadline: null,
          updatedAt: null,
          reviewCadence: null,
          keywords: extractKeywords(d.name, d.name, null),
        });
      }
    }
  } catch {
    // Directory missing
  }
  return entities;
}

// Wrap extracted entity functions to inject extractKeywords
export function scanContacts(contactsDir) {
  return _scanContacts(contactsDir, extractKeywords);
}

export function scanInbox(dir) {
  return _scanInbox(dir, extractKeywords);
}

// ---------------------------------------------------------------------------
// Ambient Snapshot (preserves Phase 1 output format)
// ---------------------------------------------------------------------------

export function formatParaSnapshot(state) {
  if (!state.exists) {
    return `PARA: ${ORION_DIR}/ not found. Create it to get started.`;
  }

  const names = state.activeProjects.map(p => p.name);
  const projectNames = names.length > 0
    ? names.slice(0, 5).join(', ') + (names.length > 5 ? '...' : '')
    : 'none';

  const areaNames = (state.areas || []).map(a => a.name);
  const areaNameStr = areaNames.length > 0
    ? areaNames.slice(0, 5).join(', ') + (areaNames.length > 5 ? '...' : '')
    : 'none';

  const resourceNames = (state.resources || []).map(r => r.name);
  const resourceNameStr = resourceNames.length > 0
    ? resourceNames.slice(0, 5).join(', ') + (resourceNames.length > 5 ? '...' : '')
    : 'none';

  let taskSuffix = '';
  if (state._taskSummary) {
    const ts = state._taskSummary;
    if (ts.totalOpen > 0) {
      taskSuffix = ts.overdue > 0
        ? ` (${ts.totalOpen} open tasks, ${ts.overdue} overdue)`
        : ` (${ts.totalOpen} open tasks)`;
    }
  }

  const baseWithoutInbox = `PARA: ${state.activeProjects.length} active projects (${projectNames}). ${state.areasCount} areas (${areaNameStr}). ${state.resourcesCount || 0} resources (${resourceNameStr}).`;
  let base = baseWithoutInbox;

  if (state._inboxSummary) {
    const inboxCount = state._inboxSummary.unprocessed || 0;
    const inboxLabel = `${inboxCount} unprocessed item${inboxCount === 1 ? '' : 's'}`;
    const rendered = renderReminder('awareness-para-snapshot', {
      ACTIVE_PROJECTS: String(state.activeProjects.length),
      PROJECT_NAMES: projectNames,
      AREAS_COUNT: String(state.areasCount),
      AREA_NAMES: areaNameStr,
      RESOURCES_COUNT: String(state.resourcesCount || 0),
      RESOURCE_NAMES: resourceNameStr,
      INBOX_COUNT: String(inboxCount),
    });
    base = rendered
      ? rendered.replace(`Inbox: ${inboxCount} items.`, `Inbox: ${inboxLabel}.`)
      : `${baseWithoutInbox} Inbox: ${inboxLabel}.`;
  }

  return base + taskSuffix;
}

// ---------------------------------------------------------------------------
// Full PARA state scan (cached for 30s)
// ---------------------------------------------------------------------------

let paraState = null;
let paraStateTimestamp = 0;

/**
 * Full PARA state scan -- one pass, cached for 30s.
 * Returns structured data used by snapshot, classifier, and condition evaluator.
 */
export function buildParaState() {
  const now = Date.now();
  if (paraState && (now - paraStateTimestamp) < CACHE_TTL_MS) {
    return paraState;
  }

  if (!existsSync(ORION_DIR)) {
    paraState = {
      exists: false,
      entities: [],
      activeProjects: [],
      areasCount: 0,
      inboxCount: null,
      inboxOverflow: false,
      approachingDeadlines: [],
      staleProjects: [],
      completedNotArchived: [],
    };
    paraStateTimestamp = now;
    return paraState;
  }

  const projects = scanEntityDir(PROJECTS_DIR, 'project');
  const areas = scanEntityDir(AREAS_DIR, 'area');
  const resources = scanEntityDir(RESOURCES_DIR, 'resource');
  const contactItems = scanContacts(CONTACTS_DIR);
  const inboxItems = scanInbox(INBOX_DIR);
  const inboxSummary = getInboxSummary();

  const activeProjects = projects.filter(p => p.status === 'active');
  const today = new Date();

  // Approaching deadlines (within 7 days)
  const approachingDeadlines = activeProjects.filter(p => {
    if (!p.deadline) return false;
    try {
      const deadlineDate = new Date(p.deadline);
      const daysUntil = Math.ceil((deadlineDate - today) / (1000 * 60 * 60 * 24));
      return daysUntil >= 0 && daysUntil <= DEADLINE_HORIZON_DAYS;
    } catch { return false; }
  });

  // Stale projects (not updated in 14+ days)
  const staleProjects = activeProjects.filter(p => {
    if (!p.updatedAt) return false;
    try {
      const updatedDate = new Date(p.updatedAt);
      const daysSince = Math.floor((today - updatedDate) / (1000 * 60 * 60 * 24));
      p._daysSinceUpdate = daysSince;
      return daysSince >= STALE_THRESHOLD_DAYS;
    } catch { return false; }
  });

  // Completed but not archived
  const completedNotArchived = projects.filter(p => p.status === 'completed');

  // Overdue reviews -- entities with reviewCadence whose updatedAt + cadence exceeds today
  const CADENCE_DAYS = { weekly: 7, monthly: 30, quarterly: 90 };
  const allEntities = [...projects, ...areas, ...resources];
  const overdueReviews = allEntities.filter(e => {
    if (!e.reviewCadence || !e.updatedAt) return false;
    const cadenceKey = e.reviewCadence.toLowerCase().trim();
    const cadenceDays = CADENCE_DAYS[cadenceKey];
    if (!cadenceDays) return false;
    try {
      const updatedDate = new Date(e.updatedAt);
      const daysSince = Math.floor((today - updatedDate) / (1000 * 60 * 60 * 24));
      e._daysSinceReview = daysSince;
      return daysSince > cadenceDays;
    } catch { return false; }
  });

  paraState = {
    exists: true,
    entities: [...projects, ...areas, ...resources, ...contactItems, ...inboxItems],
    projects,
    areas,
    resources,
    activeProjects,
    areasCount: areas.length,
    resourcesCount: resources.length,
    inboxCount: inboxSummary ? inboxSummary.unprocessed : null,
    inboxOverflow: inboxSummary ? inboxSummary.unprocessed > INBOX_OVERFLOW_THRESHOLD : false,
    approachingDeadlines,
    staleProjects,
    completedNotArchived,
    overdueReviews,
  };

  if (inboxSummary) {
    paraState._inboxSummary = inboxSummary;
  }

  // Attach task summary if DB available
  const taskSummary = getTaskSummary();
  if (taskSummary) {
    paraState._taskSummary = taskSummary;
  }

  paraStateTimestamp = now;
  return paraState;
}
