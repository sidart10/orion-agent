/**
 * Tests for ParaProvider
 * TDD: RED Phase - Write failing tests FIRST
 *
 * ParaProvider is a React context provider that:
 * 1. Initializes PARA directories on app startup
 * 2. Shows loading screen during initialization
 * 3. Shows error screen with retry on failure
 * 4. Skips init outside Tauri environment
 * 5. Provides useParaStatus() hook for children
 *
 * NOTE: ParaProvider.tsx DOES NOT EXIST YET - these tests WILL FAIL
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ok, err } from 'neverthrow';

// =============================================================================
// Mocks Setup
// =============================================================================

// Mock Tauri environment
const mockTauri = vi.fn();
beforeEach(() => {
  // @ts-expect-error - mocking window property
  window.__TAURI__ = mockTauri;
  // Reset environment variable
  delete process.env.NEXT_PUBLIC_PARA_INIT;
});
afterEach(() => {
  // @ts-expect-error - cleaning up mock
  delete window.__TAURI__;
  vi.clearAllMocks();
});

// Mock initializeParaFilesystem from @/lib/para
vi.mock('@/lib/para', () => ({
  initializeParaFilesystem: vi.fn(),
}));

// Mock useParaSync hook (Phase 0.6: now called by ParaProvider)
vi.mock('@/hooks/useParaSync', () => ({
  useParaSync: vi.fn(),
}));

// Import after mocking
import { ParaProvider, useParaStatus } from '@/components/providers/ParaProvider';
import { initializeParaFilesystem } from '@/lib/para';

// =============================================================================
// Mock Helpers
// =============================================================================

/** Mock successful orchestration result */
const mockSuccessResult = () =>
  ok({
    root: { created: ['Orion'], skipped: [] },
    config: { created: true, path: 'Orion/.orion/config.yaml' },
    projects: { created: ['Orion/Projects'], skipped: [] },
    areas: { created: ['Orion/Areas'], skipped: [] },
    resources: {
      created: ['Orion/Resources'],
      skipped: [],
      indexPath: 'Orion/Resources/_index.yaml',
    },
    archive: {
      created: ['Orion/Archive'],
      skipped: [],
      indexCreated: true,
    },
    inbox: {
      created: ['Orion/Inbox'],
      skipped: [],
    },
    contacts: { created: true, indexPath: 'Orion/Resources/contacts/_index.yaml' },
  });

/** Mock error result for root phase */
const mockErrorResult = (
  phase = 'root',
  code = 'FS_ERROR',
  message = 'Permission denied'
) =>
  err({
    phase,
    code,
    message,
    cause: new Error(message),
  });

/** Setup mocks for successful initialization */
function setupSuccessfulMocks() {
  vi.mocked(initializeParaFilesystem).mockResolvedValue(mockSuccessResult());
}

/** Setup mocks for failed initialization */
function setupFailedMocks(
  phase = 'root',
  code = 'FS_ERROR',
  message = 'Permission denied'
) {
  vi.mocked(initializeParaFilesystem).mockResolvedValue(
    mockErrorResult(phase, code, message)
  );
}

// =============================================================================
// Tests: Loading State
// =============================================================================

