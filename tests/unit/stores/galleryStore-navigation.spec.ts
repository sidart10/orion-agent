/**
 * Gallery Store — Navigation State Tests
 * Phase 5: Polish and Edge Cases
 *
 * Tests the layoutStore subscription that clears activeArtifact
 * when navigating away from canvas-app mode, and refreshes
 * artifacts when returning to gallery.
 *
 * @see src/stores/galleryStore.ts
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from '@testing-library/react';

// =============================================================================
// Mock Setup
// =============================================================================

const mockListArtifacts = vi.fn();
const mockUpdateArtifactProject = vi.fn();

vi.mock('@/lib/canvas/artifact-persistence', () => ({
  listArtifacts: (...args: unknown[]) => mockListArtifacts(...args),
  deleteArtifact: vi.fn(),
  updateArtifactProject: (...args: unknown[]) => mockUpdateArtifactProject(...args),
}));

vi.mock('@/stores/canvasStore', () => ({
  useCanvasStore: {
    getState: () => ({
      setWidget: vi.fn(),
    }),
  },
  switchCanvasSession: vi.fn().mockResolvedValue(undefined),
}));

// We need a layoutStore mock that supports subscribe for subscription tests.
// Use a module-level array via hoisted variable to avoid TDZ issues with vi.mock hoisting.
const { layoutSubscribers, mockSetViewMode } = vi.hoisted(() => {
  const subs: Array<(state: { viewMode: string }, prevState?: { viewMode: string }) => void> = [];
  const setViewMode = vi.fn();
  return { layoutSubscribers: subs, mockSetViewMode: setViewMode };
});

let mockViewMode = 'gallery';

vi.mock('@/stores/layoutStore', () => ({
  useLayoutStore: {
    getState: () => ({
      viewMode: mockViewMode,
      setViewMode: (mode: string) => {
        mockSetViewMode(mode);
        const prev = mockViewMode;
        mockViewMode = mode;
        layoutSubscribers.forEach((fn) => fn({ viewMode: mode }, { viewMode: prev }));
      },
    }),
    subscribe: (fn: (state: { viewMode: string }, prevState?: { viewMode: string }) => void) => {
      layoutSubscribers.push(fn);
      return () => {
        const idx = layoutSubscribers.indexOf(fn);
        if (idx >= 0) layoutSubscribers.splice(idx, 1);
      };
    },
  },
}));

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: {
    getState: () => ({
      recentSessions: [],
      activeSession: null,
      setActiveSession: vi.fn(),
    }),
  },
}));

vi.mock('@/stores/projectStore', () => ({
  useProjectStore: {
    getState: () => ({
      exitProjectView: vi.fn(),
    }),
  },
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), debug: vi.fn(), info: vi.fn() },
}));

import { useGalleryStore } from '@/stores/galleryStore';
import type { CanvasArtifact } from '@/db/schema/canvasArtifacts';

// =============================================================================
// Test Data
// =============================================================================

const NOW = '2026-03-14T12:00:00.000Z';

function makeArtifact(overrides: Partial<CanvasArtifact> = {}): CanvasArtifact {
  return {
    id: 'art_nav_001',
    name: 'Navigation Test',
    description: 'Test artifact',
    spec: '{"root":"r","elements":{"r":{"type":"Card","props":{}}}}',
    thumbnail: null,
    tags: 'test',
    projectId: null,
    sourceConversationId: 'conv_source_001',
    isArchived: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

// =============================================================================
// Tests
// =============================================================================

describe('galleryStore — navigation state (Phase 5)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockViewMode = 'gallery';
    // NOTE: Do NOT clear layoutSubscribers here — the galleryStore module
    // registers its subscription at import time. Clearing would remove it.
    useGalleryStore.setState({
      artifacts: [],
      search: '',
      loading: false,
      activeProjectFilter: null,
      activeArtifact: null,
    });
  });

  // ---------------------------------------------------------------------------
  // Step 5.3: Navigation state preservation — subscription
  // ---------------------------------------------------------------------------

  describe('layoutStore subscription', () => {
    it('clears activeArtifact when viewMode changes away from canvas-app', () => {
      const artifact = makeArtifact();
      useGalleryStore.setState({ activeArtifact: artifact });

      // Simulate viewMode change to command-center
      layoutSubscribers.forEach((fn) => fn({ viewMode: 'command-center' }));

      expect(useGalleryStore.getState().activeArtifact).toBeNull();
    });

    it('does not clear activeArtifact when viewMode stays as canvas-app', () => {
      const artifact = makeArtifact();
      useGalleryStore.setState({ activeArtifact: artifact });

      // Simulate viewMode staying as canvas-app (re-trigger)
      layoutSubscribers.forEach((fn) => fn({ viewMode: 'canvas-app' }));

      expect(useGalleryStore.getState().activeArtifact).toEqual(artifact);
    });

    it('calls loadArtifacts when viewMode changes to gallery', () => {
      mockListArtifacts.mockResolvedValueOnce([]);

      // Simulate viewMode change to gallery (prevState matters: load fires on transition only)
      layoutSubscribers.forEach((fn) =>
        fn({ viewMode: 'gallery' }, { viewMode: 'command-center' }),
      );

      expect(mockListArtifacts).toHaveBeenCalled();
    });

    it('does not call loadArtifacts when viewMode changes to something other than gallery', () => {
      // Simulate viewMode change to command-center
      layoutSubscribers.forEach((fn) => fn({ viewMode: 'command-center' }));

      expect(mockListArtifacts).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // Step 5.4: Sidebar interaction — navigating away
  // ---------------------------------------------------------------------------

  describe('sidebar navigation interaction', () => {
    it('clears activeArtifact when navigating to chat from canvas-app', () => {
      const artifact = makeArtifact();
      useGalleryStore.setState({ activeArtifact: artifact });

      // User clicks chat in sidebar -> viewMode changes to 'chat'
      layoutSubscribers.forEach((fn) => fn({ viewMode: 'chat' }));

      expect(useGalleryStore.getState().activeArtifact).toBeNull();
    });

    it('clears activeArtifact when navigating to resources from canvas-app', () => {
      const artifact = makeArtifact();
      useGalleryStore.setState({ activeArtifact: artifact });

      layoutSubscribers.forEach((fn) => fn({ viewMode: 'resources' }));

      expect(useGalleryStore.getState().activeArtifact).toBeNull();
    });
  });
});
