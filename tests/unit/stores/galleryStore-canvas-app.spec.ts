/**
 * Gallery Store — Canvas App Extensions
 * Phase 1: Canvas App ViewMode and Full-Page Component
 *
 * Tests new state and actions added for canvas-app mode:
 * - activeArtifact state
 * - openAsApp action (sets activeArtifact + switches viewMode)
 * - editArtifact action (renamed from openArtifact, preserves session navigation)
 * - closeApp action (clears activeArtifact + returns to gallery)
 *
 * @see src/stores/galleryStore.ts
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act } from '@testing-library/react';

// =============================================================================
// Mock Setup
// =============================================================================

const mockListArtifacts = vi.fn();

vi.mock('@/lib/canvas/artifact-persistence', () => ({
  listArtifacts: (...args: unknown[]) => mockListArtifacts(...args),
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

const NOW = '2026-03-14T12:00:00.000Z';

/** Placeholder HTML the store renders for legacy JSON widget specs (schema renderer retired) */
const LEGACY_ARTIFACT_HTML = `<main class="mx-auto max-w-2xl p-12"><h1 class="font-serif text-3xl">Legacy artifact</h1><p class="mt-4 text-orion-fg-muted">This item used Orion's retired schema renderer. Recreate it to save an HTML Canvas version.</p></main>`;

function makeArtifact(overrides: Partial<CanvasArtifact> = {}): CanvasArtifact {
  return {
    id: 'art_test001',
    name: 'Test Dashboard',
    description: 'A test artifact',
    spec: '{"root":"card-1","elements":{"card-1":{"type":"Card","props":{"title":"Test"}}}}',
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

describe('galleryStore — canvas-app extensions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRecentSessions = [];
    mockActiveSession = null;
    // Reset store to initial state
    useGalleryStore.setState({
      artifacts: [],
      search: '',
      loading: false,
      activeProjectFilter: null,
      activeArtifact: null,
    });
  });

  // ---------------------------------------------------------------------------
  // activeArtifact state
  // ---------------------------------------------------------------------------

  describe('activeArtifact', () => {
    it('starts as null', () => {
      expect(useGalleryStore.getState().activeArtifact).toBeNull();
    });
  });

  // ---------------------------------------------------------------------------
  // openAsApp
  // ---------------------------------------------------------------------------

  describe('openAsApp', () => {
    it('is a function on the store', () => {
      expect(typeof useGalleryStore.getState().openAsApp).toBe('function');
    });

    it('sets activeArtifact to the provided artifact', () => {
      const artifact = makeArtifact({ id: 'art_app_001', name: 'App Dashboard' });

      act(() => {
        useGalleryStore.getState().openAsApp(artifact);
      });

      expect(useGalleryStore.getState().activeArtifact).toEqual(artifact);
    });

    it('switches viewMode to canvas-app', () => {
      const artifact = makeArtifact();

      act(() => {
        useGalleryStore.getState().openAsApp(artifact);
      });

      expect(mockSetViewMode).toHaveBeenCalledWith('canvas-app');
    });

    it('does NOT navigate to originating session (standalone mode)', () => {
      const artifact = makeArtifact({ sourceConversationId: 'conv_123' });

      act(() => {
        useGalleryStore.getState().openAsApp(artifact);
      });

      // openAsApp should NOT try to switch sessions — that is editArtifact's job
      expect(mockInvoke).not.toHaveBeenCalled();
      expect(mockSetActiveSession).not.toHaveBeenCalled();
      expect(mockSwitchCanvasSession).not.toHaveBeenCalled();
    });

    it('does NOT open a canvas artifact (rendering happens in CanvasAppView)', () => {
      const artifact = makeArtifact();

      act(() => {
        useGalleryStore.getState().openAsApp(artifact);
      });

      expect(mockOpenHtmlArtifact).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // editArtifact (renamed from openArtifact)
  // ---------------------------------------------------------------------------

  describe('editArtifact', () => {
    it('is a function on the store', () => {
      expect(typeof useGalleryStore.getState().editArtifact).toBe('function');
    });

    it('navigates to originating session (same behavior as old openArtifact)', async () => {
      const sourceConvId = 'conv_edit_source';
      const targetSession = { id: 'sess_target', conversationId: sourceConvId };
      mockActiveSession = { id: 'sess_current', conversationId: 'conv_current' };
      mockRecentSessions = [targetSession];
      mockInvoke.mockResolvedValueOnce({
        id: 'sess_target',
        conversationId: sourceConvId,
        displayName: 'Target',
        type: 'adhoc',
      });

      const artifact = makeArtifact({
        id: 'art_edit_001',
        name: 'Edit Widget',
        sourceConversationId: sourceConvId,
      });

      await act(async () => {
        await useGalleryStore.getState().editArtifact(artifact);
      });

      expect(mockInvoke).toHaveBeenCalledWith('load_session', { sessionId: 'sess_target' });
      expect(mockSetActiveSession).toHaveBeenCalled();
      expect(mockSwitchCanvasSession).toHaveBeenCalledWith(sourceConvId);
      expect(mockOpenHtmlArtifact).toHaveBeenCalled();
      expect(mockSetViewMode).toHaveBeenCalledWith('chat');
    });

    it('opens artifact and switches to chat view when no sourceConversationId', async () => {
      const artifact = makeArtifact({
        id: 'art_no_source',
        sourceConversationId: null,
      });

      await act(async () => {
        await useGalleryStore.getState().editArtifact(artifact);
      });

      expect(mockOpenHtmlArtifact).toHaveBeenCalled();
      expect(mockSetViewMode).toHaveBeenCalledWith('chat');
      expect(mockInvoke).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // closeApp
  // ---------------------------------------------------------------------------

  describe('closeApp', () => {
    it('is a function on the store', () => {
      expect(typeof useGalleryStore.getState().closeApp).toBe('function');
    });

    it('clears activeArtifact', () => {
      const artifact = makeArtifact();
      useGalleryStore.setState({ activeArtifact: artifact });

      act(() => {
        useGalleryStore.getState().closeApp();
      });

      expect(useGalleryStore.getState().activeArtifact).toBeNull();
    });

    it('switches viewMode back to gallery', () => {
      const artifact = makeArtifact();
      useGalleryStore.setState({ activeArtifact: artifact });

      act(() => {
        useGalleryStore.getState().closeApp();
      });

      expect(mockSetViewMode).toHaveBeenCalledWith('gallery');
    });
  });

  // ---------------------------------------------------------------------------
  // openArtifact backward compat (should still exist as alias or renamed)
  // ---------------------------------------------------------------------------

  describe('backward compatibility', () => {
    it('editArtifact has the same session-navigation behavior as the old openArtifact', async () => {
      // This test verifies the rename didn't change behavior
      const artifact = makeArtifact({
        sourceConversationId: null,
        spec: '{"root":"r","elements":{"r":{"type":"Card","props":{}}}}',
      });

      await act(async () => {
        await useGalleryStore.getState().editArtifact(artifact);
      });

      // Same behavior: open artifact (legacy JSON spec → placeholder HTML), switch to chat
      expect(mockOpenHtmlArtifact).toHaveBeenCalledWith(LEGACY_ARTIFACT_HTML, artifact.name);
      expect(mockSetViewMode).toHaveBeenCalledWith('chat');
    });
  });
});
