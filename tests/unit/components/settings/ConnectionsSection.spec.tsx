/**
 * ConnectionsSection Component Tests
 *
 * Read-only status summary (PLAN-settings-finishline-2026-07-03, Decision #3):
 * rows from `.mcp.json` (fast path) + status pills from the OAuth/health
 * snapshot (slow path, hydrates independently). Exactly ONE action — the
 * "Open Studio Tools" button. Management stays in Studio → Tools.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

import type { McpServerInfo, OAuthStatus } from '@/lib/ipc/mcp';

const setViewMode = vi.fn();
const setActiveTab = vi.fn();

vi.mock('@/stores/layoutStore', () => ({
  useLayoutStore: (sel: (s: { setViewMode: typeof setViewMode }) => unknown) =>
    sel({ setViewMode }),
}));
vi.mock('@/stores/studioStore', () => ({
  useStudioStore: (sel: (s: { setActiveTab: typeof setActiveTab }) => unknown) =>
    sel({ setActiveTab }),
}));

const listMcpServers = vi.fn<() => Promise<McpServerInfo[]>>();
const listOAuthStatus = vi.fn<() => Promise<OAuthStatus[]>>();

vi.mock('@/lib/ipc/mcp', () => ({
  listMcpServers: () => listMcpServers(),
  listOAuthStatus: () => listOAuthStatus(),
}));

import { ConnectionsSection } from '@/components/settings/ConnectionsSection';

function server(name: string, over: Partial<McpServerInfo> = {}): McpServerInfo {
  return {
    name,
    serverType: 'http',
    command: null,
    args: null,
    url: `https://mcp.example.com/${name}`,
    disabled: false,
    ...over,
  } as McpServerInfo;
}

function oauth(name: string, status: OAuthStatus['status']): OAuthStatus {
  return { server: name, status };
}

describe('ConnectionsSection (read-only status summary)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listMcpServers.mockResolvedValue([]);
    listOAuthStatus.mockResolvedValue([]);
  });

  // ── Empty state ───────────────────────────────────────────────
  it('renders the empty state with the single Studio action when no servers exist', async () => {
    render(<ConnectionsSection />);
    expect(await screen.findByTestId('connections-empty')).toBeInTheDocument();
    expect(screen.getByText('No connectors yet')).toBeInTheDocument();
    expect(screen.getAllByTestId('open-studio-tools')).toHaveLength(1);
  });

  // ── Single action ─────────────────────────────────────────────
  it('routes to Studio → Tools on click (sets the tab, then switches view)', async () => {
    render(<ConnectionsSection />);
    fireEvent.click(await screen.findByTestId('open-studio-tools'));
    expect(setActiveTab).toHaveBeenCalledWith('tools');
    expect(setViewMode).toHaveBeenCalledWith('studio');
  });

  it('renders NO per-row actions — the Studio button is the only button', async () => {
    listMcpServers.mockResolvedValue([
      server('slack'),
      server('local', { serverType: 'stdio', url: null, command: 'npx x' }),
    ]);
    listOAuthStatus.mockResolvedValue([oauth('slack', 'connected')]);
    render(<ConnectionsSection />);
    await screen.findByTestId('connections-list');
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  // ── 7-state pill map (parameterized) ──────────────────────────
  const PILLS: Array<[OAuthStatus['status'], string]> = [
    ['connected', 'Connected'],
    ['needs_auth', 'Needs sign-in'],
    ['error', 'Error'],
    ['unreachable', 'Unreachable'],
    ['unsupported_transport', 'Config issue'],
    ['authenticating', 'Connecting…'],
    ['unknown', 'Configured'],
  ];

  it.each(PILLS)('maps status %s → pill "%s"', async (status, label) => {
    listMcpServers.mockResolvedValue([server('svc')]);
    listOAuthStatus.mockResolvedValue([oauth('svc', status)]);
    render(<ConnectionsSection />);
    await waitFor(() =>
      expect(screen.getByTestId('connection-status-svc')).toHaveTextContent(label),
    );
  });

  // ── stdio neutral ─────────────────────────────────────────────
  it('gives stdio servers a neutral "Configured" pill (never in the oauth snapshot)', async () => {
    listMcpServers.mockResolvedValue([
      server('local-tool', { serverType: 'stdio', url: null, command: 'npx tool' }),
    ]);
    listOAuthStatus.mockResolvedValue([]);
    render(<ConnectionsSection />);
    await waitFor(() =>
      expect(screen.getByTestId('connection-status-local-tool')).toHaveTextContent('Configured'),
    );
  });

  // ── Pre-hydration ─────────────────────────────────────────────
  it('renders rows with neutral "Configured" pills while the oauth snapshot is still pending', async () => {
    listMcpServers.mockResolvedValue([server('slow-remote')]);
    listOAuthStatus.mockReturnValue(new Promise(() => {})); // never resolves
    render(<ConnectionsSection />);
    expect(await screen.findByTestId('connection-row-slow-remote')).toBeInTheDocument();
    expect(screen.getByTestId('connection-status-slow-remote')).toHaveTextContent('Configured');
  });

  // ── Disabled ──────────────────────────────────────────────────
  it('renders disabled servers muted with an "Off" pill, overriding any status', async () => {
    listMcpServers.mockResolvedValue([server('paused', { disabled: true })]);
    listOAuthStatus.mockResolvedValue([oauth('paused', 'connected')]);
    render(<ConnectionsSection />);
    await waitFor(() =>
      expect(screen.getByTestId('connection-status-paused')).toHaveTextContent('Off'),
    );
  });

  // ── Counting rules ────────────────────────────────────────────
  it('counts N = connected only and M = the four attention states', async () => {
    listMcpServers.mockResolvedValue([
      server('a'),
      server('b'),
      server('c'),
      server('d'),
      server('e'),
      server('f', { serverType: 'stdio', url: null, command: 'npx f' }),
    ]);
    listOAuthStatus.mockResolvedValue([
      oauth('a', 'connected'),
      oauth('b', 'needs_auth'),
      oauth('c', 'unreachable'),
      oauth('d', 'authenticating'), // neither bucket
      oauth('e', 'unknown'), // neither bucket
    ]);
    render(<ConnectionsSection />);
    await waitFor(() =>
      expect(screen.getByTestId('connections-summary')).toHaveTextContent(
        '1 connected · 2 need attention',
      ),
    );
  });

  it('uses the singular form when exactly one server needs attention', async () => {
    listMcpServers.mockResolvedValue([server('a'), server('b')]);
    listOAuthStatus.mockResolvedValue([oauth('a', 'connected'), oauth('b', 'needs_auth')]);
    render(<ConnectionsSection />);
    await waitFor(() =>
      expect(screen.getByTestId('connections-summary')).toHaveTextContent(
        '1 connected · 1 needs attention',
      ),
    );
  });

  it('hides the attention clause when M = 0', async () => {
    listMcpServers.mockResolvedValue([server('a')]);
    listOAuthStatus.mockResolvedValue([oauth('a', 'connected')]);
    render(<ConnectionsSection />);
    await waitFor(() =>
      expect(screen.getByTestId('connections-summary')).toHaveTextContent('1 connected'),
    );
    expect(screen.getByTestId('connections-summary')).not.toHaveTextContent('attention');
  });

  it('excludes disabled servers from BOTH summary buckets', async () => {
    listMcpServers.mockResolvedValue([
      server('on'),
      server('off-conn', { disabled: true }),
      server('off-err', { disabled: true }),
    ]);
    listOAuthStatus.mockResolvedValue([
      oauth('on', 'connected'),
      oauth('off-conn', 'connected'),
      oauth('off-err', 'error'),
    ]);
    render(<ConnectionsSection />);
    await waitFor(() =>
      expect(screen.getByTestId('connections-summary')).toHaveTextContent('1 connected'),
    );
    expect(screen.getByTestId('connections-summary')).not.toHaveTextContent('attention');
  });

  // ── Row rendering ─────────────────────────────────────────────
  it('renders name and transport · target for each server', async () => {
    listMcpServers.mockResolvedValue([server('slack')]);
    render(<ConnectionsSection />);
    const row = await screen.findByTestId('connection-row-slack');
    expect(row).toHaveTextContent('slack');
    expect(row).toHaveTextContent('http · https://mcp.example.com/slack');
  });

  it('survives a listMcpServers failure by rendering the empty state', async () => {
    listMcpServers.mockRejectedValue(new Error('ipc down'));
    render(<ConnectionsSection />);
    expect(await screen.findByTestId('connections-empty')).toBeInTheDocument();
  });
});