describe('ParaProvider', () => {
  describe('non-blocking initialization', () => {
    it('renders children immediately during initialization (non-blocking)', async () => {
      // Make init slow — children should still render immediately
      vi.mocked(initializeParaFilesystem).mockImplementation(
        () =>
          new Promise((resolve) =>
            setTimeout(() => resolve(mockSuccessResult()), 100)
          )
      );

      render(
        <ParaProvider>
          <div>Child Content</div>
        </ParaProvider>
      );

      // Children render immediately — no loading screen blocks them
      expect(screen.getByText('Child Content')).toBeInTheDocument();
      expect(screen.queryByTestId('para-loading-screen')).not.toBeInTheDocument();
    });

    it('children remain visible after init completes', async () => {
      setupSuccessfulMocks();

      render(
        <ParaProvider>
          <div>Child Content</div>
        </ParaProvider>
      );

      // Children visible immediately
      expect(screen.getByText('Child Content')).toBeInTheDocument();

      // Still visible after init completes
      await waitFor(() => {
        expect(initializeParaFilesystem).toHaveBeenCalledTimes(1);
      });
      expect(screen.getByText('Child Content')).toBeInTheDocument();
    });
  });

  // ===========================================================================
  // Tests: Success State
  // ===========================================================================

  describe('successful initialization', () => {
    beforeEach(() => {
      setupSuccessfulMocks();
    });

    it('renders children after initialization succeeds', async () => {
      render(
        <ParaProvider>
          <div>Child Content</div>
        </ParaProvider>
      );

      await waitFor(() => {
        expect(screen.getByText('Child Content')).toBeInTheDocument();
      });
    });

    it('calls initializeParaFilesystem on mount', async () => {
      render(
        <ParaProvider>
          <div>Content</div>
        </ParaProvider>
      );

      await waitFor(() => {
        expect(initializeParaFilesystem).toHaveBeenCalledTimes(1);
      });
    });

    it('hides loading screen after success', async () => {
      render(
        <ParaProvider>
          <div>Content</div>
        </ParaProvider>
      );

      await waitFor(() => {
        expect(screen.queryByTestId('para-loading-screen')).not.toBeInTheDocument();
      });
    });
  });

  // ===========================================================================
  // Tests: Error State
  // ===========================================================================

  describe('error state', () => {
    it('shows error screen when initialization fails', async () => {
      setupFailedMocks('root', 'FS_ERROR', 'Permission denied');

      render(
        <ParaProvider>
          <div>Content</div>
        </ParaProvider>
      );

      await waitFor(() => {
        expect(screen.getByTestId('para-error-screen')).toBeInTheDocument();
      });
    });

    it('error screen displays error message', async () => {
      setupFailedMocks('root', 'FS_ERROR', 'Permission denied');

      render(
        <ParaProvider>
          <div>Content</div>
        </ParaProvider>
      );

      await waitFor(() => {
        expect(screen.getByText(/Permission denied/i)).toBeInTheDocument();
      });
    });

    it('error screen displays phase information', async () => {
      setupFailedMocks('directories', 'FS_ERROR', 'Failed to create Projects');

      render(
        <ParaProvider>
          <div>Content</div>
        </ParaProvider>
      );

      await waitFor(() => {
        // Should show which phase failed
        expect(screen.getByText(/directories/i)).toBeInTheDocument();
      });
    });

    it('error screen has retry button', async () => {
      setupFailedMocks();

      render(
        <ParaProvider>
          <div>Content</div>
        </ParaProvider>
      );

      await waitFor(() => {
        expect(screen.getByTestId('para-retry-button')).toBeInTheDocument();
      });
    });

    it('error screen blocks children (vault misconfigured)', async () => {
      setupFailedMocks();

      render(
        <ParaProvider>
          <div>Child Content</div>
        </ParaProvider>
      );

      await waitFor(() => {
        expect(screen.getByTestId('para-error-screen')).toBeInTheDocument();
      });

      // Error state blocks children — PARA failure means vault is broken
      expect(screen.queryByText('Child Content')).not.toBeInTheDocument();
    });
  });

  // ===========================================================================
  // Tests: Retry Functionality
  // ===========================================================================

  describe('retry functionality', () => {
    it('retry button triggers re-initialization', async () => {
      const user = userEvent.setup();

      // First call fails, second succeeds
      vi.mocked(initializeParaFilesystem)
        .mockResolvedValueOnce(mockErrorResult())
        .mockResolvedValueOnce(mockSuccessResult());

      render(
        <ParaProvider>
          <div>Child Content</div>
        </ParaProvider>
      );

      // Wait for error screen
      await waitFor(() => {
        expect(screen.getByTestId('para-error-screen')).toBeInTheDocument();
      });

      // Click retry
      await user.click(screen.getByTestId('para-retry-button'));

      // Should call initializeParaFilesystem again
      await waitFor(() => {
        expect(initializeParaFilesystem).toHaveBeenCalledTimes(2);
      });
    });

    it('renders children after successful retry', async () => {
      const user = userEvent.setup();

      // First call fails, second succeeds
      vi.mocked(initializeParaFilesystem)
        .mockResolvedValueOnce(mockErrorResult())
        .mockResolvedValueOnce(mockSuccessResult());

      render(
        <ParaProvider>
          <div>Child Content</div>
        </ParaProvider>
      );

      // Wait for error screen
      await waitFor(() => {
        expect(screen.getByTestId('para-error-screen')).toBeInTheDocument();
      });

      // Click retry
      await user.click(screen.getByTestId('para-retry-button'));

      // Should render children after successful retry
      await waitFor(() => {
        expect(screen.getByText('Child Content')).toBeInTheDocument();
      });
    });

    it('error screen disappears after successful retry', async () => {
      const user = userEvent.setup();

      // First call fails immediately
      vi.mocked(initializeParaFilesystem).mockResolvedValueOnce(mockErrorResult());

      render(
        <ParaProvider>
          <div>Content</div>
        </ParaProvider>
      );

      // Wait for error screen
      await waitFor(() => {
        expect(screen.getByTestId('para-error-screen')).toBeInTheDocument();
      });

      // Setup successful retry
      vi.mocked(initializeParaFilesystem).mockResolvedValueOnce(mockSuccessResult());

      // Click retry
      await user.click(screen.getByTestId('para-retry-button'));

      // Error screen should disappear, children should render
      await waitFor(() => {
        expect(screen.queryByTestId('para-error-screen')).not.toBeInTheDocument();
        expect(screen.getByText('Content')).toBeInTheDocument();
      });
    });
  });

  // ===========================================================================
  // Tests: Environment Detection
  // ===========================================================================

  describe('environment detection', () => {
    it('skips initialization outside Tauri environment', async () => {
      // Remove Tauri mock
      // @ts-expect-error - removing mock
      delete window.__TAURI__;

      render(
        <ParaProvider>
          <div>Child Content</div>
        </ParaProvider>
      );

      // Should render children immediately without calling init
      await waitFor(() => {
        expect(screen.getByText('Child Content')).toBeInTheDocument();
      });

      expect(initializeParaFilesystem).not.toHaveBeenCalled();
    });

    it('does not show loading screen outside Tauri', async () => {
      // Remove Tauri mock
      // @ts-expect-error - removing mock
      delete window.__TAURI__;

      render(
        <ParaProvider>
          <div>Content</div>
        </ParaProvider>
      );

      // Should not show loading screen
      expect(screen.queryByTestId('para-loading-screen')).not.toBeInTheDocument();
    });
  });

  // ===========================================================================
  // Tests: Escape Hatch (Environment Variable)
  // ===========================================================================

  describe('escape hatch', () => {
    it('skips initialization when NEXT_PUBLIC_PARA_INIT=false', async () => {
      process.env.NEXT_PUBLIC_PARA_INIT = 'false';

      render(
        <ParaProvider>
          <div>Child Content</div>
        </ParaProvider>
      );

      // Should render children immediately without calling init
      await waitFor(() => {
        expect(screen.getByText('Child Content')).toBeInTheDocument();
      });

      expect(initializeParaFilesystem).not.toHaveBeenCalled();
    });

    it('initializes when NEXT_PUBLIC_PARA_INIT=true', async () => {
      process.env.NEXT_PUBLIC_PARA_INIT = 'true';
      setupSuccessfulMocks();

      render(
        <ParaProvider>
          <div>Content</div>
        </ParaProvider>
      );

      await waitFor(() => {
        expect(initializeParaFilesystem).toHaveBeenCalled();
      });
    });

    it('initializes when NEXT_PUBLIC_PARA_INIT is not set (default behavior)', async () => {
      // env var not set (already cleared in beforeEach)
      setupSuccessfulMocks();

      render(
        <ParaProvider>
          <div>Content</div>
        </ParaProvider>
      );

      await waitFor(() => {
        expect(initializeParaFilesystem).toHaveBeenCalled();
      });
    });
  });
});

