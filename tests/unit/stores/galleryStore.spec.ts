/**
 * Gallery Store Tests
 * Phase 6b: Canvas Gallery UI
 *
 * Tests the Zustand store for gallery state management.
 * Covers: initial state, loadArtifacts, setSearch filtering,
 * editArtifact, activeProjectFilter, loading flag.
 *
 * @see src/stores/galleryStore.ts
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act } from '@testing-library/react';

// =============================================================================
// Mock Setup (MUST be before imports that use them)
// =============================================================================

const mockListArtifacts = vi.fn();
const mockSearchArtifacts = vi.fn();

vi.mock('@/lib/canvas/artifact-persistence', () => ({
  listArtifacts: (...args: unknown[]) => mockListArtifacts(...args),
  searchArtifacts: (...args: unknown[]) => mockSearchArtifacts(...args),
  deleteArtifact: vi.fn(),
}));

const mockOpenHtmlArtifact = vi.fn();
const mockSwitchCanvasSession = vi.fn().mockResolvedValue(undefined);

vi.mock('@/stores/canvasStore', () => ({
  useCanvasStore: {
    getState: () => ({
      openHtmlArtifact: (...args: unknown[]) => mockOpenHtmlArtifact(...args),
    }),
  },
  switchCanvasSession: (...args: unknown[]) => mockSwitchCanvasSession(...args),
}));

const mockSetViewMode = vi.fn();

vi.mock('@/stores/layoutStore', () => ({
  useLayoutStore: {
    getState: () => ({
      setViewMode: mockSetViewMode,
    }),
    subscribe: vi.fn(() => () => {}),
  },
}));

const mockSetActiveSession = vi.fn();
const mockExitProjectView = vi.fn();
let mockRecentSessions: Array<{ id: string; conversationId: string }> = [];
let mockActiveSession: { id: string; conversationId: string } | null = null;

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: {
    getState: () => ({
      recentSessions: mockRecentSessions,
      activeSession: mockActiveSession,
      setActiveSession: mockSetActiveSession,
    }),
  },
}));

vi.mock('@/stores/projectStore', () => ({
  useProjectStore: {
    getState: () => ({
      exitProjectView: mockExitProjectView,
    }),
  },
}));

const mockInvoke = vi.fn();

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), debug: vi.fn(), info: vi.fn() },
}));

import { useGalleryStore } from '@/stores/galleryStore';
import type { CanvasArtifact } from '@/db/schema/canvasArtifacts';

// =============================================================================
// Test Data
// =============================================================================

const NOW = '2026-02-28T12:00:00.000Z';
const YESTERDAY = '2026-02-27T12:00:00.000Z';

/** Placeholder HTML the store renders for legacy JSON widget specs (schema renderer retired) */
const LEGACY_ARTIFACT_HTML = `<main class="mx-auto max-w-2xl p-12"><h1 class="font-serif text-3xl">Legacy artifact</h1><p class="mt-4 text-orion-fg-muted">This item used Orion's retired schema renderer. Recreate it to save an HTML Canvas version.</p></main>`;

