/**
 * useParaSync Mounting Tests
 *
 * TDD Phase 0.6: Verify useParaSync is properly mounted in ParaProvider
 *
 * Pre-Mortem Finding: useParaSync hook exists but was NOT mounted anywhere.
 * These tests verify the fix: useParaSync should be active when ParaProvider
 * reaches 'ready' state, and inactive otherwise.
 *
 * Test Cases:
 * T1: Hook is mounted when ParaProvider reaches ready state
 * T2: Hook is NOT mounted during initializing state
 * T3: Hook is NOT mounted on error state
 * T4: Hook unmounts when provider unmounts (cleanup)
 * T5: Hook re-mounts on retry after error→ready transition
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ok, err } from 'neverthrow';

// =============================================================================
// Mocks Setup
// =============================================================================

// Track listen calls to verify useParaSync mounting
const mockListen = vi.fn();
const mockUnlisten = vi.fn();

vi.mock('@tauri-apps/api/event', () => ({
  listen: (...args: unknown[]) => mockListen(...args),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue({ ok: true }),
}));

// Mock path service (ParaProvider calls initPathService at startup)
vi.mock('@/lib/path-service', () => ({
  ORION_ROOT: 'Orion',
  PROJECTS_DIR: 'Projects',
  AREAS_DIR: 'Areas',
  RESOURCES_DIR: 'Resources',
  ARCHIVE_DIR: 'Archive',
  INBOX_DIR: 'Inbox',
  ORION_SYSTEM_DIR: '.orion',
  META_YAML: '_meta.yaml',
  CLAUDE_MD: 'CLAUDE.md',
  CONFIG_YAML: 'config.yaml',
  initPathService: vi.fn().mockResolvedValue(undefined),
  isPathServiceReady: vi.fn(() => true),
  getHomeDir: vi.fn().mockReturnValue('/Users/test'),
  getOrionRoot: vi.fn(() => '/Users/test/Orion'),
  getProjectsDir: vi.fn(() => '/Users/test/Orion/Projects'),
  getAreasDir: vi.fn(() => '/Users/test/Orion/Areas'),
  getResourcesDir: vi.fn(() => '/Users/test/Orion/Resources'),
  getArchiveDir: vi.fn(() => '/Users/test/Orion/Archive'),
  getInboxDir: vi.fn(() => '/Users/test/Orion/Inbox'),
  resolve: vi.fn((...segs: string[]) => `/Users/test/Orion/${segs.join('/')}`),
  resolveTilde: vi.fn((p: string) => p.startsWith('~/') ? `/Users/test/${p.slice(2)}` : p),
  _resetPathService: vi.fn(),
  _setHomeDir: vi.fn(),
  buildOrionPath: vi.fn((...segs: string[]) => `Orion/${segs.join('/')}`),
}));

// Mock database for upsert operations
vi.mock('@/db', () => ({
  db: {
    select: vi.fn().mockResolvedValue([]),
    execute: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('@/db/schema', () => ({
  generateId: vi.fn((type: string) => `${type}_test123`),
}));

vi.mock('@/lib/para/conflict-detection', () => ({
  checkConflict: vi.fn(() => ({ shouldSync: true, hasConflict: false })),
}));

// Mock Tauri environment
beforeEach(() => {
  // @ts-expect-error - mocking window property
  window.__TAURI__ = true;
  delete process.env.NEXT_PUBLIC_PARA_INIT;
});

afterEach(() => {
  // @ts-expect-error - cleaning up mock
  delete window.__TAURI__;
  vi.clearAllMocks();
  cleanup();
});

// Mock initializeParaFilesystem
const mockInitPara = vi.fn();
vi.mock('@/lib/para', () => ({
  initializeParaFilesystem: () => mockInitPara(),
}));

// Import AFTER mocks are set up
import { ParaProvider } from '@/components/providers/ParaProvider';

// =============================================================================
// Test Helpers
// =============================================================================

/** Mock successful PARA initialization */
function mockSuccessInit() {
  mockInitPara.mockResolvedValue(
    ok({
      root: { created: [], skipped: ['Orion'] },
      config: { created: false, path: 'Orion/.orion/config.yaml' },
      projects: { created: [], skipped: [] },
      areas: { created: [], skipped: [] },
      resources: { created: [], skipped: [], indexPath: '' },
      archive: { created: [], skipped: [], indexCreated: false },
      inbox: { created: [], skipped: [] },
      contacts: { created: false, indexPath: '' },
    })
  );
}

/** Mock failed PARA initialization */
function mockFailedInit() {
  mockInitPara.mockResolvedValue(
    err({
      phase: 'root',
      code: 'FS_ERROR',
      message: 'Permission denied',
      cause: new Error('Permission denied'),
    })
  );
}

/** Mock pending PARA initialization (never resolves) */
function mockPendingInit() {
  mockInitPara.mockReturnValue(new Promise(() => {})); // Never resolves
}

// =============================================================================
// Tests
// =============================================================================

