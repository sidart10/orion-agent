/**
 * Archive Store — Zustand store for the Archive data layer (F-005, IMPL-007).
 *
 * Holds SERVER-TRUTH only: archived items, stale candidates, auto-archive rules.
 * Every action is side-effect-free beyond an IPC call + a state update — no UI
 * concerns, no navigation, no toasts.
 *
 * E2 boundary (the IMPL-007 / pre-mortem E2 mitigation): this store does NOT
 * hold filter / sort / search / date-window state. Those are VIEW state owned by
 * the rendering component as local `useState`. Putting them here would conflate
 * data with view. The only "selection" the store tracks is `selectedCategory` —
 * which category's items are currently loaded — because that scopes the
 * server-truth `items` array.
 *
 * C2 routing: `rules` are auto-archive rules (`autopilots` rows, `kind='archive'`);
 * `staleCandidates` are proposals (`autopilot_runs` rows, `status='proposed'`).
 * There are NO standalone `auto_archive_rules` / `stale_candidates` tables.
 *
 * AI-WITH-YOU gate:
 *   - `acceptCandidate` archives the candidate's entity (the user-owned accept).
 *   - `dismissCandidate` removes the candidate from the suggestions list ONLY —
 *     it NEVER archives.
 *   - `toggleRuleMode` flipping a rule to `'auto'` surfaces the explicit
 *     opt-in requirement: the caller MUST pass `explicitUserOptIn=true`, and the
 *     Rust layer rejects `'auto'` without it.
 *
 * MVP note: no event listeners — surfaces poll via `loadCategoryItems` /
 * `loadStaleCandidates` / `loadRules` on mount.
 */

import { create } from 'zustand';
import { subscribeWithSelector } from 'zustand/middleware';
import {
  archiveItem as archiveItemIpc,
  getAutoArchiveRules,
  getStaleCandidates,
  listArchivedItems,
  restoreFromArchive,
  saveAutoArchiveRule,
} from '@/lib/ipc/archive';
import {
  ARCHIVE_CATEGORIES,
  type ArchiveCategory,
  type ArchivedItem,
  type ArchiveOpenTask,
  type ArchiveMode,
  type ArchiveRequest,
  type ArchiveRule,
  type OpenTaskAction,
  type RestoreRequest,
  type SaveArchiveRuleRequest,
  type StaleCandidate,
} from '@/types/archive';

// =============================================================================
// Store shape
// =============================================================================

/**
 * A project archive blocked on the open-tasks decision (AI-with-you seam).
 * Held here so the decision dialog (a single global mount) can render it and
 * re-submit with the user's choice.
 */
export interface PendingTaskDecision {
  /** The original archive request, re-sent with `openTaskAction` on resolve. */
  request: Pick<ArchiveRequest, 'id' | 'category' | 'sourcePath'>;
  /** Display name for the dialog title (falls back to the entity id). */
  displayName: string;
  /** The open tasks blocking the archive. */
  openTasks: ArchiveOpenTask[];
  /** When the decision came from accepting a stale candidate, its run id. */
  fromCandidateRunId?: string;
}

interface ArchiveState {
  // --- Server-truth state -----------------------------------------------------

  /** The four archivable categories, in display order. */
  categories: readonly ArchiveCategory[];
  /** Which category's `items` are currently loaded (`null` before first load). */
  selectedCategory: ArchiveCategory | null;
  /** Archived items for `selectedCategory`. */
  items: ArchivedItem[];
  /** Stale candidates proposed for archival (`autopilot_runs` proposed rows). */
  staleCandidates: StaleCandidate[];
  /** Auto-archive rules (`autopilots` rows, `kind='archive'`). */
  rules: ArchiveRule[];
  /** True while any archive IPC read is in flight. */
  loading: boolean;
  /**
   * A project archive blocked on the open-tasks decision — rendered by the
   * global `ArchiveOpenTasksDialog`. `null` when no decision is pending.
   */
  pendingTaskDecision: PendingTaskDecision | null;

  // --- Actions ----------------------------------------------------------------

