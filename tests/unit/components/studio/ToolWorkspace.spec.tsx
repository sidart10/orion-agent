/**
 * ToolWorkspace — SID-174 "Active in chat" toggle + health-gate exclusion hint.
 *
 * Locks:
 *   - external-mcp sources render the per-connector chat toggle
 *     (data-testid mcp-chat-toggle-<name>) reflecting `chatEnabled`
 *   - click → setMcpServerChatEnabled(name, !current) → onRefresh()
 *   - broken-auth statuses (needs_auth/error/unreachable) render the
 *     "Excluded from chat sessions" hint
 *   - non-external sources render NO chat toggle
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// ============================================================================
// Mocks (before importing the SUT)
// ============================================================================

const mockSetMcpServerChatEnabled = vi.fn();
vi.mock('@/lib/ipc/mcp', () => ({
  setMcpServerChatEnabled: (...args: unknown[]) => mockSetMcpServerChatEnabled(...args),
}));

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

// Presentational children — irrelevant to the toggle contract.
vi.mock('@/components/markdown/MarkdownView', () => ({
  MarkdownView: ({ source }: { source: string }) => <div>{source}</div>,
}));
vi.mock('@/components/studio/ConnectorLogo', () => ({
  ConnectorLogo: () => <div data-testid="logo" />,
}));
vi.mock('@/components/studio/ToolTree', () => ({
  ToolTree: () => <div data-testid="tool-tree" />,
}));
vi.mock('@/components/studio/StudioEmptyState', () => ({
  StudioEmptyState: () => <div data-testid="empty-state" />,
}));

// Zustand stores — selector-style call shape.
const studioState = {
  selectedToolName: null as string | null,
  selectToolName: vi.fn(),
};
vi.mock('@/stores/studioStore', () => ({
  useStudioStore: (sel: (s: typeof studioState) => unknown) => sel(studioState),
}));
const cliToolState: Record<string, unknown> = {
  installing: {},
  install: vi.fn(),
};
vi.mock('@/stores/cliToolStore', () => ({
  useCliToolStore: (sel: (s: typeof cliToolState) => unknown) => sel(cliToolState),
}));

import { ToolWorkspace } from '@/components/studio/ToolWorkspace';
import type { ToolSource } from '@/lib/studio/toolCatalog';

// ============================================================================
// Fixtures
// ============================================================================

function externalSource(overrides: Partial<ToolSource> = {}): ToolSource {
  return {
    key: 'todoist',
    name: 'todoist',
    kind: 'external-mcp',
    namespace: 'mcp__todoist__*',
    description: 'Remote MCP server (https://todoist.example/mcp)',
    locked: false,
    enabled: true,
    status: 'connected',
    tools: [],
    toolCount: null,
    serverType: 'http',
    url: 'https://todoist.example/mcp',
    chatEnabled: true,
    lastError: null,
    ...overrides,
  } as ToolSource;
}

function catalogConnectorSource(overrides: Partial<ToolSource> = {}): ToolSource {
  return {
    key: 'example-connector',
    name: 'Example Connector',
    kind: 'catalog',
    namespace: null,
    description: 'Example catalog connector.',
    locked: false,
    enabled: false,
    status: 'unknown',
    tools: [],
    toolCount: null,
    catalog: {
      endpoint: 'https://api.example.com/mcp',
      transport: 'http',
      auth: 'none',
      dcr: false,
      maturity: 'beta',
      category: 'Productivity',
      docsUrl: 'https://example.com',
      mutating: null,
      addable: false,
    },
    ...overrides,
  } as ToolSource;
}

describe('ToolWorkspace — SID-174 chat toggle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    studioState.selectedToolName = null;
    mockSetMcpServerChatEnabled.mockResolvedValue(undefined);
  });

  it('renders the toggle On for an external server with chatEnabled true', () => {
    render(<ToolWorkspace source={externalSource()} />);
    const toggle = screen.getByTestId('mcp-chat-toggle-todoist');
    expect(toggle).toHaveTextContent('In chat: On');
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
  });

  it('click when On → setMcpServerChatEnabled(name, false) then onRefresh', async () => {
    const onRefresh = vi.fn();
    const user = userEvent.setup();
    render(<ToolWorkspace source={externalSource()} onRefresh={onRefresh} />);

    await user.click(screen.getByTestId('mcp-chat-toggle-todoist'));

    await waitFor(() => {
      expect(mockSetMcpServerChatEnabled).toHaveBeenCalledWith('todoist', false);
      expect(onRefresh).toHaveBeenCalled();
    });
  });

  it('renders Off + click → setMcpServerChatEnabled(name, true)', async () => {
    const user = userEvent.setup();
    render(<ToolWorkspace source={externalSource({ chatEnabled: false })} />);

    const toggle = screen.getByTestId('mcp-chat-toggle-todoist');
    expect(toggle).toHaveTextContent('In chat: Off');
    expect(toggle).toHaveAttribute('aria-pressed', 'false');

    await user.click(toggle);
    await waitFor(() => {
      expect(mockSetMcpServerChatEnabled).toHaveBeenCalledWith('todoist', true);
    });
  });

  it('shows the excluded-from-chat hint for broken-auth statuses', () => {
    const { rerender } = render(
      <ToolWorkspace source={externalSource({ status: 'needs_auth' })} />,
    );
    expect(screen.getByTestId('mcp-excluded-hint-todoist')).toHaveTextContent(
      /excluded from chat sessions/i,
    );

    rerender(<ToolWorkspace source={externalSource({ status: 'unreachable' })} />);
    expect(screen.getByTestId('mcp-excluded-hint-todoist')).toBeInTheDocument();

    rerender(<ToolWorkspace source={externalSource({ status: 'connected' })} />);
    expect(screen.queryByTestId('mcp-excluded-hint-todoist')).not.toBeInTheDocument();
  });

  it('renders NO chat toggle for non-external sources', () => {
    const cliSource = externalSource({
      kind: 'cli',
      key: 'gemini',
      name: 'gemini',
      namespace: null,
      cli: {
        binaryName: 'gemini',
        githubRepo: 'x/y',
        category: 'delegation',
        capabilities: [],
        installed: true,
        version: '1.0.0',
        updateAvailable: false,
        latestVersion: null,
        custom: false,
      },
    } as unknown as Partial<ToolSource>);
    render(<ToolWorkspace source={cliSource} />);
    expect(screen.queryByTestId('mcp-chat-toggle-gemini')).not.toBeInTheDocument();
  });

  it('explains OAuth connectors that need a registered client', () => {
    render(
      <ToolWorkspace
        source={catalogConnectorSource({
          key: 'google-calendar',
          name: 'Google Calendar',
          catalog: {
            endpoint: 'https://calendar.mcp.googleapis.com/mcp/v1',
            transport: 'http',
            auth: 'oauth',
            dcr: false,
            maturity: 'stable',
            category: 'Productivity',
            docsUrl: 'https://developers.google.com',
            mutating: null,
            addable: false,
          },
        })}
      />,
    );

    expect(screen.getAllByText(/needs registered OAuth client/i).length).toBeGreaterThan(0);
    expect(
      screen.getByText(/anonymous auto-registration is not available yet/i),
    ).toBeInTheDocument();
  });

  it('shows the risk gate for mutating external MCP tools', () => {
    studioState.selectedToolName = 'delete_item';
    render(
      <ToolWorkspace
        source={externalSource({
          tools: [
            {
              name: 'delete_item',
              description: 'Deletes an item.',
              category: 'Actions',
              annotations: { readOnly: false, destructive: true, openWorld: true },
              inputSchema: null,
            },
          ],
          toolPermissions: { delete_item: 'ask' },
        })}
      />,
    );

    expect(screen.getByText('Risk gate')).toBeInTheDocument();
    expect(
      screen.getByText(/asks before each use unless explicitly allowed/i),
    ).toBeInTheDocument();
  });
});