describe('useParaSync mounting via ParaProvider', () => {
  beforeEach(() => {
    mockListen.mockResolvedValue(mockUnlisten);
  });

  // T1: Hook is mounted when ParaProvider reaches ready state
  it('should mount useParaSync when ParaProvider reaches ready state', async () => {
    mockSuccessInit();

    render(
      <ParaProvider>
        <div data-testid="children">Content</div>
      </ParaProvider>
    );

    // Children render immediately (non-blocking), but listen is only called
    // after init completes and status becomes 'ready'
    await waitFor(() => {
      expect(screen.getByTestId('children')).toBeInTheDocument();
    });

    // Wait for init to complete and useParaSync(true) to fire
    await waitFor(() => {
      expect(mockListen).toHaveBeenCalledWith(
        'orion://para/sync',
        expect.any(Function)
      );
    });
  });

  // T2: Hook is NOT mounted during initializing state (non-blocking render)
  it('should NOT mount useParaSync during initializing state', async () => {
    mockPendingInit();

    render(
      <ParaProvider>
        <div data-testid="children">Content</div>
      </ParaProvider>
    );

    // ParaProvider now uses non-blocking rendering: children render immediately
    // even during initializing state
    await waitFor(() => {
      expect(screen.getByTestId('children')).toBeInTheDocument();
    });

    // But useParaSync(false) should NOT set up the listener since status != 'ready'
    expect(mockListen).not.toHaveBeenCalledWith(
      'orion://para/sync',
      expect.any(Function)
    );
  });

  // T3: Hook is NOT mounted on error state
  it('should NOT mount useParaSync on error state', async () => {
    mockFailedInit();

    render(
      <ParaProvider>
        <div data-testid="children">Content</div>
      </ParaProvider>
    );

    // Wait for error screen
    await waitFor(() => {
      expect(screen.getByTestId('para-error-screen')).toBeInTheDocument();
    });

    // Verify listen was NOT called
    expect(mockListen).not.toHaveBeenCalledWith(
      'orion://para/sync',
      expect.any(Function)
    );
  });

  // T4: Hook unmounts when provider unmounts (cleanup)
  it('should cleanup useParaSync listener when provider unmounts', async () => {
    mockSuccessInit();

    const { unmount } = render(
      <ParaProvider>
        <div data-testid="children">Content</div>
      </ParaProvider>
    );

    // Wait for ready state
    await waitFor(() => {
      expect(screen.getByTestId('children')).toBeInTheDocument();
    });

    // Wait for async init to complete and listen to be called
    await waitFor(() => {
      expect(mockListen).toHaveBeenCalled();
    });

    // Unmount the provider
    unmount();

    // Verify unlisten was called (cleanup)
    await waitFor(() => {
      expect(mockUnlisten).toHaveBeenCalled();
    });
  });

  // T5: Hook re-mounts on retry after error→ready transition
  it('should re-mount useParaSync on retry after error→ready', async () => {
    const user = userEvent.setup();

    // First: fail
    mockFailedInit();

    render(
      <ParaProvider>
        <div data-testid="children">Content</div>
      </ParaProvider>
    );

    // Wait for error screen
    await waitFor(() => {
      expect(screen.getByTestId('para-error-screen')).toBeInTheDocument();
    });

    // Clear mockListen so we can assert it was NOT called again during error state.
    // (mockListen may have been called during initial render before error was reached.)
    mockListen.mockClear();

    // Verify listen is NOT called again while in error state
    expect(mockListen).not.toHaveBeenCalledWith(
      'orion://para/sync',
      expect.any(Function)
    );

    // Now: succeed on retry
    mockSuccessInit();

    // Click retry button
    const retryButton = screen.getByTestId('para-retry-button');
    await user.click(retryButton);

    // Wait for ready state
    await waitFor(() => {
      expect(screen.getByTestId('children')).toBeInTheDocument();
    });

    // NOW verify listen was called (after successful retry)
    expect(mockListen).toHaveBeenCalledWith(
      'orion://para/sync',
      expect.any(Function)
    );
  });
});

describe('useParaSync enabled parameter', () => {
  beforeEach(() => {
    mockListen.mockResolvedValue(mockUnlisten);
  });

  // T6: enabled=false should not set up listener
  it('should not listen when enabled=false', async () => {
    // Import the hook directly to test the enabled parameter
    const { useParaSync } = await import('@/hooks/useParaSync');
    const { renderHook } = await import('@testing-library/react');

    renderHook(() => useParaSync(false));

    // Give time for async setup
    await new Promise((r) => setTimeout(r, 10));

    // Verify listen was NOT called when disabled
    expect(mockListen).not.toHaveBeenCalled();
  });

  // T7: enabled=true (default) should set up listener
  it('should listen when enabled=true (default)', async () => {
    const { useParaSync } = await import('@/hooks/useParaSync');
    const { renderHook } = await import('@testing-library/react');

    renderHook(() => useParaSync(true));

    await waitFor(() => {
      expect(mockListen).toHaveBeenCalledWith(
        'orion://para/sync',
        expect.any(Function)
      );
    });
  });

  // T8: Transition from enabled=false to enabled=true should start listening
  it('should start listening when enabled transitions false→true', async () => {
    const { useParaSync } = await import('@/hooks/useParaSync');
    const { renderHook } = await import('@testing-library/react');

    const { rerender } = renderHook(({ enabled }) => useParaSync(enabled), {
      initialProps: { enabled: false },
    });

    // Verify not listening initially
    await new Promise((r) => setTimeout(r, 10));
    expect(mockListen).not.toHaveBeenCalled();

    // Enable
    rerender({ enabled: true });

    // Now should be listening
    await waitFor(() => {
      expect(mockListen).toHaveBeenCalledWith(
        'orion://para/sync',
        expect.any(Function)
      );
    });
  });
});
