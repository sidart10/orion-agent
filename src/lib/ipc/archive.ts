/**
 * Archive IPC (F-005 — PARA's 4th Cornerstone, IMPL-007).
 *
 * TypeScript wrappers around the Rust `commands::archive::*` handlers created in
 * IMPL-006. All Rust payloads use `#[serde(rename_all = "camelCase")]`, so the
 * wire shapes are camelCase.
 *
 * C2 routing: auto-archive runs on the autopilot pipeline — `get_auto_archive_
 * rules` reads `autopilots` rows (`kind='archive'`); `get_stale_candidates`
 * reads `autopilot_runs` rows (`status='proposed'`). There are NO standalone
 * `auto_archive_rules` / `stale_candidates` tables. The Rust structs
 * (`AutoArchiveRule`, `StaleCandidate`) carry the raw autopilot column shapes;
 * the mapping functions below project them onto the cleaner `ArchiveRule` /
 * `StaleCandidate` UI types from `@/types/archive`.
 *
 * AI-WITH-YOU gate: `acceptanceMode='auto'` requires `explicitUserOptIn=true`;
 * the Rust layer rejects the combination otherwise (mirrors `assert_auto_opt_in`).
 */

import { invoke } from '@tauri-apps/api/core';
import type {
  ArchiveCategory,
  ArchivedItem,
  ArchiveItemOutcome,
  ArchiveMode,
  ArchiveRequest,
  ArchiveRule,
  RestoreRequest,
  SaveArchiveRuleRequest,
  StaleCandidate,
} from '@/types/archive';

// =============================================================================
// Raw Rust wire shapes
//
// These mirror the IMPL-006 `archive.rs` structs verbatim. They are an internal
// detail — callers consume the projected `ArchiveRule` / `StaleCandidate` types.
// =============================================================================

/** Raw `archive::ArchivedItem` — already matches the UI `ArchivedItem` shape. */
interface RawArchivedItem {
  id: string;
  category: string;
  name: string;
  path: string | null;
  archivedAt: string | null;
  sessionType: string | null;
}

/** Raw `archive::AutoArchiveRule` — an `autopilots` row, `kind='archive'`. */
interface RawAutoArchiveRule {
  id: string;
  name: string;
  archiveCategory: string | null;
  archiveDaysIdle: number | null;
  /** `autopilots.acceptance_mode` — 'suggest' | 'auto'. */
  acceptanceMode: string;
  /** `autopilots.status` — 'active' | 'paused' | 'archived'. */
  status: string;
  createdAt: string;
  updatedAt: string;
}

/** Raw `archive::StaleCandidate` — an `autopilot_runs` row, `status='proposed'`. */
interface RawStaleCandidate {
  /** `autopilot_runs.id` — the proposal id (becomes `autopilotRunId`). */
  id: string;
  /** `autopilot_runs.autopilot_id`. */
  autopilotId: string;
  archiveEntityId: string;
  archiveEntityType: string | null;
  archiveReason: string | null;
  /** Always 'proposed' for a candidate. */
  status: string;
  /** `autopilot_runs.triggered_at` (becomes `suggestedAt`). */
  triggeredAt: string;
}

// =============================================================================
// Mappers — raw Rust shape → UI type
// =============================================================================

/** Coerce a raw category string into the typed `ArchiveCategory` union. */
function asCategory(value: string | null): ArchiveCategory | null {
  if (value === 'project' || value === 'area' || value === 'resource' || value === 'session') {
    return value;
  }
  return null;
}

/** Coerce a raw acceptance-mode string into the typed `ArchiveMode` union. */
function asMode(value: string): ArchiveMode {
  return value === 'auto' ? 'auto' : 'suggest';
}

/** Project a `RawArchivedItem` onto the typed `ArchivedItem`. */
function mapArchivedItem(raw: RawArchivedItem): ArchivedItem {
  return {
    id: raw.id,
    category: asCategory(raw.category) ?? 'resource',
    name: raw.name,
    path: raw.path,
    archivedAt: raw.archivedAt,
    sessionType: raw.sessionType,
  };
}

/** Project a `RawAutoArchiveRule` (autopilots row) onto the typed `ArchiveRule`. */
function mapArchiveRule(raw: RawAutoArchiveRule): ArchiveRule {
  return {
    id: raw.id,
    name: raw.name,
    archiveCategory: asCategory(raw.archiveCategory),
    archiveDaysIdle: raw.archiveDaysIdle,
    mode: asMode(raw.acceptanceMode),
    // Derived: 'active' → enabled; 'paused'/'archived' → disabled.
    enabled: raw.status === 'active',
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  };
}

/** Project a `RawStaleCandidate` (autopilot_runs proposed row) onto `StaleCandidate`. */
function mapStaleCandidate(raw: RawStaleCandidate): StaleCandidate {
  return {
    autopilotRunId: raw.id,
    autopilotId: raw.autopilotId,
    archiveEntityId: raw.archiveEntityId,
    archiveEntityType: asCategory(raw.archiveEntityType),
    archiveReason: raw.archiveReason,
    suggestedAt: raw.triggeredAt,
  };
}

// =============================================================================
// Read commands
// =============================================================================

/** Sort order accepted by `list_archived_items`. */
export type ArchiveSort = 'recent' | 'oldest' | 'name';

/**
 * List archived items for a category.
 *
 * Wraps Rust `list_archived_items(category, sort, filter)`. For fs categories
 * this scans `<vault>/Archive/<Category>/`; for `'session'` it reads
 * `session_index` rows with `is_archived=1`.
 */
