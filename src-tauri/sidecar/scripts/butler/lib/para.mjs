/**
 * Shared PARA filesystem helper for butler runtime scripts.
 * Reads ~/Orion/ directory structure, parses _meta.yaml files.
 *
 * Fresh implementation using para-context-hook.mjs patterns as reference.
 * NOT extracted from the hook — kept independent to avoid regression risk.
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { homedir } from 'node:os';
import { getOrionHome } from '../../../lib/paths.mjs';
// VAL-1B-CLICRON: route the manifest READ through the both-format reader so an
// `index.md` (frontmatter fence + markdown body) yields the same snapshot
// fields as a legacy `_meta.yaml`, and a body line is never mis-parsed. This is
// the butler-CLI mirror of hooks/context/para-snapshot.mjs.
import { readManifest } from '../../../para/manifest-frontmatter.mjs';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const ORION_DIR = getOrionHome();
export const PROJECTS_DIR = join(ORION_DIR, 'Projects');
export const AREAS_DIR = join(ORION_DIR, 'Areas');
export const RESOURCES_DIR = join(ORION_DIR, 'Resources');
export const INBOX_DIR = join(ORION_DIR, 'Inbox');
export const ARCHIVE_DIR = join(ORION_DIR, 'Archive');

const INBOX_OVERFLOW_THRESHOLD = 10;
const DEADLINE_HORIZON_DAYS = 7;
const STALE_THRESHOLD_DAYS = 14;
const MIN_KEYWORD_LENGTH = 3;

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'are', 'was',
  'were', 'been', 'has', 'have', 'had', 'not', 'but', 'all', 'can',
  'her', 'his', 'its', 'our', 'they', 'you', 'your', 'will', 'would',
  'could', 'should', 'may', 'might', 'shall', 'into', 'about', 'over',
  'after', 'before', 'between', 'under', 'again', 'then', 'than',
  'also', 'just', 'more', 'some', 'other', 'what', 'which', 'when',
  'where', 'how', 'who', 'whom', 'why', 'each', 'every', 'both',
  'few', 'many', 'much', 'most', 'own', 'same', 'such', 'only',
]);

// ---------------------------------------------------------------------------
// Manifest Parsing (both-format: index.md frontmatter or legacy _meta.yaml)
// ---------------------------------------------------------------------------

/**
 * Parse a PARA entity manifest (`index.md` frontmatter fence OR legacy
 * `_meta.yaml`) into the snapshot shape. Routed through the both-format
 * `readManifest` reader — for an `index.md` only the leading frontmatter fence
 * is parsed (a body line `id: foo` is never surfaced). Returns null for missing
 * fields rather than throwing. Mirror of hooks/context/para-snapshot.mjs.
 */
