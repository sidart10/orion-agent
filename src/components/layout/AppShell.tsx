/**
 * AppShell Component
 * Story 1.4 + Story 1.5 + Story 1.6 + Story 1.10 + Story 1.11 + Story 1.12: Layout Structure
 *
 * Main layout wrapper that provides the three-column structure:
 * - Left Sidebar (280px desktop, 48px laptop, overlay tablet) - GTD navigation
 * - Main Content (flex-1) - Chat column
 * - Right Panel (480px desktop/laptop, 100% tablet) - Canvas column
 *
 * Layout Reference:
 * +----------------+----------------------+------------------+
 * |  LEFT SIDEBAR  |      CHAT AREA       |   RIGHT PANEL    |
 * |     280px      |      (flex-1)        |   (320px/480px)  |
 * +----------------+----------------------+------------------+
 *
 * Desktop (>=1280px):
 * +--------+---------------+------------------+
 * | GTD    |     CHAT      |      CANVAS      |
 * | 280px  |   min:400px   |       480px      |
 * +--------+---------------+------------------+
 *
 * Laptop (1024-1279px):
 * +------+-------------------------+
 * | 48px |          CHAT           |
 * | icon |        flex-1           |
 * +------+-------------------------+
 *   Canvas overlays as fixed panel →
 *
 * Tablet (<1024px) - Story 1.12:
 * +---------------------------+
 * | [≡]       CHAT            |
 * |         full-width        |
 * +---------------------------+
 *   Sidebar slides in from left as overlay
 *   Canvas opens as full-width overlay
 *
 * Story 1.12 Acceptance Criteria:
 * - AC#1: At <1024px, sidebar hidden by default, chat takes full width
 * - AC#2: Hamburger menu click → sidebar slides in as overlay (280px)
 * - AC#3: Sidebar closes on: click outside, ESC, focus trapped while open
 * - AC#4: Canvas opens as full-width overlay
 * - AC#5: No horizontal scrolling
 * - AC#6: Above 1024px → transitions to laptop mode
 * - AC#7: Hamburger in top-left, 44x44px touch target
 */

'use client';

import {
  lazy,
  Suspense,
  useEffect,
  useCallback,
  useRef,
  useState,
  useMemo,
} from 'react';
import { Group, Panel, useDefaultLayout, useGroupRef } from 'react-resizable-panels';
import { useShallow } from 'zustand/react/shallow';
import { Sidebar } from '@/components/sidebar';
import { ChatColumn } from '@/components/chat';
import { ContextSidebar } from '@/components/context';
import { CanvasColumn, CanvasResizeHandle } from '@/components/canvas';
import { HamburgerMenu } from './HamburgerMenu';
import { Backdrop } from './Backdrop';
import { useBreakpoint } from '@/hooks';
import { useLayoutStore, isCanvasSuppressedView, type ViewMode } from '@/stores/layoutStore';
import { useCanvasStore, switchCanvasSession } from '@/stores/canvasStore';
import { AppErrorBoundary } from './AppErrorBoundary';
import {
  useStreamingContext,
  useStreamingStore,
  useStreamingSelector,
} from '@/components/providers/StreamingProvider';
import { useSessionLoader, RECENT_SESSIONS_LIMIT } from '@/hooks/useSessionLoader';
import { useSessionStore } from '@/stores/sessionStore';
import type { Session } from '@/stores/sessionStore';
import { invoke } from '@tauri-apps/api/core';
import { createSession } from '@/lib/ipc/conversation';
import { useCanvasToolInterceptor } from '@/hooks/useCanvasToolInterceptor';
import { useProjectStore } from '@/stores/projectStore';
import type { ParaProject } from '@/db/schema';
import { usePendingPromptStore } from '@/stores/pendingPromptStore';
import { ProjectDashboard, ProjectContextSidebar } from '@/components/project';
import { useNotificationListener } from '@/hooks/useNotificationListener';
import { useBackgroundNotifications } from '@/hooks/useBackgroundNotifications';
import { logger } from '@/lib/logger';
import { useAuthStore } from '@/stores/authStore';
import { VaultProvider } from '@/components/providers/VaultProvider';
import { DatabaseProvider } from '@/components/providers/DatabaseProvider';
import { ParaProvider } from '@/components/providers/ParaProvider';
import { useAttachmentStore } from '@/stores/attachmentStore';
import { AttachmentSwitchDialog } from '@/components/chat/AttachmentSwitchDialog';
import { ArchiveOpenTasksDialog } from '@/components/library/archive/ArchiveOpenTasksDialog';