  /** Load (and select) the archived items for a category. */
  loadCategoryItems: (category: ArchiveCategory) => Promise<void>;
  /**
   * Archive a single entity, then refresh the affected category's items if it
   * is the one currently loaded.
   *
   * Open-tasks seam: archiving a project with open tasks and no decision sets
   * `pendingTaskDecision` (the dialog takes over) and returns `false`;
   * returns `true` when the archive actually happened.
   */
  archiveItem: (
    id: string,
    category: ArchiveCategory,
    sourcePath?: string,
    displayName?: string,
  ) => Promise<boolean>;
  /**
   * Resolve the pending open-tasks decision with the user's choice and
   * re-submit the archive. The dialog calls this. Returns `true` when the
   * archive happened; `false` when the re-submit hit ANOTHER `needsDecision`
   * (a task appeared while the dialog was open) — the pending state is then
   * refreshed with the new task list and the decision stays open.
   */
  resolvePendingArchive: (action: OpenTaskAction, moveToProjectId?: string) => Promise<boolean>;
  /** Dismiss the pending decision without archiving anything. */
  cancelPendingArchive: () => void;
  /** Restore an item out of the archive, then drop it from the loaded `items`. */
  restoreItem: (req: RestoreRequest) => Promise<void>;
  /** Load the current stale-candidate proposals. */
  loadStaleCandidates: () => Promise<void>;
  /**
   * Accept a stale candidate — archives its entity (the user-owned accept seam),
   * then drops the candidate from the suggestions list.
   */
  acceptCandidate: (candidate: StaleCandidate) => Promise<void>;
  /**
   * Dismiss a stale candidate — removes it from the suggestions list ONLY.
   * NEVER archives.
   */
  dismissCandidate: (candidate: StaleCandidate) => void;
  /** Load the auto-archive rules. */
  loadRules: () => Promise<void>;
  /** Save (INSERT or UPDATE) an auto-archive rule, then refresh the rule list. */
  saveRule: (rule: SaveArchiveRuleRequest) => Promise<void>;
  /**
   * Toggle a rule's mode (suggest ↔ auto).
   *
   * AI-WITH-YOU: flipping TO `'auto'` requires `explicitUserOptIn=true` — the
   * caller (the settings UI) must collect that explicit consent and pass it
   * through. The Rust layer rejects `'auto'` without it. Flipping back to
   * `'suggest'` needs no opt-in.
   */
  toggleRuleMode: (rule: ArchiveRule, explicitUserOptIn?: boolean) => Promise<void>;
  /** Reset to the initial state (sign-out). */
  reset: () => void;
}

// =============================================================================
// Initial state
// =============================================================================

const initialState = {
  categories: ARCHIVE_CATEGORIES,
  selectedCategory: null as ArchiveCategory | null,
  items: [] as ArchivedItem[],
  staleCandidates: [] as StaleCandidate[],
  rules: [] as ArchiveRule[],
  loading: false,
  pendingTaskDecision: null as PendingTaskDecision | null,
};

// =============================================================================
// Store
// =============================================================================