export function parseMetaYaml(content) {
  const data = readManifest(content).data || {};

  // Scalar field: coerce to a trimmed string (mirrors the old regex reader's
  // string-or-null contract — the YAML parser may give numbers/dates).
  const field = (name) => {
    const v = data[name];
    return v != null ? String(v).trim() : null;
  };

  // List field: the YAML parser yields an array; normalize entries to strings.
  const listField = (name) => {
    const v = data[name];
    if (!Array.isArray(v)) return [];
    return v.filter((x) => x != null).map((x) => String(x).trim());
  };

  // Map field: the YAML parser yields a plain object; stringify values to match
  // the old regex reader (which captured raw string values). Null when empty.
  const mapField = (name) => {
    const v = data[name];
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const result = {};
    for (const [k, val] of Object.entries(v)) {
      if (val != null) result[k] = String(val).trim();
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
// Keyword Extraction
// ---------------------------------------------------------------------------

function extractKeywords(name, slug, tags) {
  const words = new Set();
  if (name) {
    for (const w of name.toLowerCase().split(/[\s&,/\\-]+/)) {
      const clean = w.replace(/[^a-z0-9']/g, '');
      if (clean.length >= MIN_KEYWORD_LENGTH && !STOPWORDS.has(clean)) {
        words.add(clean);
      }
    }
  }
  if (slug) {
    for (const w of slug.toLowerCase().split('-')) {
      if (w.length >= MIN_KEYWORD_LENGTH && !STOPWORDS.has(w)) {
        words.add(w);
      }
    }
  }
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
// Directory Scanners
// ---------------------------------------------------------------------------

function scanEntityDir(dir, entityType) {
  const entities = [];
  try {
    const dirs = readdirSync(dir, { withFileTypes: true })
      .filter(d => d.isDirectory() && !d.name.startsWith('.'));

    for (const d of dirs) {
      const entityPath = join(dir, d.name);
      // Prefer the new index.md manifest; fall back to legacy _meta.yaml.
      const indexPath = join(entityPath, 'index.md');
      const metaPath = existsSync(indexPath)
        ? indexPath
        : join(entityPath, '_meta.yaml');
      try {
        const content = readFileSync(metaPath, 'utf-8');
        const meta = parseMetaYaml(content);
        const name = meta.name || d.name;
        const slug = meta.slug || d.name;

        entities.push({
          type: entityType,
          name,
          slug,
          path: join(ORION_DIR, entityType === 'project' ? 'Projects' : 'Areas', d.name),
          status: meta.status || 'unknown',
          priority: meta.priority || null,
          deadline: meta.deadline || null,
          updatedAt: meta.updatedAt || null,
          tags: meta.tags || [],
          keywords: extractKeywords(name, slug, meta.tags),
        });
      } catch {
        entities.push({
          type: entityType,
          name: d.name,
          slug: d.name,
          path: join(ORION_DIR, entityType === 'project' ? 'Projects' : 'Areas', d.name),
          status: 'unknown',
          priority: null,
          deadline: null,
          updatedAt: null,
          tags: [],
          keywords: extractKeywords(d.name, d.name, null),
        });
      }
    }
  } catch {
    // Directory missing — return empty
  }
  return entities;
}

export function scanProjects() {
  return scanEntityDir(PROJECTS_DIR, 'project');
}

export function scanAreas() {
  return scanEntityDir(AREAS_DIR, 'area');
}

export function scanInbox() {
  const items = [];
  try {
    const files = readdirSync(INBOX_DIR).filter(f => !f.startsWith('.'));
    for (const f of files) {
      const name = basename(f, '.md').replace(/[-_]/g, ' ');
      items.push({
        type: 'inbox',
        name,
        slug: f,
        path: join(ORION_DIR, 'Inbox', f),
      });
    }
  } catch {
    // Directory missing
  }
  return items;
}

// ---------------------------------------------------------------------------
// Full PARA Snapshot
// ---------------------------------------------------------------------------

export function getParaSnapshot() {
  if (!existsSync(ORION_DIR)) {
    return {
      exists: false,
      activeProjects: [],
      areas: [],
      inboxCount: 0,
      inboxItems: [],
      inboxOverflow: false,
      approachingDeadlines: [],
      staleProjects: [],
      completedNotArchived: [],
    };
  }

  const projects = scanProjects();
  const areas = scanAreas();
  const inboxItems = scanInbox();

  const activeProjects = projects.filter(p => p.status === 'active');
  const today = new Date();

  // Approaching deadlines (within 7 days)
  const approachingDeadlines = activeProjects
    .filter(p => {
      if (!p.deadline) return false;
      try {
        const deadlineDate = new Date(p.deadline);
        const daysUntil = Math.ceil((deadlineDate - today) / (1000 * 60 * 60 * 24));
        return daysUntil >= 0 && daysUntil <= DEADLINE_HORIZON_DAYS;
      } catch { return false; }
    })
    .map(p => {
      const daysUntil = Math.ceil((new Date(p.deadline) - today) / (1000 * 60 * 60 * 24));
      return { ...p, daysUntilDeadline: daysUntil };
    });

  // Stale projects (not updated in 14+ days)
  const staleProjects = activeProjects
    .filter(p => {
      if (!p.updatedAt) return false;
      try {
        const updatedDate = new Date(p.updatedAt);
        const daysSince = Math.floor((today - updatedDate) / (1000 * 60 * 60 * 24));
        return daysSince >= STALE_THRESHOLD_DAYS;
      } catch { return false; }
    })
    .map(p => {
      const daysSince = Math.floor((today - new Date(p.updatedAt)) / (1000 * 60 * 60 * 24));
      return { ...p, daysSinceUpdate: daysSince };
    });

  // Completed but not archived
  const completedNotArchived = projects.filter(p => p.status === 'completed');

  return {
    exists: true,
    activeProjects: activeProjects.map(p => ({
      name: p.name,
      slug: p.slug,
      status: p.status,
      deadline: p.deadline,
      daysSinceUpdate: p.updatedAt
        ? Math.floor((today - new Date(p.updatedAt)) / (1000 * 60 * 60 * 24))
        : null,
    })),
    areas: areas.map(a => ({ name: a.name, slug: a.slug })),
    inboxCount: inboxItems.length,
    inboxItems,
    inboxOverflow: inboxItems.length > INBOX_OVERFLOW_THRESHOLD,
    approachingDeadlines,
    staleProjects,
    completedNotArchived,
  };
}