import OnboardingGate from '@/components/onboarding/OnboardingGate';
import { GlobalSurroundingPopoverHost } from '@/components/chat/GlobalSurroundingPopoverHost';
import { ByokFailureBanner } from '@/components/credentials/ByokFailureBanner';
import { useEntityNavigation } from '@/hooks/useEntityNavigation';

const MarketplaceColumn = lazy(() =>
  import('@/components/marketplace/MarketplaceColumn').then((m) => ({
    default: m.MarketplaceColumn,
  })),
);

const CanvasGallery = lazy(() =>
  import('@/components/gallery/CanvasGallery').then((m) => ({
    default: m.CanvasGallery,
  })),
);

const LibraryColumn = lazy(() =>
  import('@/components/library/LibraryColumn').then((m) => ({
    default: m.LibraryColumn,
  })),
);

const AutomationsColumn = lazy(() =>
  import('@/components/automations/AutomationsColumn').then((m) => ({
    default: m.AutomationsColumn,
  })),
);

const CanvasAppView = lazy(() =>
  import('@/components/canvas-app/CanvasAppView').then((m) => ({
    default: m.CanvasAppView,
  })),
);

const StudioColumn = lazy(() =>
  import('@/components/studio').then((m) => ({
    default: m.StudioColumn,
  })),
);

const ExploreView = lazy(() =>
  import('@/components/explore').then((m) => ({
    default: m.ExploreView,
  })),
);

// ---------------------------------------------------------------------------
// NON_CHAT_VIEWS — the 7 explicit full-page cases in ActiveView's switch.
// Every other viewMode (i.e. 'chat') is the persistent chat surface: AppShell
// keeps ChatColumnHost MOUNTED (display-hidden) on these views so returning
// to chat never remounts ChatColumn / re-renders the full markdown history.
// Keep in sync with the ActiveView switch below — its default case IS chat.
// ---------------------------------------------------------------------------
const NON_CHAT_VIEWS: ReadonlySet<ViewMode> = new Set<ViewMode>([
  'marketplace',
  'gallery',
  'resources',
  'studio',
  'automations',
  'explore',
  'canvas-app',
]);

// ---------------------------------------------------------------------------
// ChatColumnHost — the ONLY consumer of the legacy per-frame streaming
// context outside the provider. Rendering ChatColumn through this host keeps
// the ~60/s context churn scoped to the chat subtree instead of re-rendering
// AppShellContent. ChatColumn's prop contract is unchanged.
// ---------------------------------------------------------------------------
function ChatColumnHost() {
  const streamingMachine = useStreamingContext();
  return <ChatColumn streamingMachine={streamingMachine} />;
}

// ---------------------------------------------------------------------------
// StreamingSideEffectsHost — hosts the hooks that must observe every stream
// tick (canvas tool interception, background-agent toasts) in a leaf that
// renders null, so their per-frame re-renders never cascade through the shell.
// ---------------------------------------------------------------------------
function StreamingSideEffectsHost() {
  // Wire canvas MCP tool interceptor (Epic 7: Canvas system)
  const activityStream = useStreamingSelector((s) => s.activityStream);
  useCanvasToolInterceptor(activityStream);

  // Background agent completion toast + sound (Phase 1: Unified Delegation Pipeline)
  useBackgroundNotifications();

  return null;
}

// ---------------------------------------------------------------------------
// ActiveView — extracted from duplicated viewMode switch blocks (Phase 3)
// Checks isViewingProjectLanding FIRST (project landing takes priority).
// Used identically in both resizable (PanelGroup) and non-resizable layouts.
// Rendered only when !isChatView — the chat surface itself lives in the
// always-mounted ChatColumnHost sibling, so the default case returns null.
// ---------------------------------------------------------------------------
interface ActiveViewProps {
  viewMode: ViewMode;
  isViewingProjectLanding: boolean;
  currentProject: ParaProject | null;
  onStartSession: (message: string) => void;
  onSelectSession: (sessionId: string) => void;
}