export const useArchiveStore = create<ArchiveState>()(
  subscribeWithSelector((set, get) => ({
    ...initialState,

    loadCategoryItems: async (category) => {
      set({ loading: true, selectedCategory: category });
      try {
        const items = await listArchivedItems(category);
        // Guard against a stale response if the category changed mid-flight.
        if (get().selectedCategory === category) {
          set({ items, loading: false });
        } else {
          set({ loading: false });
        }
      } catch (err) {
        console.error('[archiveStore] loadCategoryItems failed:', err);
        set({ loading: false });
        throw err;
      }
    },

    archiveItem: async (id, category, sourcePath, displayName) => {
      const outcome = await archiveItemIpc({ id, category, sourcePath });
      if (outcome.status === 'needsDecision') {
        // Open tasks block the archive — nothing was written. The global
        // dialog renders this and re-submits with the user's choice.
        set({
          pendingTaskDecision: {
            request: { id, category, sourcePath },
            displayName: displayName ?? id,
            openTasks: outcome.openTasks,
          },
        });
        return false;
      }
      // Refresh the affected category only if it is the one on screen.
      if (get().selectedCategory === category) {
        await get().loadCategoryItems(category);
      }
      return true;
    },

    resolvePendingArchive: async (action, moveToProjectId) => {
      const pending = get().pendingTaskDecision;
      if (!pending) return false;
      const outcome = await archiveItemIpc({
        ...pending.request,
        openTaskAction: action,
        moveToProjectId,
      });
      if (outcome.status === 'needsDecision') {
        // Race: a task appeared while the dialog was open — nothing was
        // written. Refresh the list and keep the decision pending.
        set({
          pendingTaskDecision: { ...pending, openTasks: outcome.openTasks },
        });
        return false;
      }
      set((state) => ({
        pendingTaskDecision: null,
        // When the decision came from accepting a stale candidate, complete
        // the accept by dropping the candidate from the suggestions list.
        staleCandidates: pending.fromCandidateRunId
          ? state.staleCandidates.filter((c) => c.autopilotRunId !== pending.fromCandidateRunId)
          : state.staleCandidates,
      }));
      if (get().selectedCategory === pending.request.category) {
        await get().loadCategoryItems(pending.request.category);
      }
      return true;
    },

    cancelPendingArchive: () => set({ pendingTaskDecision: null }),

    restoreItem: async (req) => {
      await restoreFromArchive(req);
      // The item left the archive — drop it from the loaded list.
      set((state) => ({
        items: state.items.filter((item) => item.id !== req.id),
      }));
    },

    loadStaleCandidates: async () => {
      set({ loading: true });
      try {
        const staleCandidates = await getStaleCandidates();
        set({ staleCandidates, loading: false });
      } catch (err) {
        console.error('[archiveStore] loadStaleCandidates failed:', err);
        set({ loading: false });
        throw err;
      }
    },

    acceptCandidate: async (candidate) => {
      // Accept = archive the proposed entity (the user-owned accept seam).
      const outcome = await archiveItemIpc({
        id: candidate.archiveEntityId,
        category: candidate.archiveEntityType ?? 'resource',
      });
      if (outcome.status === 'needsDecision') {
        // The proposed project still has open tasks — the accept stays pending
        // until the user decides their fate in the dialog.
        set({
          pendingTaskDecision: {
            request: {
              id: candidate.archiveEntityId,
              category: candidate.archiveEntityType ?? 'resource',
            },
            displayName: candidate.archiveEntityId,
            openTasks: outcome.openTasks,
            fromCandidateRunId: candidate.autopilotRunId,
          },
        });
        return;
      }
      // Remove the accepted candidate from the suggestions list.
      set((state) => ({
        staleCandidates: state.staleCandidates.filter(
          (c) => c.autopilotRunId !== candidate.autopilotRunId,
        ),
      }));
    },

    dismissCandidate: (candidate) => {
      // Dismiss removes from the suggestions list ONLY — never archives.
      set((state) => ({
        staleCandidates: state.staleCandidates.filter(
          (c) => c.autopilotRunId !== candidate.autopilotRunId,
        ),
      }));
    },

    loadRules: async () => {
      set({ loading: true });
      try {
        const rules = await getAutoArchiveRules();
        set({ rules, loading: false });
      } catch (err) {
        console.error('[archiveStore] loadRules failed:', err);
        set({ loading: false });
        throw err;
      }
    },

    saveRule: async (rule) => {
      await saveAutoArchiveRule(rule);
      await get().loadRules();
    },

    toggleRuleMode: async (rule, explicitUserOptIn) => {
      const nextMode: ArchiveMode = rule.mode === 'auto' ? 'suggest' : 'auto';
      // A rule without a category cannot be re-saved — its category is required.
      if (rule.archiveCategory === null || rule.archiveDaysIdle === null) {
        throw new Error(
          `[archiveStore] cannot toggle rule ${rule.id} — missing category or idle threshold`,
        );
      }
      await get().saveRule({
        id: rule.id,
        name: rule.name,
        archiveCategory: rule.archiveCategory,
        archiveDaysIdle: rule.archiveDaysIdle,
        acceptanceMode: nextMode,
        // AI-WITH-YOU: flipping to 'auto' needs explicit opt-in; the Rust layer
        // rejects 'auto' without it. Flipping to 'suggest' ignores the flag.
        explicitUserOptIn: nextMode === 'auto' ? (explicitUserOptIn ?? false) : false,
        // Preserve the rule's active/paused state — a mode flip must not
        // silently re-enable a paused rule (the save path writes status).
        enabled: rule.enabled,
      });
    },

    // FE-L4: build fresh array references on reset. Reusing the module-level
    // `initialState` would share its `items`/`staleCandidates`/`rules` array
    // literals — a latent footgun if any future code mutated them in place.
    reset: () =>
      set({
        ...initialState,
        items: [],
        staleCandidates: [],
        rules: [],
      }),
  })),
);
