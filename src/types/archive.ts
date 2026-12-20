/**
 * Archive types — F-005 (PARA's 4th Cornerstone).
 *
 * Shared TypeScript types for the Archive data layer. These map the Rust
 * `commands::archive::*` struct shapes (all `#[serde(rename_all = "camelCase")]`)
 * from IMPL-006.
 *
 * C2 routing: auto-archive runs entirely
 * on the autopilot pipeline — there are NO standalone `auto_archive_rules` /
 * `stale_candidates` tables.
 *   - An ArchiveRule is an `autopilots` row with `kind='archive'`.
 *   - A StaleCandidate is an `autopilot_runs` row with `status='proposed'` and
 *     `archive_entity_id` populated.
 *
 * E2 boundary (IMPL-007 notes): these types describe SERVER-TRUTH only. View
 * state (search query, sort tab, date filter, selected category) is local
 * component state — it is NOT modeled here and NOT held in `archiveStore`.
 */

// =============================================================================
// Categories
// =============================================================================

/**
 * The four archivable PARA entity kinds. `'project' | 'area' | 'resource'` are
 * filesystem entities under `<vault>/Archive/<Category>/`; `'session'` is a
 * DB-only entity (`session_index` rows with `is_archived=1`).
 */
export type ArchiveCategory = 'project' | 'area' | 'resource' | 'session';

/** The canonical category list, in display order. */
export const ARCHIVE_CATEGORIES: readonly ArchiveCategory[] = [
  'project',
  'area',
  'resource',
  'session',
] as const;

// =============================================================================
// Archived items
// =============================================================================

/**
 * One archived item, as surfaced to the Archive hub UI.
 *
 * Maps Rust `archive::ArchivedItem`. For filesystem entities the fields describe
 * an archived directory; for sessions they are projected from `session_index`.
 */
export interface ArchivedItem {
  /**
   * Entity id. For fs entities this is the directory basename; for sessions it
   * is `session_index.id`.
   */
  id: string;
  /** Which category this item belongs to. */
  category: ArchiveCategory;
  /** Human-readable display name. */
  name: string;
  /** Absolute filesystem path (fs entities) or `null` (sessions). */
  path: string | null;
  /** ISO 8601 archive timestamp; best-effort for fs entities (dir mtime). */
  archivedAt: string | null;
  /** Original session type, kept for display (sessions only; `null` for fs). */
  sessionType: string | null;
}

// =============================================================================
// Auto-archive rules (C2 — autopilots rows, kind='archive')
// =============================================================================

/**
 * Acceptance mode for an auto-archive rule.
 *
 * AI-WITH-YOU gate: `'suggest'` is the default — the rule produces proposals the
 * user accepts. `'auto'` skips the accept seam and MUST be an explicit per-rule
 * opt-in (`explicitUserOptIn=true` on save).
 */
export type ArchiveMode = 'suggest' | 'auto';

/**
 * One auto-archive rule.
 *
 * C2: this is an `autopilots` row with `kind='archive'` — NOT a row of any
 * standalone `auto_archive_rules` table. Maps Rust `archive::AutoArchiveRule`.
 */
export interface ArchiveRule {
  /** `autopilots.id`. */
  id: string;
  /** Human-readable rule name (`autopilots.name`). */
  name: string;
  /** Which category this rule sweeps (`autopilots.archive_category`). */
  archiveCategory: ArchiveCategory | null;
  /**
   * Idle-days threshold before an entity becomes a stale candidate
   * (`autopilots.archive_days_idle`).
   */
  archiveDaysIdle: number | null;
  /**
   * `'suggest' | 'auto'` — derived from `autopilots.acceptance_mode`.
   * AI-WITH-YOU: defaults to `'suggest'`.
   */
  mode: ArchiveMode;
  /**
   * Whether the rule is active. Derived from `autopilots.status` —
   * `true` when `status='active'`, `false` when `status='paused'`.
   */
  enabled: boolean;
  /** ISO 8601 creation timestamp. */
  createdAt: string;
  /** ISO 8601 last-update timestamp. */
  updatedAt: string;
}

/**
 * Request payload for saving (INSERT or UPDATE) an auto-archive rule.
 *
 * Maps Rust `archive::SaveAutoArchiveRuleRequest`.
 */
export interface SaveArchiveRuleRequest {
  /** Present → UPDATE an existing rule; absent → INSERT a new one. */
  id?: string;
  /** Human-readable rule name. */
  name: string;
  /** Which category the rule sweeps. */
  archiveCategory: ArchiveCategory;
  /** Idle-days threshold before an entity becomes a stale candidate. */
  archiveDaysIdle: number;
  /** `'suggest' | 'auto'`. Defaults to `'suggest'` server-side when omitted. */
  acceptanceMode?: ArchiveMode;
  /**
   * AI-WITH-YOU gate — must be `true` to set `acceptanceMode='auto'`. The Rust
   * layer rejects `'auto'` without this flag (mirrors `assert_auto_opt_in`).
   */
  explicitUserOptIn?: boolean;
  /**
   * Whether the rule is active. `true`/absent → `status='active'`;
   * `false` → `status='paused'` (the engine skips paused rules).
   */
  enabled?: boolean;
}

