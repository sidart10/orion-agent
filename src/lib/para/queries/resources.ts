/**
 * PARA Resource Queries + faceting (Phase 8 / R6).
 *
 * Resource CRUD plus the read-side that makes the Library stop ignoring the
 * DB: `para_resources` rows are surfaced as faceted browse items, alongside
 * the light capture files R2 writes under `Resources/<type>/`.
 *
 * GOTCHA: `db.select()` CAMELCASES result columns (`source_url` -> `sourceUrl`,
 * `created_at` -> `createdAt`). The `ParaResource` interface therefore uses
 * camelCase keys — the old snake_case shape was a latent bug (reads like
 * `resource.source_url` resolved to `undefined` at runtime). See
 * `project_frontend_db_select_camelcase`.
 */

import { db } from '@/db';
import type { ParaInboxItem } from '@/db/schema';
import { logger } from '@/lib/logger';

/** Resource row (raw SQL result — camelCase, matching `db.select` mapping). */
export interface ParaResource {
  id: string;
  name: string;
  status: string;
  category: string | null;
  path: string;
  metadata: string | null;
  // Phase 3 enrichment
  description: string | null;
  tags: string | null;
  type: string | null;
  sourceUrl: string | null;
  createdAt: string;
  updatedAt: string;
  fileMtime: number | null;
  syncedAt: string | null;
}

/** Get all active resources ordered by name */
export async function getActiveResources(): Promise<ParaResource[]> {
  try {
    return await db.select<ParaResource>(
      `SELECT * FROM para_resources WHERE status = 'active' ORDER BY name ASC`
    );
  } catch (error) {
    logger.error('[PARA] Failed to fetch active resources:', error);
    return [];
  }
}

/** Get a single resource by ID */
export async function getResourceById(id: string): Promise<ParaResource | null> {
  try {
    const results = await db.select<ParaResource>(
      `SELECT * FROM para_resources WHERE id = ?`, [id]
    );
    return results[0] ?? null;
  } catch (error) {
    logger.error(`[PARA] Failed to fetch resource ${id}:`, error);
    return null;
  }
}

/** Updatable resource fields (camelCase; mapped to snake_case columns below). */
export type ResourceUpdate = Partial<
  Pick<ParaResource, 'name' | 'description' | 'tags' | 'type' | 'category' | 'sourceUrl'>
>;

/** camelCase field -> snake_case column for the UPDATE statement. */
const RESOURCE_COLUMN: Record<keyof ResourceUpdate, string> = {
  name: 'name',
  description: 'description',
  tags: 'tags',
  type: 'type',
  category: 'category',
  sourceUrl: 'source_url',
};

/** Update a resource's fields */
export async function updateResource(id: string, updates: ResourceUpdate): Promise<void> {
  const fields: string[] = [];
  const values: unknown[] = [];

  for (const [key, value] of Object.entries(updates)) {
    if (value !== undefined) {
      const column = RESOURCE_COLUMN[key as keyof ResourceUpdate];
      if (!column) continue;
      fields.push(`${column} = ?`);
      values.push(value);
    }
  }

  if (fields.length === 0) return;

  fields.push('updated_at = ?');
  values.push(new Date().toISOString());
  values.push(id);

  try {
    await db.execute(
      `UPDATE para_resources SET ${fields.join(', ')} WHERE id = ?`,
      values
    );
  } catch (error) {
    logger.error(`[PARA] Failed to update resource ${id}:`, error);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// R6 — faceting model
//
// The Library browse view surfaces TWO sources of resources:
//   - `para_resources` DB rows  (folder-entities, rich typed columns)  -> origin 'entity'
//   - light capture files R2 writes under Resources/<type>/<slug>.md    -> origin 'capture'
// plus a needs-review facet over the capture queue (para_inbox_items)   -> origin 'review'
//
// Both map onto one `ResourceFacetItem` so the facets (type / source / tag /
// date) and the needs-review toggle operate over a single list. The light-file
// walk lives in the browse hook (it needs plugin-fs); these are the pure
// helpers + the DB mappers it composes.
// ---------------------------------------------------------------------------

export type ResourceOrigin = 'entity' | 'capture' | 'review';

/** The controlled resource sub-type vocabulary (extensible later). */
export const RESOURCE_TYPES = [
  'bookmark',
  'paper',
  'transcript',
  'note',
  'collection',
] as const;

/** One faceted, source-agnostic resource as the browse view renders it. */
export interface ResourceFacetItem {
  /** Stable key — entity id, or the capture file's absolute path. */
  id: string;
  title: string;
  /** Controlled sub-type (bookmark|paper|transcript|note|collection) or null. */
  resourceType: string | null;
  tags: string[];
  sourceUrl: string | null;
  /** Host of `sourceUrl` (provenance facet), www-stripped, or null. */
  sourceHost: string | null;
  /** ISO date for sort/group (captured/updated), or null. */
  date: string | null;
  /** Vault-relative path (`Resources/...`) for preview/reveal, or null. */
  rel: string | null;
  /** Absolute path for in-pane file preview, or null (url-only / folder entity). */
  path: string | null;
  origin: ResourceOrigin;
}

/** Parse a `tags` cell — JSON array string OR comma list — into a clean list. */
export function parseResourceTags(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  let values: string[] = [];
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) values = parsed.map((t) => String(t));
    } catch {
      /* fall through to comma-split */
    }
  }
  if (values.length === 0) values = trimmed.split(',');
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of values) {
    const tag = t.trim();
    if (tag && !seen.has(tag.toLowerCase())) {
      seen.add(tag.toLowerCase());
      out.push(tag);
    }
  }
  return out;
}

