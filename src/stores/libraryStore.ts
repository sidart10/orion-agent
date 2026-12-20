/**
 * Library Store — navigation + pin state for the v3 Library surface.
 *
 * Navigation lives in Zustand (not useState) because AppShell swaps React
 * trees when the canvas opens, which unmounts/remounts the column and
 * would destroy useState.
 *
 * Pins are loaded from the vault registry (`.orion/library-pins.yaml`) via
 * IPC; `togglePin` is optimistic with rollback on failure. Pins are
 * PER-VAULT — `reset()` (called from store-reset on sign-out)
 * must clear them so one vault's pins never leak into another.
 */

import { create } from 'zustand';
import {
  listLibraryPins,
  setLibraryPin,
  type LibraryPin,
  type LibraryPinType,
} from '@/lib/ipc/library';
import {
  getActiveProjects,
  getActiveAreas,
  getActiveResources,
  getArchivedEntities,
  getContacts,
  type ParaResource,
} from '@/lib/para/queries';
import type { ParaProject, ParaArea, ParaContact } from '@/db/schema';
import { logger } from '@/lib/logger';

/**
 * The PARA entity lists the Library shares: entity lists hydrate folder-pin
 * cards on the Pinned landing; archived + contacts feed the tree counts.
 * Cached here (stale-while-revalidate) so a Library revisit renders instantly
 * from the last load while `loadEntities` refreshes silently in the
 * background — mirroring the pins pattern above.
 */
export interface LibraryEntities {
  projects: ParaProject[];
  areas: ParaArea[];
  resources: ParaResource[];
  archivedProjects: ParaProject[];
  archivedAreas: ParaArea[];
  contacts: ParaContact[];
}

const EMPTY_ENTITIES: LibraryEntities = {
  projects: [],
  areas: [],
  resources: [],
  archivedProjects: [],
  archivedAreas: [],
  contacts: [],
};

/** In-flight dedupe — rapid Library remounts share one refresh. */
let entitiesInflight: Promise<void> | null = null;
/** Bumped on reset() so a late resolve from the old vault is dropped. */
let entitiesEpoch = 0;

/**
 * What the Library's right pane is showing. The tree drives this:
 * Pinned landing, a Resources file preview, the Contacts / Media rich
 * views, or the Archive hub.
 */
export type LibrarySelection =
  | { kind: 'pinned' }
  | {
      kind: 'file';
      /** Absolute path (openable in canvas / readable via plugin-fs). */
      path: string;
      /** Vault-relative path (`Resources/...`) — the pin registry form. */
      rel: string;
      name: string;
    }
  | { kind: 'resources' }
  | { kind: 'contacts' }
  | { kind: 'media' }
  | { kind: 'archive' };

interface LibraryState {
  selection: LibrarySelection;
  /** Tree search query (client-side filter of the active view). */
  search: string;
  pins: LibraryPin[];
  pinsLoaded: boolean;
  /** Cached PARA entity lists (SWR — see LibraryEntities). */
  entities: LibraryEntities;
  /** True once the first entity load has landed; revisits render from cache. */
  entitiesLoaded: boolean;
  /**
   * One-shot "expand the Resources tree to this folder" request (path
   * relative to Resources/). Set by folder-pin navigation; consumed by
   * LibraryTree, which expands the ancestors then clears it.
   */
  reveal: string | null;

  select: (selection: LibrarySelection) => void;
  setSearch: (search: string) => void;
  requestReveal: (rel: string) => void;
  clearReveal: () => void;
  /** Sign-out reset (wired in lib/store-reset.ts). */
  reset: () => void;
  loadPins: () => Promise<void>;
  /**
   * Load/refresh the PARA entity lists. Deduped — concurrent calls share the
   * in-flight promise. Never flips `entitiesLoaded` back off, so a refresh
   * over cached data is silent (no loading flash).
   */
  loadEntities: () => Promise<void>;
  togglePin: (pinType: LibraryPinType, path: string, pinned: boolean) => Promise<void>;
  isPinned: (pinType: LibraryPinType, path: string) => boolean;
}

export const useLibraryStore = create<LibraryState>((set, get) => ({
  selection: { kind: 'pinned' },
  search: '',
  pins: [],
  pinsLoaded: false,
  entities: EMPTY_ENTITIES,
  entitiesLoaded: false,
  reveal: null,

  select: (selection) => set({ selection, search: '' }),
  setSearch: (search) => set({ search }),
  requestReveal: (rel) => set({ reveal: rel }),
  clearReveal: () => set({ reveal: null }),

  reset: () => {
    // Invalidate any in-flight entity load so the old vault's data can never
    // land after the switch (entities are PER-VAULT, like pins).
    entitiesEpoch += 1;
    entitiesInflight = null;
    set({
      selection: { kind: 'pinned' },
      search: '',
      pins: [],
      pinsLoaded: false,
      entities: EMPTY_ENTITIES,
      entitiesLoaded: false,
      reveal: null,
    });
  },

  loadPins: async () => {
    const pins = await listLibraryPins();
    set({ pins, pinsLoaded: true });
  },

  loadEntities: () => {
    if (entitiesInflight) return entitiesInflight;
    const epoch = entitiesEpoch;
    entitiesInflight = (async () => {
      try {
        // All five queries already degrade to [] on error.
        const [projects, areas, resources, archived, contacts] = await Promise.all([
          getActiveProjects(),
          getActiveAreas(),
          getActiveResources(),
          getArchivedEntities(),
          getContacts(),
        ]);
        if (epoch !== entitiesEpoch) return;
        set({
          entities: {
            projects,
            areas,
            resources,
            archivedProjects: archived.projects,
            archivedAreas: archived.areas,
            contacts,
          },
          entitiesLoaded: true,
        });
      } finally {
        entitiesInflight = null;
      }
    })();
    return entitiesInflight;
  },

  togglePin: async (pinType, path, pinned) => {
    const before = get().pins;
    // Optimistic update
    const optimistic = pinned
      ? [...before, { pinType, path, pinnedAt: new Date().toISOString() }]
      : before.filter((p) => !(p.pinType === pinType && p.path === path));
    set({ pins: optimistic });
    try {
      const pins = await setLibraryPin(pinType, path, pinned);
      set({ pins });
    } catch (error) {
      logger.error('[Library] togglePin failed, rolling back:', error);
      set({ pins: before });
    }
  },

  isPinned: (pinType, path) => get().pins.some((p) => p.pinType === pinType && p.path === path),
}));
