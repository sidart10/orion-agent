/**
 * Tests for CapabilitiesSection
 * Privacy & Security — editorial transparency page.
 *
 * Covers:
 * - Trust banner
 * - What Orion Stores — info rows with Open links
 * - What Leaves Your Device — disclosure items
 * - Capabilities — click-to-cycle toggles (matching ChatInput pattern)
 * - Preference read/write via IPC
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { CapabilitiesSection } from '@/components/settings/CapabilitiesSection';

// =============================================================================
// Mock Setup
// =============================================================================

vi.mock('@/lib/ipc/preferences', () => ({
  getPreference: vi.fn(),
  setPreference: vi.fn(),
}));

vi.mock('@tauri-apps/api/path', () => ({
  appDataDir: vi
    .fn()
    .mockResolvedValue('/Users/testuser/Library/Application Support/com.orion.butler'),
}));

vi.mock('@/lib/path-service', () => ({
  getOrionRoot: vi.fn().mockReturnValue('/Users/testuser/Orion'),
  isPathServiceReady: vi.fn().mockReturnValue(true),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/lib/logger', () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  },
}));

import { getPreference, setPreference } from '@/lib/ipc/preferences';
import { invoke } from '@tauri-apps/api/core';
import { appDataDir } from '@tauri-apps/api/path';
import { getOrionRoot, isPathServiceReady } from '@/lib/path-service';

// =============================================================================
// Helper
// =============================================================================

function mockPreferences(overrides: Record<string, string> = {}) {
  const defaults: Record<string, string> = {
    web_search_enabled: 'enabled',
    file_edit_mode: 'prompt',
    code_execution_mode: 'sandboxed',
    ...overrides,
  };

  vi.mocked(getPreference).mockImplementation(async (key: string) => {
    return defaults[key] ?? null;
  });
  vi.mocked(setPreference).mockResolvedValue(undefined);
}

describe('CapabilitiesSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPreferences();
    vi.mocked(getOrionRoot).mockReturnValue('/Users/testuser/Orion');
    vi.mocked(isPathServiceReady).mockReturnValue(true);
    vi.mocked(appDataDir).mockResolvedValue(
      '/Users/testuser/Library/Application Support/com.orion.butler',
    );
    vi.mocked(invoke).mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  // ===========================================================================
  // Trust Banner
  // ===========================================================================
  describe('trust banner', () => {
    it('should render the local-first trust message', async () => {
      render(<CapabilitiesSection />);

      await waitFor(() => {
        expect(screen.getByText(/everything stays on your device/i)).toBeInTheDocument();
      });
    }, 15000);

    it('should have a trust-banner testid', () => {
      render(<CapabilitiesSection />);
      expect(screen.getByTestId('trust-banner')).toBeInTheDocument();
    }, 15000);
  });

  // ===========================================================================
  // What Orion Stores
  // ===========================================================================
  describe('What Orion Stores', () => {
    it('should render section header', async () => {
      render(<CapabilitiesSection />);

      await waitFor(() => {
        expect(screen.getByText('What Orion Stores')).toBeInTheDocument();
      });
    }, 15000);

    it('should render Conversations row', async () => {
      render(<CapabilitiesSection />);

      await waitFor(() => {
        expect(screen.getByText('Conversations')).toBeInTheDocument();
        expect(screen.getByText(/local database on this mac/i)).toBeInTheDocument();
      });
    }, 15000);

    it('should render Memory row', async () => {
      render(<CapabilitiesSection />);

      await waitFor(() => {
        expect(screen.getByText('Memory')).toBeInTheDocument();
        expect(screen.getByText(/learns from your conversations/i)).toBeInTheDocument();
      });
    }, 15000);

    it('should render Files & Notes row', async () => {
      render(<CapabilitiesSection />);

      await waitFor(() => {
        expect(screen.getByText('Files & Notes')).toBeInTheDocument();
      });
    }, 15000);

    it('should open conversations folder when clicked', async () => {
      const user = userEvent.setup();
      render(<CapabilitiesSection />);

      // Wait for async init (appDataDir resolves + preferences load)
      await waitFor(() => {
        expect(appDataDir).toHaveBeenCalled();
      });

      await user.click(screen.getByTestId('open-conversations'));

      await waitFor(() => {
        expect(invoke).toHaveBeenCalledWith('reveal_in_finder', {
          path: '/Users/testuser/Library/Application Support/com.orion.butler',
        });
      });
    }, 15000);

    it('should open files folder when clicked', async () => {
      const user = userEvent.setup();
      render(<CapabilitiesSection />);

      await waitFor(() => {
        expect(screen.getByTestId('open-files')).toBeInTheDocument();
      });

      await user.click(screen.getByTestId('open-files'));

      await waitFor(() => {
        expect(invoke).toHaveBeenCalledWith('reveal_in_finder', {
          path: '/Users/testuser/Orion',
        });
      });
    }, 15000);
  });

  // ===========================================================================
  // What Leaves Your Device
  // ===========================================================================
  describe('What Leaves Your Device', () => {
    it('should render section header', async () => {
      render(<CapabilitiesSection />);

      await waitFor(() => {
        expect(screen.getByText('What Leaves Your Device')).toBeInTheDocument();
      });
    });

    it('should render API Calls disclosure', async () => {
      render(<CapabilitiesSection />);

      await waitFor(() => {
        expect(screen.getByText('API Calls')).toBeInTheDocument();
        expect(screen.getByText(/anthropic does not store or train/i)).toBeInTheDocument();
      });
    });

    it('should render Connected Services disclosure', async () => {
      render(<CapabilitiesSection />);

      await waitFor(() => {
        expect(screen.getByText('Connected Services')).toBeInTheDocument();
        // Copy now describes MCP servers + CLI tools (the panel is desktop-only).
        expect(screen.getByText(/connects through MCP servers and CLI tools/i)).toBeInTheDocument();
      });
    });
  });

  // ===========================================================================
  // Capabilities
  // ===========================================================================
  describe('Capabilities', () => {
    it('should render section header', async () => {
      render(<CapabilitiesSection />);

      await waitFor(() => {
        expect(screen.getByText('Capabilities')).toBeInTheDocument();
      });
    }, 15000);

    it('should render Web Search as Enabled toggle', async () => {
      mockPreferences({ web_search_enabled: 'enabled' });
      render(<CapabilitiesSection />);

      await waitFor(() => {
        const toggle = screen.getByTestId('cap-web-search-toggle');
        expect(toggle).toHaveTextContent('Enabled');
      });
    }, 15000);

    it('should render Web Search as Disabled toggle', async () => {
      mockPreferences({ web_search_enabled: 'disabled' });
      render(<CapabilitiesSection />);

      await waitFor(() => {
        const toggle = screen.getByTestId('cap-web-search-toggle');
        expect(toggle).toHaveTextContent('Disabled');
      });
    }, 15000);

    it('should cycle Web Search when clicked', async () => {
      mockPreferences({ web_search_enabled: 'enabled' });
      const user = userEvent.setup();
      render(<CapabilitiesSection />);

      await waitFor(() => {
        expect(screen.getByTestId('cap-web-search-toggle')).toBeInTheDocument();
      });

      await user.click(screen.getByTestId('cap-web-search-toggle'));

      expect(setPreference).toHaveBeenCalledWith('web_search_enabled', 'disabled');
    }, 15000);

    // #587 Phase B (D4): File Editing is two-state on the Pi runtime. Persisted
    // enum values are unchanged: auto_accept = Editable, read_only = Read-only.
    it('renders File Editing as Editable / Read-only and never offers "Ask each time"', async () => {
      mockPreferences({ file_edit_mode: 'auto_accept' });
      const user = userEvent.setup();
      render(<CapabilitiesSection />);

      await waitFor(() => {
        expect(screen.getByTestId('cap-file-edit-toggle')).toHaveTextContent('Editable');
      });
      expect(screen.queryByText(/Ask First/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/Auto-Accept/i)).not.toBeInTheDocument();

      // Editable → Read-only
      await user.click(screen.getByTestId('cap-file-edit-toggle'));
      expect(setPreference).toHaveBeenCalledWith('file_edit_mode', 'read_only');
    }, 15000);

    it('renders a persisted read_only as Read-only and cycles back to Editable (auto_accept)', async () => {
      mockPreferences({ file_edit_mode: 'read_only' });
      const user = userEvent.setup();
      render(<CapabilitiesSection />);

      await waitFor(() => {
        expect(screen.getByTestId('cap-file-edit-toggle')).toHaveTextContent('Read-only');
      });

      await user.click(screen.getByTestId('cap-file-edit-toggle'));
      expect(setPreference).toHaveBeenCalledWith('file_edit_mode', 'auto_accept');
    }, 15000);

    it('reads the legacy "prompt" value as Editable and never writes "prompt" again', async () => {
      mockPreferences({ file_edit_mode: 'prompt' });
      const user = userEvent.setup();
      render(<CapabilitiesSection />);

      await waitFor(() => {
        expect(screen.getByTestId('cap-file-edit-toggle')).toHaveTextContent('Editable');
      });

      await user.click(screen.getByTestId('cap-file-edit-toggle'));
      expect(setPreference).toHaveBeenCalledWith('file_edit_mode', 'read_only');
      expect(setPreference).not.toHaveBeenCalledWith('file_edit_mode', 'prompt');
    }, 15000);

    it('should render Code Execution as Enabled toggle', async () => {
      mockPreferences({ code_execution_mode: 'sandboxed' });
      render(<CapabilitiesSection />);

      await waitFor(() => {
        const toggle = screen.getByTestId('cap-code-exec-toggle');
        expect(toggle).toHaveTextContent('Enabled');
      });
    }, 15000);

    it('should cycle Code Execution when clicked', async () => {
      mockPreferences({ code_execution_mode: 'sandboxed' });
      const user = userEvent.setup();
      render(<CapabilitiesSection />);

      await waitFor(() => {
        expect(screen.getByTestId('cap-code-exec-toggle')).toBeInTheDocument();
      });

      await user.click(screen.getByTestId('cap-code-exec-toggle'));

      expect(setPreference).toHaveBeenCalledWith('code_execution_mode', 'disabled');
    }, 15000);

    it('should render automations note', async () => {
      render(<CapabilitiesSection />);

      await waitFor(() => {
        expect(screen.getByText(/automations run with their own permission/i)).toBeInTheDocument();
      });
    }, 15000);
  });

  // ===========================================================================
  // Preference loading
  // ===========================================================================
  describe('preference loading', () => {
    it('should call getPreference for the three capability keys on mount', async () => {
      render(<CapabilitiesSection />);

      await waitFor(() => {
        expect(getPreference).toHaveBeenCalledWith('web_search_enabled');
        expect(getPreference).toHaveBeenCalledWith('file_edit_mode');
        expect(getPreference).toHaveBeenCalledWith('code_execution_mode');
      });
      // Telemetry moved to Settings → Privacy & Data (settings-v3 Phase 1).
      expect(getPreference).not.toHaveBeenCalledWith('telemetry_opt_out');
    });

    it('does NOT render the Quality Metrics block (moved to Privacy & Data)', async () => {
      render(<CapabilitiesSection />);

      await waitFor(() => {
        expect(screen.getByText(/web search/i)).toBeInTheDocument();
      });
      expect(screen.queryByText(/quality metrics/i)).not.toBeInTheDocument();
      expect(screen.queryByTestId('telemetry-opt-out')).not.toBeInTheDocument();
    });
  });
});