// =============================================================================
// Tests: useParaStatus Hook
// =============================================================================

describe('useParaStatus', () => {
  beforeEach(() => {
    vi.mocked(initializeParaFilesystem).mockResolvedValue(mockSuccessResult());
  });

  /** Test consumer component */
  function StatusConsumer() {
    const { state, retry } = useParaStatus();
    return (
      <div>
        <span data-testid="status">{state.status}</span>
        {state.error && <span data-testid="error">{state.error.message}</span>}
        {state.result && <span data-testid="result">has-result</span>}
        <button onClick={retry} data-testid="retry-from-hook">
          Retry
        </button>
      </div>
    );
  }

  it('provides state to children', async () => {
    render(
      <ParaProvider>
        <StatusConsumer />
      </ParaProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('status')).toHaveTextContent('ready');
    });
  });

  it('provides result when initialization succeeds', async () => {
    render(
      <ParaProvider>
        <StatusConsumer />
      </ParaProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('result')).toHaveTextContent('has-result');
    });
  });

  // NOTE: Children are not rendered during error state (blocking pattern)
  // So we cannot test accessing error state from useParaStatus inside children
  // The error is shown via ParaErrorScreen, not via hook access
  // Test removed: "provides error when initialization fails" - children blocked during error

  // NOTE: Retry is accessed via the error screen button, not via hook in children
  // Because children are blocked during error state
  // Test removed: "provides retry function" from children - use error screen button instead

  it('throws when used outside provider', () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(() => render(<StatusConsumer />)).toThrow(
      /useParaStatus must be used within ParaProvider/i
    );

    consoleSpy.mockRestore();
  });

  // NOTE: Children are not rendered during loading (blocking pattern)
  // Loading status is shown via ParaLoadingScreen, not accessible via hook
  // Test removed: "shows initializing status during loading" - children blocked during loading
});