function makeArtifact(overrides: Partial<CanvasArtifact> = {}): CanvasArtifact {
  return {
    id: 'art_test001',
    name: 'Sales Dashboard',
    description: 'Weekly metrics',
    spec: '{"version":1,"root":{"type":"Chart"}}',
    thumbnail: null,
    tags: 'sales,dashboard',
    projectId: null,
    sourceConversationId: null,
    isArchived: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

const MOCK_ARTIFACTS: CanvasArtifact[] = [
  makeArtifact({ id: 'art_001', name: 'Sales Dashboard', tags: 'sales,dashboard' }),
  makeArtifact({
    id: 'art_002',
    name: 'Q1 Report',
    tags: 'report,quarterly',
    projectId: 'proj_abc',
  }),
  makeArtifact({ id: 'art_003', name: 'Team Chart', tags: 'chart', createdAt: YESTERDAY }),
];

// =============================================================================
// Tests
// =============================================================================

describe('galleryStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Reset mock state for session navigation tests
    mockRecentSessions = [];
    mockActiveSession = null;
    // Reset Zustand store to initial state
    const store = useGalleryStore.getState();
    useGalleryStore.setState({
      artifacts: [],
      search: '',
      loading: false,
      activeProjectFilter: null,
    });
  });

  // ---------------------------------------------------------------------------
  // Initial State
  // ---------------------------------------------------------------------------

  describe('Initial state', () => {
    it('starts with empty artifacts array', () => {
      expect(useGalleryStore.getState().artifacts).toEqual([]);
    });

    it('starts with empty search string', () => {
      expect(useGalleryStore.getState().search).toBe('');
    });

    it('starts with loading false', () => {
      expect(useGalleryStore.getState().loading).toBe(false);
    });

    it('starts with no activeProjectFilter', () => {
      expect(useGalleryStore.getState().activeProjectFilter).toBeNull();
    });
  });

  // ---------------------------------------------------------------------------
  // loadArtifacts
  // ---------------------------------------------------------------------------

  describe('loadArtifacts', () => {
    it('populates artifacts from persistence layer', async () => {
      mockListArtifacts.mockResolvedValueOnce(MOCK_ARTIFACTS);

      await act(async () => {
        await useGalleryStore.getState().loadArtifacts();
      });

      expect(useGalleryStore.getState().artifacts).toEqual(MOCK_ARTIFACTS);
    });

    it('sets loading true during fetch and false after', async () => {
      let resolveFn: (value: CanvasArtifact[]) => void;
      const pending = new Promise<CanvasArtifact[]>((r) => {
        resolveFn = r;
      });
      mockListArtifacts.mockReturnValueOnce(pending);

      const loadPromise = useGalleryStore.getState().loadArtifacts();
      expect(useGalleryStore.getState().loading).toBe(true);

      await act(async () => {
        resolveFn!(MOCK_ARTIFACTS);
        await loadPromise;
      });

      expect(useGalleryStore.getState().loading).toBe(false);
    });

    it('passes activeProjectFilter to listArtifacts', async () => {
      mockListArtifacts.mockResolvedValueOnce([]);
      useGalleryStore.setState({ activeProjectFilter: 'proj_abc' });

      await act(async () => {
        await useGalleryStore.getState().loadArtifacts();
      });

      expect(mockListArtifacts).toHaveBeenCalledWith('proj_abc');
    });

    it('calls listArtifacts with undefined when no project filter', async () => {
      mockListArtifacts.mockResolvedValueOnce([]);

      await act(async () => {
        await useGalleryStore.getState().loadArtifacts();
      });

      expect(mockListArtifacts).toHaveBeenCalledWith(undefined);
    });

    it('handles errors gracefully (sets loading false)', async () => {
      mockListArtifacts.mockRejectedValueOnce(new Error('DB error'));

      await act(async () => {
        await useGalleryStore.getState().loadArtifacts();
      });

      expect(useGalleryStore.getState().loading).toBe(false);
      expect(useGalleryStore.getState().artifacts).toEqual([]);
    });
  });

  // ---------------------------------------------------------------------------
  // setSearch
  // ---------------------------------------------------------------------------

  describe('setSearch', () => {
    it('updates the search string', () => {
      act(() => {
        useGalleryStore.getState().setSearch('dashboard');
      });

      expect(useGalleryStore.getState().search).toBe('dashboard');
    });

    it('search string is stored for component filtering', () => {
      act(() => {
        useGalleryStore.getState().setSearch('report');
      });

      expect(useGalleryStore.getState().search).toBe('report');
    });
  });

  // ---------------------------------------------------------------------------
  // setActiveProjectFilter
  // ---------------------------------------------------------------------------

  describe('setActiveProjectFilter', () => {
    it('sets the project filter', () => {
      act(() => {
        useGalleryStore.getState().setActiveProjectFilter('proj_abc');
      });

      expect(useGalleryStore.getState().activeProjectFilter).toBe('proj_abc');
    });

    it('clears filter when null', () => {
      useGalleryStore.setState({ activeProjectFilter: 'proj_abc' });

      act(() => {
        useGalleryStore.getState().setActiveProjectFilter(null);
      });

      expect(useGalleryStore.getState().activeProjectFilter).toBeNull();
    });
  });

  // ---------------------------------------------------------------------------
  // editArtifact
  // ---------------------------------------------------------------------------

  describe('editArtifact', () => {
    it('is a function on the store', () => {
      expect(typeof useGalleryStore.getState().editArtifact).toBe('function');
    });

    it('navigates to originating session when opening artifact with sourceConversationId', async () => {
      const sourceConvId = 'conv_source_123';
      const targetSession = { id: 'sess_target', conversationId: sourceConvId };
      const otherSession = { id: 'sess_other', conversationId: 'conv_other_456' };

      // Current session is different from the artifact's source
      mockActiveSession = { id: 'sess_current', conversationId: 'conv_current_789' };
      mockRecentSessions = [otherSession, targetSession];

      const loadedSession = {
        id: 'sess_target',
        conversationId: sourceConvId,
        displayName: 'Target Session',
        type: 'ad-hoc',
      };
      mockInvoke.mockResolvedValueOnce(loadedSession);

      const artifact = makeArtifact({
        id: 'art_nav_001',
        name: 'Navigated Widget',
        sourceConversationId: sourceConvId,
        spec: '{"version":1,"root":{"type":"Chart","props":{"data":[1,2,3]}}}',
      });

      await act(async () => {
        await useGalleryStore.getState().editArtifact(artifact);
      });

      // Should load the target session via invoke
      expect(mockInvoke).toHaveBeenCalledWith('load_session', { sessionId: 'sess_target' });
      // Should activate the loaded session
      expect(mockSetActiveSession).toHaveBeenCalledWith(loadedSession);
      // Should exit project view
      expect(mockExitProjectView).toHaveBeenCalled();
      // Should switch the canvas session
      expect(mockSwitchCanvasSession).toHaveBeenCalledWith(sourceConvId);
      // Legacy JSON spec renders as the retired-schema placeholder HTML
      expect(mockOpenHtmlArtifact).toHaveBeenCalledWith(LEGACY_ARTIFACT_HTML, 'Navigated Widget');
      // Should switch to chat view mode
      expect(mockSetViewMode).toHaveBeenCalledWith('chat');
    });

    it('falls back to current session when sourceConversationId is null', async () => {
      mockActiveSession = { id: 'sess_current', conversationId: 'conv_current' };

      const artifact = makeArtifact({
        id: 'art_no_source',
        name: 'No Source Widget',
        sourceConversationId: null,
        spec: '{"version":1,"root":{"type":"Image","props":{"src":"/img.png"}}}',
      });

      await act(async () => {
        await useGalleryStore.getState().editArtifact(artifact);
      });

      // Should NOT attempt session navigation
      expect(mockInvoke).not.toHaveBeenCalled();
      expect(mockSetActiveSession).not.toHaveBeenCalled();
      expect(mockSwitchCanvasSession).not.toHaveBeenCalled();
      // Should still open the artifact (legacy JSON spec → placeholder HTML)
      expect(mockOpenHtmlArtifact).toHaveBeenCalledWith(LEGACY_ARTIFACT_HTML, 'No Source Widget');
      // Should still switch to chat view
      expect(mockSetViewMode).toHaveBeenCalledWith('chat');
    });

    it('skips session switch when artifact belongs to already-active session', async () => {
      const sourceConvId = 'conv_already_active';

      // Active session IS the artifact's source session
      mockActiveSession = { id: 'sess_active', conversationId: sourceConvId };
      mockRecentSessions = [{ id: 'sess_active', conversationId: sourceConvId }];

      const artifact = makeArtifact({
        id: 'art_same_session',
        name: 'Same Session Widget',
        sourceConversationId: sourceConvId,
        spec: '{"version":1,"root":{"type":"Video","props":{"src":"/vid.mp4"}}}',
      });

      await act(async () => {
        await useGalleryStore.getState().editArtifact(artifact);
      });

      // Should NOT invoke load_session (already on correct session)
      expect(mockInvoke).not.toHaveBeenCalled();
      expect(mockSetActiveSession).not.toHaveBeenCalled();
      expect(mockExitProjectView).not.toHaveBeenCalled();
      expect(mockSwitchCanvasSession).not.toHaveBeenCalled();
      // Should still render the artifact (legacy JSON spec → placeholder HTML)
      expect(mockOpenHtmlArtifact).toHaveBeenCalledWith(
        LEGACY_ARTIFACT_HTML,
        'Same Session Widget',
      );
      expect(mockSetViewMode).toHaveBeenCalledWith('chat');
    });

    it('falls back gracefully when source session not in recentSessions', async () => {
      const sourceConvId = 'conv_missing_session';

      // Active session is different
      mockActiveSession = { id: 'sess_current', conversationId: 'conv_current' };
      // Recent sessions do NOT include the source conversation
      mockRecentSessions = [
        { id: 'sess_other1', conversationId: 'conv_other1' },
        { id: 'sess_other2', conversationId: 'conv_other2' },
      ];

      const artifact = makeArtifact({
        id: 'art_orphan',
        name: 'Orphaned Widget',
        sourceConversationId: sourceConvId,
        spec: '{"version":1,"root":{"type":"Chart","props":{}}}',
      });

      await act(async () => {
        await useGalleryStore.getState().editArtifact(artifact);
      });

      // Should NOT invoke — session not found in recentSessions
      expect(mockInvoke).not.toHaveBeenCalled();
      expect(mockSetActiveSession).not.toHaveBeenCalled();
      expect(mockSwitchCanvasSession).not.toHaveBeenCalled();
      // Should still render the artifact (graceful fallback; legacy JSON spec → placeholder HTML)
      expect(mockOpenHtmlArtifact).toHaveBeenCalledWith(LEGACY_ARTIFACT_HTML, 'Orphaned Widget');
      expect(mockSetViewMode).toHaveBeenCalledWith('chat');
    });
  });

  // ---------------------------------------------------------------------------
  // filteredArtifacts (derived)
  // ---------------------------------------------------------------------------

  describe('filteredArtifacts', () => {
    it('returns all artifacts when search is empty', () => {
      useGalleryStore.setState({ artifacts: MOCK_ARTIFACTS, search: '' });

      const filtered = useGalleryStore.getState().filteredArtifacts();
      expect(filtered).toHaveLength(3);
    });

    it('filters by name (case-insensitive)', () => {
      useGalleryStore.setState({ artifacts: MOCK_ARTIFACTS, search: 'sales' });

      const filtered = useGalleryStore.getState().filteredArtifacts();
      expect(filtered).toHaveLength(1);
      expect(filtered[0].name).toBe('Sales Dashboard');
    });

    it('filters by tags', () => {
      useGalleryStore.setState({ artifacts: MOCK_ARTIFACTS, search: 'quarterly' });

      const filtered = useGalleryStore.getState().filteredArtifacts();
      expect(filtered).toHaveLength(1);
      expect(filtered[0].name).toBe('Q1 Report');
    });

    it('returns empty array when nothing matches', () => {
      useGalleryStore.setState({ artifacts: MOCK_ARTIFACTS, search: 'nonexistent' });

      const filtered = useGalleryStore.getState().filteredArtifacts();
      expect(filtered).toHaveLength(0);
    });
  });
});
