/**
 * Gallery Store
 * Phase 6b: Canvas Gallery UI
 *
 * Zustand store for gallery state management.
 * Manages artifact list, search filtering, project filter, and loading state.
 *
 * @see src/components/gallery/CanvasGallery.tsx
 * @see src/lib/canvas/artifact-persistence.ts
 */

import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import {
  listArtifacts,
  deleteArtifact,
  updateArtifactProject,
} from '@/lib/canvas/artifact-persistence';
import { useCanvasStore, switchCanvasSession } from '@/stores/canvasStore';
import { useLayoutStore } from '@/stores/layoutStore';
import { useSessionStore, type Session } from '@/stores/sessionStore';
import { useProjectStore } from '@/stores/projectStore';
import { logger } from '@/lib/logger';
import type { CanvasArtifact } from '@/db/schema/canvasArtifacts';

// ─── Types ──────────────────────────────────────────────────────────────────

export interface GalleryStore {
  /** All loaded artifacts (unfiltered) */
  artifacts: CanvasArtifact[];

  /** Current search string */
  search: string;

  /** Whether artifacts are being loaded */
  loading: boolean;

  /** Active project filter (null = global / all) */
  activeProjectFilter: string | null;

  /** The artifact currently open in canvas-app view (null = none) */
  activeArtifact: CanvasArtifact | null;

  /** Load artifacts from persistence layer */
  loadArtifacts: () => Promise<void>;

  /** Update search string */
  setSearch: (search: string) => void;

  /** Set active project filter */
  setActiveProjectFilter: (projectId: string | null) => void;

  /** Open an artifact as a standalone full-page app (no chat context) */
  openAsApp: (artifact: CanvasArtifact) => void;

  /** Edit an artifact in the originating chat session (navigates to session) */
  editArtifact: (artifact: CanvasArtifact) => Promise<void>;

  /** Close the canvas app view and return to gallery */
  closeApp: () => void;

  /** Set or unset the project association for an artifact */
  setArtifactProject: (artifactId: string, projectId: string | null) => Promise<void>;

  /** Delete an artifact and remove from local list */
  removeArtifact: (id: string) => Promise<void>;

  /** Get artifacts filtered by current search string */
  filteredArtifacts: () => CanvasArtifact[];
}

// ─── Store ──────────────────────────────────────────────────────────────────

export const useGalleryStore = create<GalleryStore>((set, get) => ({
  artifacts: [],
  search: '',
  loading: false,
  activeProjectFilter: null,
  activeArtifact: null,

  loadArtifacts: async () => {
    set({ loading: true });
    try {
      const { activeProjectFilter } = get();
      const artifacts = await listArtifacts(activeProjectFilter ?? undefined);
      set({ artifacts, loading: false });
    } catch (err) {
      logger.error('Failed to load artifacts', err);
      set({ loading: false });
    }
  },

  setSearch: (search: string) => set({ search }),

  setActiveProjectFilter: (projectId: string | null) => set({ activeProjectFilter: projectId }),

  openAsApp: (artifact: CanvasArtifact) => {
    set({ activeArtifact: artifact });
    useLayoutStore.getState().setViewMode('canvas-app');
  },

  editArtifact: async (artifact: CanvasArtifact) => {
    try {
      const sourceConvId = artifact.sourceConversationId;

      // Navigate to the originating session if we have a reference
      if (sourceConvId) {
        const { recentSessions, activeSession } = useSessionStore.getState();
        const alreadyActive = activeSession?.conversationId === sourceConvId;

        if (!alreadyActive) {
          // Find session in recent list by conversationId
          const target = recentSessions.find((s) => s.conversationId === sourceConvId);
          if (target) {
            const session = await invoke<Session>('load_session', { sessionId: target.id });
            useSessionStore.getState().setActiveSession(session);
            useProjectStore.getState().exitProjectView();
            // Explicitly switch Canvas session before opening the saved artifact.
            await switchCanvasSession(sourceConvId);
          }
        }
      }

      const trimmed = artifact.spec.trimStart();
      const html = trimmed.startsWith('{') || trimmed.startsWith('[')
        ? `<main class="mx-auto max-w-2xl p-12"><h1 class="font-serif text-3xl">Legacy artifact</h1><p class="mt-4 text-orion-fg-muted">This item used Orion's retired schema renderer. Recreate it to save an HTML Canvas version.</p></main>`
        : artifact.spec;
      useCanvasStore.getState().openHtmlArtifact(html, artifact.name);
      useLayoutStore.getState().setViewMode('chat');
    } catch (err) {
      logger.error('Failed to open artifact', err);
    }
  },

  closeApp: () => {
    set({ activeArtifact: null });
    useLayoutStore.getState().setViewMode('gallery');
  },

  setArtifactProject: async (artifactId: string, projectId: string | null) => {
    await updateArtifactProject(artifactId, projectId);
    set({
      artifacts: get().artifacts.map((a) => (a.id === artifactId ? { ...a, projectId } : a)),
    });
    // Also update activeArtifact if it matches
    const { activeArtifact } = get();
    if (activeArtifact && activeArtifact.id === artifactId) {
      set({ activeArtifact: { ...activeArtifact, projectId } });
    }
  },

  removeArtifact: async (id: string) => {
    try {
      await deleteArtifact(id);
      set({ artifacts: get().artifacts.filter((a) => a.id !== id) });
    } catch (err) {
      logger.error('Failed to delete artifact', err);
    }
  },

  filteredArtifacts: () => {
    const { artifacts, search } = get();
    if (!search) return artifacts;
    const q = search.toLowerCase();
    return artifacts.filter(
      (a) =>
        a.name.toLowerCase().includes(q) ||
        (a.tags && a.tags.toLowerCase().includes(q)) ||
        (a.description && a.description.toLowerCase().includes(q)),
    );
  },
}));

// ─── Step 5.3/5.4: Navigation state preservation ──────────────────────────────
// Clear activeArtifact when navigating away from canvas-app mode.
// Refresh artifacts from DB when returning to gallery (handles stale data after edits).
useLayoutStore.subscribe((state, prevState) => {
  if (state.viewMode !== 'canvas-app' && useGalleryStore.getState().activeArtifact !== null) {
    useGalleryStore.setState({ activeArtifact: null });
  }
  if (state.viewMode === 'gallery' && prevState.viewMode !== 'gallery') {
    useGalleryStore.getState().loadArtifacts();
  }
});