// =============================================================================
// Tests: State Transitions
// NOTE: ParaProvider is non-blocking during init (children render immediately).
// It only blocks on error state (vault misconfigured — show retry UI).
// =============================================================================

describe('state transitions', () => {
  it('transitions from initializing -> ready on success (non-blocking)', async () => {
    vi.mocked(initializeParaFilesystem).mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 50));
      return mockSuccessResult();
    });

    render(
      <ParaProvider>
        <div data-testid="content">Content</div>
      </ParaProvider>
    );

    // Non-blocking: content visible immediately during init
    expect(screen.getByTestId('content')).toBeInTheDocument();
    expect(screen.queryByTestId('para-loading-screen')).not.toBeInTheDocument();

    // Content stays visible after init completes
    await waitFor(() => {
      expect(initializeParaFilesystem).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByTestId('content')).toBeInTheDocument();
  });

  it('transitions from initializing -> error on failure (blocks on error)', async () => {
    vi.mocked(initializeParaFilesystem).mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 50));
      return mockErrorResult();
    });

    render(
      <ParaProvider>
        <div data-testid="content">Content</div>
      </ParaProvider>
    );

    // Non-blocking: content visible during init
    expect(screen.getByTestId('content')).toBeInTheDocument();

    // After failure: error screen replaces children
    await waitFor(() => {
      expect(screen.getByTestId('para-error-screen')).toBeInTheDocument();
      expect(screen.queryByTestId('content')).not.toBeInTheDocument();
    });
  });

  it('transitions from error -> ready on retry (no loading screen)', async () => {
    const user = userEvent.setup();

    vi.mocked(initializeParaFilesystem)
      .mockResolvedValueOnce(mockErrorResult())
      .mockImplementation(async () => {
        await new Promise((r) => setTimeout(r, 50));
        return mockSuccessResult();
      });

    render(
      <ParaProvider>
        <div data-testid="content">Content</div>
      </ParaProvider>
    );

    // Wait for error screen
    await waitFor(() => {
      expect(screen.getByTestId('para-error-screen')).toBeInTheDocument();
    });

    // Click retry button on error screen
    await user.click(screen.getByTestId('para-retry-button'));

    // After successful retry, content should appear
    await waitFor(() => {
      expect(screen.getByTestId('content')).toBeInTheDocument();
      expect(screen.queryByTestId('para-error-screen')).not.toBeInTheDocument();
    });
  });
});