function ActiveView({
  viewMode,
  isViewingProjectLanding,
  currentProject,
  onStartSession,
  onSelectSession,
}: ActiveViewProps) {
  if (isViewingProjectLanding && currentProject) {
    return (
      <ProjectDashboard
        project={currentProject}
        onStartSession={onStartSession}
        onSelectSession={onSelectSession}
      />
    );
  }

  switch (viewMode) {
    case 'marketplace':
      return (
        <Suspense fallback={null}>
          <MarketplaceColumn />
        </Suspense>
      );
    case 'gallery':
      return (
        <Suspense fallback={null}>
          <CanvasGallery />
        </Suspense>
      );
    case 'resources':
      return (
        <Suspense fallback={null}>
          <LibraryColumn />
        </Suspense>
      );
    case 'studio':
      return (
        <Suspense fallback={null}>
          <StudioColumn />
        </Suspense>
      );
    case 'automations':
      return (
        <Suspense fallback={null}>
          <AutomationsColumn />
        </Suspense>
      );
    case 'explore':
      return (
        <Suspense fallback={null}>
          <ExploreView />
        </Suspense>
      );
    case 'canvas-app':
      return (
        <Suspense fallback={null}>
          <CanvasAppView />
        </Suspense>
      );
    default:
      // The chat surface renders via the always-mounted ChatColumnHost
      // sibling (see NON_CHAT_VIEWS above) — nothing to render here.
      return null;
  }
}

export function AppShell() {
  const authUser = useAuthStore((s) => s.user);
  const authLoading = useAuthStore((s) => s.loading);
  const authError = useAuthStore((s) => s.error);

  if (authLoading || !authUser) {
    if (authLoading && authError) {
      return (
        <div className="flex h-screen items-center justify-center bg-orion-bg px-6">
          <div
            role="alert"
            className="max-w-md border border-orion-error/30 bg-orion-bg-secondary px-5 py-4 text-center"
          >
            <p className="text-sm font-medium text-orion-error">Profile setup needs attention</p>
            <p className="mt-2 text-xs leading-relaxed text-orion-fg-muted">{authError}</p>
          </div>
        </div>
      );
    }
    return (
      <div className="flex h-screen items-center justify-center bg-orion-bg">
        <div className="h-8 w-8 animate-spin border-2 border-orion-fg-muted border-t-orion-fg mx-auto" />
      </div>
    );
  }

  // VaultProvider ensures per-profile vault dirs exist before DB/PARA init.
  return (
    <VaultProvider key={authUser.uid} uid={authUser.uid}>
      <DatabaseProvider>
        <ParaProvider>
          <OnboardingGate>
            <AppShellContent />
          </OnboardingGate>
        </ParaProvider>
      </DatabaseProvider>
    </VaultProvider>
  );
}

/**
 * Inner content component that uses hooks requiring DatabaseProvider context.
 * Separated from AppShell because hooks (useSessionLoader → useDatabaseStatus)
 * must run INSIDE the provider tree, not above it.
 */