// =============================================================================
// Stale candidates (C2 — autopilot_runs rows, status='proposed')
// =============================================================================

/**
 * One stale candidate proposed for archival.
 *
 * C2: this is an `autopilot_runs` row with `status='proposed'` and
 * `archive_entity_id` populated — NOT a row of any standalone `stale_candidates`
 * table. Maps Rust `archive::StaleCandidate`.
 *
 * `autopilotRunId` is the proposal id — it is needed so `acceptCandidate` /
 * `dismissCandidate` can act on the underlying `autopilot_runs` row.
 */
export interface StaleCandidate {
  /**
   * The `autopilot_runs.id` of the proposal. Carries the AI-WITH-YOU seam — the
   * accept/dismiss decision targets this row.
   */
  autopilotRunId: string;
  /** The owning `autopilots.id` (the archive rule that produced this proposal). */
  autopilotId: string;
  /** The PARA entity / session id proposed for archival. */
  archiveEntityId: string;
  /** The category of the proposed entity. */
  archiveEntityType: ArchiveCategory | null;
  /** Human-readable reason the entity is considered stale. */
  archiveReason: string | null;
  /** ISO 8601 timestamp the candidate was proposed (`autopilot_runs.triggered_at`). */
  suggestedAt: string;
}

// =============================================================================
// Archive / restore requests
// =============================================================================

/**
 * Request payload for archiving a single PARA entity / session.
 *
 * Maps the args of the Rust `archive_item` command.
 */
export interface ArchiveRequest {
  /** Entity id (directory basename for fs entities, `session_index.id` for sessions). */
  id: string;
  /** Which category the entity belongs to. */
  category: ArchiveCategory;
  /**
   * Absolute source path of the directory to move (fs entities only). Omit for
   * sessions — session archive is DB-only.
   */
  sourcePath?: string;
  /**
   * Open-tasks seam (projects only) — what happens to the project's OPEN
   * tasks: `'archive'` freezes them with the project (`is_archived=1`);
   * `'move'` re-parents them to `moveToProjectId` first. Omitted while open
   * tasks exist → the backend writes NOTHING and returns a `needsDecision`
   * outcome for the user-owned dialog (AI-with-you).
   */
  openTaskAction?: OpenTaskAction;
  /** Successor project id — required when `openTaskAction` is `'move'`. */
  moveToProjectId?: string;
}

/** The user's decision for a project's open tasks on archive. */
export type OpenTaskAction = 'archive' | 'move';

/** An open task blocking a project archive (Rust `ArchiveOpenTask`). */
export interface ArchiveOpenTask {
  id: string;
  title: string;
  /** Raw task status (canonical or legacy vocabulary). */
  status: string;
}

/**
 * Outcome of `archive_item` (Rust `ArchiveItemOutcome`).
 *
 * `'archived'` — done. `'needsDecision'` — the project has open tasks and no
 * `openTaskAction` was supplied; nothing was written, and `openTasks` carries
 * the list for the decision dialog.
 */
export interface ArchiveItemOutcome {
  status: 'archived' | 'needsDecision';
  openTasks: ArchiveOpenTask[];
}

/**
 * Request payload for restoring an item out of the archive.
 *
 * Maps the args of the Rust `restore_from_archive` command. `preserveLinks` and
 * `reactivateAgents` are dialog-API flags surfaced by the restore dialog
 * (IMPL-010) — accepted for API stability.
 */
export interface RestoreRequest {
  /** Entity id of the archived item. */
  id: string;
  /** Which category the archived item belongs to. */
  category: ArchiveCategory;
  /** Absolute path of the archived directory (fs entities only). */
  sourcePath?: string;
  /**
   * Restore destination — a SENTINEL or an absolute path. The Rust
   * `restore_from_archive` command resolves the sentinels server-side
   * (FIX-A / C2-backend):
   *   - `'original'` → the entity's home PARA category (`<vault>/<Category>/`).
   *   - `'inbox'`    → the vault Inbox (`<vault>/Inbox/`).
   *   - an absolute path → used verbatim (move-into-a-project).
   * Absent is treated as `'original'`; the restore dialog always sends an
   * explicit value.
   */
  destination?: string;
  /** Whether to preserve cross-entity links on restore (frontend-owned). */
  preserveLinks?: boolean;
  /** Whether to reactivate any agents owned by the restored entity (frontend-owned). */
  reactivateAgents?: boolean;
}

// =============================================================================
// Filters (view state — see E2 note)
// =============================================================================

/**
 * Local-component filter/sort state for an Archive category view.
 *
 * E2 boundary: this type lives here as a SHARED SHAPE for components, but it is
 * NOT held in `archiveStore`. Filters / sort / search are view state owned by
 * the rendering component (local `useState`), never the data store.
 */
export interface ArchiveFilters {
  /** Free-text search query over item names. */
  search: string;
  /** Sort order for the item list. */
  sort: 'recent' | 'oldest' | 'name';
  /** Optional date-window filter ('all' = no filter). */
  dateFilter: 'all' | '7d' | '30d' | '90d';
}
