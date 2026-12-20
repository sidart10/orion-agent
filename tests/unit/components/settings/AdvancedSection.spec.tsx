/**
 * AdvancedSection tests (settings-v3 Phase 1 — Advanced page rebuild).
 *
 * The section now carries real content: the MCP servers list (config-truth
 * rows from `.mcp.json` rendered immediately; OAuth status pills hydrate
 * independently — stdio servers never get a status row) and the
 * reset-preferences switch behind a confirm dialog.
 *
 * Absence pins: NO sidecar-log row (no sidecar log file exists on disk), NO
 * debug/verbose toggles (never render an unwired control), and the Devices
 * block stays on Account (the old moved-note signpost is gone).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const listMcpServersMock = vi.fn();
const listOAuthStatusMock = vi.fn();
vi.mock('@/lib/ipc/mcp', () => ({
  listMcpServers: (...args: unknown[]) => listMcpServersMock(...args),
  listOAuthStatus: (...args: unknown[]) => listOAuthStatusMock(...args),
}));

const resetAllPreferencesMock = vi.fn();
vi.mock('@/lib/ipc/preferences', () => ({
  resetAllPreferences: (...args: unknown[]) => resetAllPreferencesMock(...args),
}));

const queryToolAccessRulesMock = vi.fn();
const saveToolAccessBlockMock = vi.fn();
const revokeToolAccessRuleMock = vi.fn();
const queryPathGrantsMock = vi.fn();
const revokePathGrantMock = vi.fn();
vi.mock('@/lib/ipc/permission', () => ({
  queryToolAccessRules: (...args: unknown[]) => queryToolAccessRulesMock(...args),
  saveToolAccessBlock: (...args: unknown[]) => saveToolAccessBlockMock(...args),
  revokeToolAccessRule: (...args: unknown[]) => revokeToolAccessRuleMock(...args),
  queryPathGrants: (...args: unknown[]) => queryPathGrantsMock(...args),
  revokePathGrant: (...args: unknown[]) => revokePathGrantMock(...args),
}));

const getAccessPolicyRolloutMock = vi.fn();
vi.mock('@/lib/ipc/access-policy', () => ({
  getAccessPolicyRollout: (...args: unknown[]) => getAccessPolicyRolloutMock(...args),
}));

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { AdvancedSection } from '@/components/settings/AdvancedSection';

const SERVERS = [
  {
    name: 'linear',
    serverType: 'http',
    url: 'https://mcp.linear.app',
    command: null,
    args: null,
    disabled: false,
  },
  {
    name: 'local-tool',
    serverType: 'stdio',
    url: null,
    command: 'npx',
    args: ['x'],
    disabled: false,
  },
];

describe('AdvancedSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listMcpServersMock.mockResolvedValue(SERVERS);
    listOAuthStatusMock.mockResolvedValue([{ server: 'linear', status: 'connected' }]);
    resetAllPreferencesMock.mockResolvedValue(3);
    queryToolAccessRulesMock.mockResolvedValue({ items: [], total: 0, limit: 20, offset: 0 });
    saveToolAccessBlockMock.mockResolvedValue({ id: 9 });
    revokeToolAccessRuleMock.mockResolvedValue(true);
    queryPathGrantsMock.mockResolvedValue({ items: [], total: 0, limit: 20, offset: 0 });
    revokePathGrantMock.mockResolvedValue(true);
    getAccessPolicyRolloutMock.mockResolvedValue({
      enabled: true,
      forceSandboxed: false,
      revision: 2,
    });
  });

  it('renders a row for BOTH servers from listMcpServers', async () => {
    render(<AdvancedSection />);

    expect(screen.getByText('Advanced')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId('mcp-server-row-linear')).toBeInTheDocument();
      expect(screen.getByTestId('mcp-server-row-local-tool')).toBeInTheDocument();
    });
    expect(screen.getByTestId('mcp-server-list')).toBeInTheDocument();
    expect(screen.getByText(/https:\/\/mcp\.linear\.app/)).toBeInTheDocument();
  });

  it('overlays a connected status pill on the OAuth-eligible server only', async () => {
    render(<AdvancedSection />);

    await waitFor(() => {
      expect(screen.getByTestId('mcp-status-linear')).toBeInTheDocument();
    });
    expect(screen.getByTestId('mcp-status-linear')).toHaveClass('text-orion-success');
    // stdio servers get NO OAuth status row — neutral "local" config-truth text.
    expect(screen.queryByTestId('mcp-status-local-tool')).not.toBeInTheDocument();
    const stdioRow = screen.getByTestId('mcp-server-row-local-tool');
    expect(stdioRow).toHaveTextContent('local');
  });

  it('shows the empty state when no servers are configured', async () => {
    listMcpServersMock.mockResolvedValue([]);
    render(<AdvancedSection />);

    await waitFor(() => {
      expect(screen.getByText('No MCP servers configured.')).toBeInTheDocument();
    });
  });

  it('reset button opens the confirm dialog', async () => {
    render(<AdvancedSection />);

    fireEvent.click(screen.getByTestId('reset-prefs-button'));

    await waitFor(() => {
      expect(
        screen.getByText('Every preference goes back to its default. This cannot be undone.'),
      ).toBeInTheDocument();
    });
    expect(resetAllPreferencesMock).not.toHaveBeenCalled();
  });

  it('confirm calls resetAllPreferences then reloads', async () => {
    const reloadMock = vi.fn();
    const originalLocation = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, reload: reloadMock },
    });

    try {
      render(<AdvancedSection />);
      fireEvent.click(screen.getByTestId('reset-prefs-button'));
      await waitFor(() => {
        expect(screen.getByTestId('reset-prefs-confirm')).toBeInTheDocument();
      });
      fireEvent.click(screen.getByTestId('reset-prefs-confirm'));

      await waitFor(() => {
        expect(resetAllPreferencesMock).toHaveBeenCalledOnce();
        expect(reloadMock).toHaveBeenCalledOnce();
      });
    } finally {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: originalLocation,
      });
    }
  });

  it('shows an inline error in the dialog when reset fails (dialog stays open)', async () => {
    resetAllPreferencesMock.mockRejectedValue(new Error('db locked'));
    render(<AdvancedSection />);

    fireEvent.click(screen.getByTestId('reset-prefs-button'));
    await waitFor(() => {
      expect(screen.getByTestId('reset-prefs-confirm')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('reset-prefs-confirm'));

    await waitFor(() => {
      expect(screen.getByTestId('reset-prefs-error')).toHaveTextContent('db locked');
    });
    // Dialog did not close.
    expect(screen.getByTestId('reset-prefs-confirm')).toBeInTheDocument();
  });

  it('renders NO sidecar-log row and NO debug/verbose toggles', async () => {
    render(<AdvancedSection />);
    await waitFor(() => {
      expect(screen.getByTestId('mcp-server-row-linear')).toBeInTheDocument();
    });

    expect(screen.queryByText(/sidecar log/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/debug/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/verbose/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });

  it('does NOT render the Devices block or the old moved-note signpost', () => {
    render(<AdvancedSection />);

    expect(screen.queryByText('Device Identity')).not.toBeInTheDocument();
    expect(screen.queryByText('Mobile Sync')).not.toBeInTheDocument();
    expect(screen.queryByTestId('qr-code')).not.toBeInTheDocument();
    expect(screen.queryByTestId('advanced-devices-moved-note')).not.toBeInTheDocument();
  });

  it('renders effective-mode truth, updated time, and privacy-safe support text', async () => {
    queryToolAccessRulesMock.mockResolvedValue({
      items: [
        {
          id: 7,
          toolKey: 'builtin::Bash',
          decision: 'block',
          scopeKind: 'global',
          projectPath: '__global__',
          state: 'active',
          requestId: null,
          createdAt: '2026-07-11T10:00:00Z',
          updatedAt: '2026-07-12T10:00:00Z',
        },
      ],
      total: 1,
      limit: 20,
      offset: 0,
    });
    render(<AdvancedSection />);

    await waitFor(() => expect(screen.getByText('builtin::Bash')).toBeInTheDocument());
    expect(screen.getByText(/Updated/)).toBeInTheDocument();
    expect(screen.getByTestId('access-policy-support-summary')).toHaveTextContent(
      'Requested mode: Sandboxed',
    );
    expect(screen.getByTestId('access-policy-support-summary')).toHaveTextContent(
      'Effective mode: Sandboxed',
    );
    expect(screen.getByTestId('access-policy-support-summary')).toHaveTextContent('Policy revision: 2');
    expect(screen.getByTestId('access-policy-support-summary')).toHaveTextContent(
      'excludes tool names and project paths',
    );
  });

  // #587 C2 review: revoking the last grant on the last page must not strand
  // the list on an empty page with the pager gone.
  it('snaps the grants page back when a revoke empties the last page', async () => {
    const grant = (id: number) => ({
      id,
      resourcePath: `/Users/me/g${id}`,
      capability: 'write',
      kind: 'file',
      recursive: false,
      scopeKind: 'global',
      projectPath: '__global__',
      state: 'active',
      requestId: null,
      source: 'prompt',
      createdAt: '2026-09-08T00:00:00Z',
      updatedAt: '2026-09-08T00:00:00Z',
    });
    let total = 21;
    queryPathGrantsMock.mockImplementation(async ({ offset = 0 }: { offset?: number }) => {
      const items = Array.from({ length: total }, (_, i) => grant(i + 1)).slice(offset, offset + 20);
      return { items, total, limit: 20, offset };
    });
    render(<AdvancedSection />);
    await waitFor(() => expect(screen.getByTestId('path-access-grant-1')).toBeInTheDocument());
    const pagers = screen.getAllByRole('button', { name: 'Next' });
    fireEvent.click(pagers[pagers.length - 1]);
    await waitFor(() => expect(screen.getByTestId('path-access-grant-21')).toBeInTheDocument());

    total = 20;
    fireEvent.click(screen.getByTestId('revoke-path-grant-21'));
    await waitFor(() => {
      expect(queryPathGrantsMock).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 0 }));
      expect(screen.getByTestId('path-access-grant-1')).toBeInTheDocument();
    });
    expect(screen.queryByText('No saved file or folder access.')).not.toBeInTheDocument();
  });

  it('queries bounded pages when the user filters rules', async () => {
    render(<AdvancedSection />);
    fireEvent.change(screen.getByTestId('access-rule-filter'), { target: { value: 'github' } });
    await waitFor(() => {
      expect(queryToolAccessRulesMock).toHaveBeenLastCalledWith({
        filter: 'github',
        decision: undefined,
        limit: 20,
        offset: 0,
      });
    });
  });

  it('validates and saves a global block through the authoritative IPC', async () => {
    render(<AdvancedSection />);
    fireEvent.click(screen.getByTestId('add-access-block'));
    fireEvent.change(screen.getByTestId('access-block-tool-key'), {
      target: { value: 'builtin::Bash' },
    });
    fireEvent.click(screen.getByTestId('save-access-block'));

    await waitFor(() => {
      expect(saveToolAccessBlockMock).toHaveBeenCalledWith({
        id: undefined,
        toolKey: 'builtin::Bash',
        scopeKind: 'global',
        projectPath: undefined,
      });
    });
  });

  it('rejects malformed tool identities before IPC', async () => {
    render(<AdvancedSection />);
    fireEvent.click(screen.getByTestId('add-access-block'));
    fireEvent.change(screen.getByTestId('access-block-tool-key'), {
      target: { value: 'Bash' },
    });
    fireEvent.click(screen.getByTestId('save-access-block'));

    expect(await screen.findByTestId('access-block-error')).toHaveTextContent('canonical tool key');
    expect(saveToolAccessBlockMock).not.toHaveBeenCalled();
  });
});