/** Host of a URL (www-stripped) for the source facet, or null. */
export function resourceHost(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}

/**
 * Vault-relative FOLDER path for a `para_*.path` value. The column stores the
 * `_meta.yaml` FILE (known gotcha) and is usually absolute — strip the meta
 * file and everything up to the PARA category segment.
 */
function folderRel(metaPath: string | null): string | null {
  if (!metaPath) return null;
  const noMeta = metaPath.replace(/[\\/]_meta\.yaml$/i, '').replace(/\\/g, '/');
  const m = noMeta.match(/(Projects|Areas|Resources|Archive|Inbox)\/.*$/);
  return m ? m[0] : null;
}

/** Map a `para_resources` row onto a faceted browse item. */
export function entityToFacetItem(r: ParaResource): ResourceFacetItem {
  return {
    id: r.id,
    title: r.name,
    resourceType: r.type ?? r.category ?? null,
    tags: parseResourceTags(r.tags),
    sourceUrl: r.sourceUrl,
    sourceHost: resourceHost(r.sourceUrl),
    date: r.updatedAt ?? r.createdAt ?? null,
    rel: folderRel(r.path),
    path: null, // folder entity (or url-only) — reveal in tree, don't preview a file
    origin: 'entity',
  };
}

/** One facet value + how many items carry it (sorted desc by the builder). */
export interface FacetCount {
  value: string;
  count: number;
}

export interface ResourceFacets {
  types: FacetCount[];
  sources: FacetCount[];
  tags: FacetCount[];
}

function tally(values: Array<string | null>): FacetCount[] {
  const counts = new Map<string, number>();
  for (const v of values) {
    if (!v) continue;
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/** Build type/source/tag facet counts over a list of items. */
export function computeResourceFacets(items: ResourceFacetItem[]): ResourceFacets {
  return {
    types: tally(items.map((i) => i.resourceType)),
    sources: tally(items.map((i) => i.sourceHost)),
    tags: tally(items.flatMap((i) => i.tags)),
  };
}

/** Coarse date buckets for the date facet. */
export type DateRange = 'all' | '7d' | '30d';

export interface ResourceFilter {
  type: string | null;
  source: string | null;
  tag: string | null;
  date: DateRange;
}

export const EMPTY_RESOURCE_FILTER: ResourceFilter = {
  type: null,
  source: null,
  tag: null,
  date: 'all',
};

function withinRange(date: string | null, range: DateRange, now: number): boolean {
  if (range === 'all') return true;
  if (!date) return false;
  const ms = Date.parse(date);
  if (Number.isNaN(ms)) return false;
  const days = range === '7d' ? 7 : 30;
  return now - ms <= days * 86_400_000;
}

/** Apply the active facet filter to a list of items. */
export function filterResourceItems(
  items: ResourceFacetItem[],
  filter: ResourceFilter,
  now: number = Date.now(),
): ResourceFacetItem[] {
  return items.filter((i) => {
    if (filter.type && i.resourceType !== filter.type) return false;
    if (filter.source && i.sourceHost !== filter.source) return false;
    if (filter.tag && !i.tags.some((t) => t.toLowerCase() === filter.tag!.toLowerCase()))
      return false;
    if (!withinRange(i.date, filter.date, now)) return false;
    return true;
  });
}

// ---------------------------------------------------------------------------
// Needs-review facet (the capture queue awaiting triage).
//
// `processed = 0` items in `para_inbox_items` are the captures the agent has
// proposed a home for but the user has not accepted (AI-WITH-YOU seam). R5's
// accept surface consumes this; it lives here (not the soon-to-be-deleted
// `queries/inbox.ts`) so the R5 Inbox cleanup can't strand the browse facet.
// ---------------------------------------------------------------------------

/** Captures awaiting the user's accept/redirect decision (needs-review facet). */
export async function getNeedsReviewItems(): Promise<ParaInboxItem[]> {
  try {
    return await db.select<ParaInboxItem>(
      `SELECT * FROM para_inbox_items WHERE processed = 0 ORDER BY created_at DESC`
    );
  } catch (error) {
    logger.error('[PARA] Failed to fetch needs-review items:', error);
    return [];
  }
}