export async function listArchivedItems(
  category: ArchiveCategory,
  sort?: ArchiveSort,
  filter?: string,
): Promise<ArchivedItem[]> {
  const raw = await invoke<RawArchivedItem[]>('list_archived_items', {
    category,
    sort: sort ?? null,
    filter: filter ?? null,
  });
  return raw.map(mapArchivedItem);
}

/**
 * List stale candidates proposed for archival (READ-ONLY).
 *
 * Wraps Rust `get_stale_candidates()` — reads `autopilot_runs` rows with
 * `status='proposed'` AND `archive_entity_id` populated. Never archives.
 */
export async function getStaleCandidates(): Promise<StaleCandidate[]> {
  const raw = await invoke<RawStaleCandidate[]>('get_stale_candidates');
  return raw.map(mapStaleCandidate);
}

/**
 * List auto-archive rules.
 *
 * Wraps Rust `get_auto_archive_rules()` — reads `autopilots` rows with
 * `kind='archive'`.
 */
export async function getAutoArchiveRules(): Promise<ArchiveRule[]> {
  const raw = await invoke<RawAutoArchiveRule[]>('get_auto_archive_rules');
  return raw.map(mapArchiveRule);
}

/** Per-category archived-item counts — mirrors Rust `ArchiveCategoryCounts`. */
export interface ArchiveCategoryCounts {
  /** Archived project directories under `Archive/Projects/`. */
  project: number;
  /** Archived area directories under `Archive/Areas/`. */
  area: number;
  /** Archived resource directories under `Archive/Resources/`. */
  resource: number;
  /** Archived sessions (`session_index.is_archived = 1`). */
  session: number;
}

/**
 * Get the count of archived items per category, for the Archive hub's category
 * grid.
 *
 * Wraps Rust `get_archive_category_counts()` (FIX-A / FE-M2-backend) — READ-ONLY.
 * project/area/resource counts are filesystem scans of `Archive/<Category>/`;
 * the session count is `SELECT COUNT(*) FROM session_index WHERE is_archived=1`.
 * This is lighter than loading each category's full item list just to count it.
 */
export async function getArchiveCategoryCounts(): Promise<ArchiveCategoryCounts> {
  return invoke<ArchiveCategoryCounts>('get_archive_category_counts');
}

// =============================================================================
// Write commands
// =============================================================================

/**
 * Archive a single PARA entity / session.
 *
 * Wraps Rust `archive_item(id, category, sourcePath, openTaskAction,
 * moveToProjectId)`. fs entities are moved via `para_move_directory`; sessions
 * are flipped `is_archived=1` in a dual-table transaction.
 *
 * Open-tasks seam (projects): when the project has open tasks and no
 * `openTaskAction` is supplied, the backend writes NOTHING and the outcome is
 * `needsDecision` with the open-task list — surface the decision dialog and
 * re-call with the user's choice.
 */
export function archiveItem(req: ArchiveRequest): Promise<ArchiveItemOutcome> {
  return invoke<ArchiveItemOutcome>('archive_item', {
    id: req.id,
    category: req.category,
    sourcePath: req.sourcePath ?? null,
    openTaskAction: req.openTaskAction ?? null,
    moveToProjectId: req.moveToProjectId ?? null,
  });
}

/**
 * Restore an item out of the archive.
 *
 * Wraps Rust `restore_from_archive(id, category, sourcePath, destination,
 * preserveLinks, reactivateAgents)`.
 *
 * `destination` is a sentinel or an absolute path — `'original'` (entity's home
 * PARA category), `'inbox'`, or an absolute project path. The Rust command
 * resolves the sentinels server-side (FIX-A / C2-backend). When absent the
 * backend treats it as `'original'`; callers SHOULD pass an explicit value (the
 * restore dialog always does) so the contract is honest end-to-end.
 */
export function restoreFromArchive(req: RestoreRequest): Promise<void> {
  return invoke<void>('restore_from_archive', {
    id: req.id,
    category: req.category,
    sourcePath: req.sourcePath ?? null,
    // No `?? null` masking on `destination` — `undefined` serializes to an
    // absent field, which Rust's `Option<String>` reads as `None` → 'original'.
    destination: req.destination,
    preserveLinks: req.preserveLinks ?? false,
    reactivateAgents: req.reactivateAgents ?? false,
  });
}

/**
 * Save (INSERT or UPDATE) an auto-archive rule.
 *
 * Wraps Rust `save_auto_archive_rule(rule)` — writes an `autopilots` row with
 * `kind='archive'`. AI-WITH-YOU gate: the Rust layer rejects
 * `acceptanceMode='auto'` unless `explicitUserOptIn=true`.
 */
export async function saveAutoArchiveRule(rule: SaveArchiveRuleRequest): Promise<ArchiveRule> {
  const raw = await invoke<RawAutoArchiveRule>('save_auto_archive_rule', {
    rule: {
      id: rule.id ?? null,
      name: rule.name,
      archiveCategory: rule.archiveCategory,
      archiveDaysIdle: rule.archiveDaysIdle,
      acceptanceMode: rule.acceptanceMode ?? null,
      explicitUserOptIn: rule.explicitUserOptIn ?? false,
      // Option<bool> server-side: null/absent → active (back-compat);
      // false → status='paused'.
      enabled: rule.enabled ?? null,
    },
  });
  return mapArchiveRule(raw);
}