function AppShellContent() {
  const { isSidebarCollapsed, isSidebarOverlay, isCanvasOverlay, isCanvasFullWidth } =
    useBreakpoint();

  const {
    isSidebarOverlayOpen,
    closeSidebarOverlay,
    toggleSidebarOverlay,
    isSidebarManuallyCollapsed,
    isContextSidebarCollapsed,
    viewMode,
  } = useLayoutStore(
    useShallow((s) => ({
      isSidebarOverlayOpen: s.isSidebarOverlayOpen,
      closeSidebarOverlay: s.closeSidebarOverlay,
      toggleSidebarOverlay: s.toggleSidebarOverlay,
      isSidebarManuallyCollapsed: s.isSidebarManuallyCollapsed,
      isContextSidebarCollapsed: s.isContextSidebarCollapsed,
      viewMode: s.viewMode,
    })),
  );

  // Canvas state for resizable layout
  const isCanvasOpen = useCanvasStore((s) => s.isCanvasOpen);
  const isCanvasFullscreen = useCanvasStore((s) => s.isCanvasFullscreen);
  const groupRef = useGroupRef();

  // Model A — canvas priority on the right side (visual-pass TASK-004).
  // Opening the canvas auto-collapses the context rail; closing restores it —
  // but ONLY if we collapsed it (a user's manual collapse before the canvas
  // opened is respected; don't fight the user). Action coupling only — no new
  // store state.
  const contextWasExpandedRef = useRef(false);
  const prevCanvasOpenRef = useRef(isCanvasOpen);
  useEffect(() => {
    const prev = prevCanvasOpenRef.current;
    prevCanvasOpenRef.current = isCanvasOpen;
    const layout = useLayoutStore.getState();
    if (isCanvasOpen && !prev) {
      contextWasExpandedRef.current = !layout.isContextSidebarCollapsed;
      layout.collapseContextSidebar();
    } else if (!isCanvasOpen && prev && contextWasExpandedRef.current) {
      layout.expandContextSidebar();
    }
  }, [isCanvasOpen]);

  // Persist layout to localStorage (ELEPHANT mitigation: versioned key)
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: 'orion-canvas-split-v1',
  });

  // Fix #3: Don't persist fullscreen layout to localStorage (race condition)
  const isFullscreenRef = useRef(isCanvasFullscreen);
  isFullscreenRef.current = isCanvasFullscreen;
  const handleLayoutChanged = useCallback(
    (...args: Parameters<typeof onLayoutChanged>) => {
      if (isFullscreenRef.current) return;
      onLayoutChanged(...args);
    },
    [onLayoutChanged],
  );

  // Whether to use the resizable PanelGroup layout (desktop with canvas open)
  // Canvas-app mode always uses non-resizable (full width, no split panels)
  // Full-page view modes bypass the resizable split entirely
  // canvas-app is the ONLY true full-page mode (it IS a full-canvas viewer)
  const isFullPageMode = viewMode === 'canvas-app';
  // Full-page views need more space than chat when inside the PanelGroup
  const isFullPageLeftPanel =
    viewMode === 'gallery' || viewMode === 'marketplace' || viewMode === 'automations';
  // RENDER INVARIANT (the real "wrong canvas on Explore" fix): a full-page view
  // (Explore, Studio, Gallery, …) owns the whole content area, so the chat canvas
  // must NEVER render there — regardless of how `isCanvasOpen` got flipped on
  // (session switch, an agent's canvas tool, a background-run panel, …). This is
  // a structural guard, not the old action-coupling that only fired on navigation.
  // `canvas-app` is excluded (it IS the full-canvas viewer). Single source of
  // truth: layoutStore.isCanvasSuppressedView.
  const canvasSuppressed = isCanvasSuppressedView(viewMode);
  const useResizableLayout =
    isCanvasOpen && !isCanvasOverlay && !isFullPageMode && !canvasSuppressed;

  // Session persistence fix: StreamingProvider in layout.tsx survives route
  // changes (/ -> /settings -> /), preventing XState subscription teardown and
  // stale data overwrite on remount. AppShellContent consumes only the STABLE
  // store handle — never the per-frame legacy context — so it does not
  // re-render on stream ticks. Event handlers read the live snapshot via
  // streamingStore.getSnapshot(); the per-frame hooks live in
  // StreamingSideEffectsHost; ChatColumn subscribes via ChatColumnHost.
  const streamingStore = useStreamingStore();

  // Load session on app launch (Story 3.9)
  useSessionLoader();

  // SDK Notification events forwarded from sidecar (orion://notification)
  useNotificationListener();

  // THE single `orion:navigate-entity` listener (memory-graph-consolidation,
  // Task 6). Mounted once here; projects leave Explore for the project landing,
  // while non-project entities remain detailed in Explore's ConnectionsRail.
  useEntityNavigation();

  // Session store for managing active session (TIGER-3)
  const setActiveSession = useSessionStore((s) => s.setActiveSession);
  const setRecentSessions = useSessionStore((s) => s.setRecentSessions);
  const recentSessions = useSessionStore((s) => s.recentSessions);
  const conversationId = useSessionStore((s) => s.activeSession?.conversationId);

  // Phase 2: Swap canvas state when session changes
  useEffect(() => {
    if (!conversationId) return;
    switchCanvasSession(conversationId);
  }, [conversationId]);

  // Handle new session with proper guards (pre-mortem mitigation)
  // TIGER-3 FIX: Creates DB record, not just machine reset
  const handleNewSession = useCallback(async () => {
    // Reuse the current chat ONLY if it is an unsent ephemeral (never persisted).
    // NEVER consult the streaming machine snapshot here: it hydrates asynchronously
    // on session switch and reads 0 messages during the window, turning New Session
    // into a silent no-op from a session WITH history. For an
    // ephemeral session, though, a failed turn can leave it unpromoted after a
    // user message/error. In that case New Session must create a fresh blank
    // chat instead of reusing the failed one.
    const activeSession = useSessionStore.getState().activeSession;
    if (activeSession?.ephemeral) {
      const actorMessages = streamingStore.getSnapshot().messages ?? [];
      const storeMessageCount =
        (activeSession.messageCount ?? 0) + (activeSession.messages?.length ?? 0);
      const hasActiveRequest = useSessionStore
        .getState()
        .activeRequests.has(activeSession.conversationId);
      if (storeMessageCount === 0 && actorMessages.length === 0 && !hasActiveRequest) {
        useLayoutStore.getState().setViewMode('chat');
        useProjectStore.getState().exitProjectView();
        return;
      }
    }

    try {
      // EPHEMERAL session (no DB write). Every New Session click used to
      // INSERT a row immediately, littering the sidebar with zero-message
      // "Session at HH:MM" ghosts. Now we synthesize IDs locally (mirroring
      // Rust create_session's `orion-adhoc-{uuid}` / `conv_adhoc-{uuid}`
      // shapes) and let promoteEphemeralOnFirstDelta persist the pair via
      // ensure_session_row on the first successful reply token. A session
      // that never sends never touches the DB.
      const uuid = crypto.randomUUID();

      // Auto-inherit project context: when "New Session" is clicked while a
      // Project page is the active context, pre-attach the chat to that project
      // (still editable/clearable via the composer ProjectControl). The session
      // stays ephemeral — type='project' + projectId are forwarded by
      // promoteEphemeralOnFirstDelta into ensure_session_row on the first reply
      // token. `currentProjectId` is null when not in a project context → adhoc.
      const inheritProjectId = useProjectStore.getState().currentProjectId ?? undefined;
      const inheritProjectName = inheritProjectId
        ? useProjectStore.getState().allProjects.find((p) => p.id === inheritProjectId)?.name
        : undefined;

      const newSession = {
        id: `orion-adhoc-${uuid}`,
        displayName: `Session at ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
        type: (inheritProjectId ? 'project' : 'adhoc') as 'adhoc' | 'project',
        lastActive: new Date().toISOString(),
        messageCount: 0,
        conversationId: `conv_adhoc-${uuid}`, // TIGER-4: Include for message routing
        ephemeral: true,
        ...(inheritProjectId
          ? { projectId: inheritProjectId, projectName: inheritProjectName }
          : {}),
        messages: [], // Session (extends SessionMetadata) requires messages
      };

      // Update session store
      setActiveSession(newSession);

      // Switch to chat view when creating a new session
      useLayoutStore.getState().setViewMode('chat');

      // Exit project landing page if open (user clicked "New Session" from sidebar)
      useProjectStore.getState().exitProjectView();

      // NOT added to recentSessions here — promoteEphemeral prepends it once
      // the session actually persists (first delta). Keeps RECENT junk-free.
    } catch (error) {
      logger.error('Failed to create new session:', error);
      // Fallback: just reset machine (original behavior)
      streamingStore.getSnapshot().reset();
    }
  }, [setActiveSession, streamingStore]);

  // ──── Project Landing Page ────
  const currentProjectId = useProjectStore((s) => s.currentProjectId);
  const isViewingProjectLanding = useProjectStore((s) => s.isViewingProjectLanding);
  const exitProjectView = useProjectStore((s) => s.exitProjectView);
  const currentProject = useProjectStore(
    (s) => s.allProjects.find((p) => p.id === s.currentProjectId) ?? null,
  );

  // Whether the chat surface is the active content (ActiveView's old default
  // case). Chat stays MOUNTED either way — this only toggles visibility.
  const isChatView = !(isViewingProjectLanding && currentProject) && !NON_CHAT_VIEWS.has(viewMode);

  // T2 mitigation: Shared session creation helper (used by both handleNewSession and handleProjectNewSession)
  const createAndActivateSession = useCallback(
    async (type: 'adhoc' | 'project', projectId?: string) => {
      const { sessionId: newSessionId, conversationId: newConversationId } = await createSession(
        type,
        projectId,
      );

      const newSession = {
        id: newSessionId,
        displayName:
          type === 'project'
            ? 'Project Session'
            : `Session at ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
        type,
        lastActive: new Date().toISOString(),
        messageCount: 0,
        conversationId: newConversationId,
        ...(projectId ? { projectId } : {}),
        messages: [] as import('@/stores/sessionStore').ChatMessage[],
      };

      setActiveSession(newSession);

      const { messages: _, ...metadataOnly } = newSession;
      setRecentSessions([
        metadataOnly,
        ...(recentSessions || [])
          .filter((s) => s.id !== newSessionId)
          .slice(0, RECENT_SESSIONS_LIMIT - 1),
      ]);

      return newSessionId;
    },
    [setActiveSession, setRecentSessions, recentSessions],
  );

  // T1 mitigation: Use pendingPromptStore instead of setTimeout for session-send timing
  const handleProjectNewSession = useCallback(
    async (message: string) => {
      try {
        if (message.trim()) usePendingPromptStore.getState().setPending({ message });
        await createAndActivateSession('project', currentProjectId!);
        useLayoutStore.getState().setViewMode('chat');
        exitProjectView();
      } catch (error) {
        logger.error('Failed to create project session:', error);
        usePendingPromptStore.getState().consume();
      }
    },
    [currentProjectId, exitProjectView, createAndActivateSession],
  );

  // Phase 2: Attachment guard for project dashboard session switch
  const [pendingProjectSwitchId, setPendingProjectSwitchId] = useState<string | null>(null);
  const projectSwitchingRef = useRef(false);

  const handleProjectSessionSelect = useCallback(
    async (sessionId: string) => {
      // Attachment guard — show dialog if unsent attachments exist
      const currentConvId = useSessionStore.getState().activeSession?.conversationId;
      if (currentConvId) {
        const pending = useAttachmentStore.getState().getAttachments(currentConvId);
        if (pending.length > 0) {
          setPendingProjectSwitchId(sessionId);
          return;
        }
      }
      // Debounce — prevent concurrent switches
      if (projectSwitchingRef.current) return;
      projectSwitchingRef.current = true;
      try {
        const session = await invoke<Session>('load_session', { sessionId });
        setActiveSession(session);

        // Ensure session appears in sidebar recentSessions list
        // (this path bypasses createAndActivateSession which normally handles this)
        const { messages: _, ...sessionMeta } = session;
        const currentRecent = useSessionStore.getState().recentSessions || [];
        setRecentSessions([
          sessionMeta,
          ...currentRecent.filter((s) => s.id !== session.id).slice(0, RECENT_SESSIONS_LIMIT - 1),
        ]);

        useLayoutStore.getState().setViewMode('chat');
        exitProjectView();
      } catch (error) {
        logger.error('Failed to load project session:', error);
      } finally {
        projectSwitchingRef.current = false;
      }
    },
    [setActiveSession, setRecentSessions, exitProjectView],
  );

  const handleProjectSwitchConfirm = useCallback(async () => {
    if (!pendingProjectSwitchId) return;
    const currentConvId = useSessionStore.getState().activeSession?.conversationId;
    if (currentConvId) {
      useAttachmentStore.getState().clearAttachments(currentConvId);
    }
    const sessionId = pendingProjectSwitchId;
    setPendingProjectSwitchId(null);
    if (projectSwitchingRef.current) return;
    projectSwitchingRef.current = true;
    try {
      const session = await invoke<Session>('load_session', { sessionId });
      setActiveSession(session);

      // Ensure session appears in sidebar recentSessions list
      const { messages: _, ...sessionMeta } = session;
      const currentRecent = useSessionStore.getState().recentSessions || [];
      setRecentSessions([
        sessionMeta,
        ...currentRecent.filter((s) => s.id !== session.id).slice(0, RECENT_SESSIONS_LIMIT - 1),
      ]);

      useLayoutStore.getState().setViewMode('chat');
      exitProjectView();
    } catch (error) {
      logger.error('Failed to load project session:', error);
    } finally {
      projectSwitchingRef.current = false;
    }
  }, [pendingProjectSwitchId, setActiveSession, setRecentSessions, exitProjectView]);

  const handleProjectSwitchCancel = useCallback(() => {
    setPendingProjectSwitchId(null);
  }, []);

  // Close sidebar overlay when transitioning from tablet to larger breakpoint (AC#6)
  useEffect(() => {
    if (!isSidebarOverlay && isSidebarOverlayOpen) {
      closeSidebarOverlay();
    }
  }, [isSidebarOverlay, isSidebarOverlayOpen, closeSidebarOverlay]);

  // Fix #1: Reset fullscreen when leaving resizable mode (breakpoint transition)
  useEffect(() => {
    if (!useResizableLayout && isCanvasFullscreen) {
      useCanvasStore.getState().toggleCanvasFullscreen();
    }
  }, [useResizableLayout, isCanvasFullscreen]);

  // Fullscreen toggle: collapse/expand chat panel via imperative API
  useEffect(() => {
    if (!groupRef.current || !useResizableLayout) return;
    if (isCanvasFullscreen) {
      groupRef.current.setLayout({ chat: 0, canvas: 100 });
    } else {
      groupRef.current.setLayout({ chat: 50, canvas: 50 });
    }
  }, [isCanvasFullscreen, groupRef, useResizableLayout]);

  // Reset to balanced split when full-page view enters resizable mode
  // Prevents a stale persisted split (e.g., 30/70 from chat) from squeezing the full-page view
  useEffect(() => {
    if (!groupRef.current || !useResizableLayout || !isFullPageLeftPanel) return;
    groupRef.current.setLayout({ chat: 50, canvas: 50 });
  }, [isFullPageLeftPanel, useResizableLayout, groupRef]);

  // Keyboard shortcut: Cmd+N triggers new session via custom event from KeyboardShortcutProvider
  useEffect(() => {
    const handler = () => {
      handleNewSession();
    };
    window.addEventListener('orion:new-session', handler);
    return () => window.removeEventListener('orion:new-session', handler);
  }, [handleNewSession]);

  // Phase 2: Compute attachment count for project switch dialog
  const projectSwitchAttachmentCount = useMemo(() => {
    if (!conversationId || !pendingProjectSwitchId) return 0;
    return useAttachmentStore.getState().getAttachments(conversationId).length;
  }, [conversationId, pendingProjectSwitchId]);

  return (
    <>
      {/* Per-frame streaming side effects (canvas interceptor + background
          toasts) run in this null-rendering leaf so their stream-tick
          re-renders never cascade through AppShellContent. */}
      <StreamingSideEffectsHost />
      <div
        data-testid="app-shell"
        className="flex h-screen bg-orion-bg max-w-[100vw] overflow-x-hidden"
      >
        {/* Tablet: Show hamburger menu in header area */}
        {isSidebarOverlay && (
          <div
            data-testid="tablet-header"
            className="fixed top-0 left-0 h-18 z-30 flex items-center px-space-2"
          >
            <HamburgerMenu isOpen={isSidebarOverlayOpen} onToggle={toggleSidebarOverlay} />
          </div>
        )}

        {/* Sidebar backdrop for tablet (AC#3: click outside closes sidebar) */}
        {isSidebarOverlay && (
          <Backdrop
            visible={isSidebarOverlayOpen}
            onClick={closeSidebarOverlay}
            testId="sidebar-backdrop"
          />
        )}

        {/* Left Sidebar */}
        {isSidebarOverlay ? (
          // Tablet: Sidebar as overlay
          <Sidebar
            isOverlay={true}
            isOverlayOpen={isSidebarOverlayOpen}
            onCloseOverlay={closeSidebarOverlay}
            onNewSession={handleNewSession}
          />
        ) : (
          // Desktop/Laptop: Sidebar in flow
          // Collapsed if: breakpoint forces collapse OR user manually collapsed
          <Sidebar
            isCollapsed={isSidebarCollapsed || isSidebarManuallyCollapsed}
            onNewSession={handleNewSession}
          />
        )}

        {/* Main content area: Chat + Right panels */}
        <AppErrorBoundary fallbackLabel="Chat panel encountered an error">
          {useResizableLayout ? (
            /* Desktop with canvas open: resizable Group layout */
            <Group
              groupRef={groupRef}
              orientation="horizontal"
              defaultLayout={defaultLayout}
              onLayoutChanged={handleLayoutChanged}
              className="flex-1"
            >
              {/* Chat + Context panel — collapsible for fullscreen (TIGER-1 mitigation) */}
              <Panel id="chat" minSize={isFullPageLeftPanel ? 40 : 20} collapsible defaultSize={50}>
                <div className="flex h-full relative overflow-hidden">
                  {/* Chat stays MOUNTED across page switches (display-hidden
                      when another view is active) so returning to chat never
                      remounts ChatColumn / re-renders the message history. */}
                  <div className={isChatView ? 'flex-1 min-w-0 flex h-full' : 'hidden'}>
                    <ChatColumnHost />
                  </div>
                  {!isChatView && (
                    <ActiveView
                      viewMode={viewMode}
                      isViewingProjectLanding={isViewingProjectLanding}
                      currentProject={currentProject}
                      onStartSession={handleProjectNewSession}
                      onSelectSession={handleProjectSessionSelect}
                    />
                  )}
                  {/* Right sidebar: swap to ProjectContextSidebar in project view */}
                  {(viewMode === 'chat' || isViewingProjectLanding) &&
                    (isViewingProjectLanding && currentProject ? (
                      <ProjectContextSidebar
                        projectId={currentProject.id}
                        isCollapsed={isContextSidebarCollapsed}
                      />
                    ) : (
                      <ContextSidebar isCollapsed={isContextSidebarCollapsed} />
                    ))}
                </div>
              </Panel>
              <CanvasResizeHandle />
              {/* Canvas panel — min 30% for full-page views (they need more left space), 50% for chat */}
              <Panel id="canvas" defaultSize={50} minSize={isFullPageLeftPanel ? 30 : 50}>
                <CanvasColumn isResizable />
              </Panel>
            </Group>
          ) : (
            /* Non-resizable: no canvas, overlay mode, or sub-desktop breakpoint */
            <div className="flex-1 flex relative overflow-hidden">
              {/* Chat stays MOUNTED across page switches (display-hidden when
                  another view is active) so returning to chat never remounts
                  ChatColumn / re-renders the message history. */}
              <div className={isChatView ? 'flex-1 min-w-0 flex h-full' : 'hidden'}>
                <ChatColumnHost />
              </div>
              {!isChatView && (
                <ActiveView
                  viewMode={viewMode}
                  isViewingProjectLanding={isViewingProjectLanding}
                  currentProject={currentProject}
                  onStartSession={handleProjectNewSession}
                  onSelectSession={handleProjectSessionSelect}
                />
              )}
              {/* Right sidebar: swap to ProjectContextSidebar in project view */}
              {(viewMode === 'chat' || isViewingProjectLanding) &&
                (isViewingProjectLanding && currentProject ? (
                  <ProjectContextSidebar
                    projectId={currentProject.id}
                    isCollapsed={isContextSidebarCollapsed}
                  />
                ) : (
                  <ContextSidebar isCollapsed={isContextSidebarCollapsed} />
                ))}
              {/* Never render the chat canvas on a full-page view (Explore, Studio,
                  Gallery, …) — see canvasSuppressed above. canvas-app is excluded
                  and still renders its full-width canvas here. */}
              {!canvasSuppressed && (
                <CanvasColumn isOverlay={isCanvasOverlay} isFullWidth={isCanvasFullWidth} />
              )}
            </div>
          )}
        </AppErrorBoundary>
      </div>

      {/* Phase 2: Attachment switch confirmation dialog for project dashboard session switch */}
      {pendingProjectSwitchId !== null && (
        <AttachmentSwitchDialog
          attachmentCount={projectSwitchAttachmentCount}
          onConfirm={handleProjectSwitchConfirm}
          onCancel={handleProjectSwitchCancel}
        />
      )}

      {/* Open-tasks decision seam: a project archive blocked on open tasks
          (archiveStore.pendingTaskDecision) renders here, whichever surface
          initiated it — Archive hub, stale-candidate accept, project settings. */}
      <ArchiveOpenTasksDialog />

      {/* ISS-20260419-021 S-6: global surrounding-hover popover host —
          listens for mouseover on span[data-entity-id] anywhere in the doc */}
      <GlobalSurroundingPopoverHost />

      {/* VAL-031: BYOK credential-failure banner. Headless listener +
          fixed top banner — offers a one-click session fallback to Orion
          Credits when a BYOK key fails. AI-WITH-YOU seam: user-initiated. */}
      <ByokFailureBanner />
    </>
  );
}
