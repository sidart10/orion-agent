/**
 * ProjectResources Component Tests
 *
 * Body of the RESOURCES card in the project rail. After the redesign it:
 * - Lists LINKED resources via getResourcesForProject (matches the vitals count)
 * - Offers a "+ Link a resource" dropdown sourced from getActiveResources
 *   (minus already-linked), writing via linkResourceToProject('user')
 * - Unlinks per-row via unlinkResourceFromProject
 * - Notifies the parent (onResourcesChanged) after every mutation
 * - Expands a local-dir resource's FileTree; opens URL-only resources externally
 * - Shows "No resources linked yet" when empty, "Loading…" while fetching
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import { ProjectResources } from '@/components/project/ProjectResources';
import {
  getResourcesForProject,
  linkResourceToProject,
  unlinkResourceFromProject,
} from '@/lib/para/queries/relations';
import { getActiveResources } from '@/lib/para/queries/resources';
import type { ParaResource } from '@/lib/para/queries/resources';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock('@/lib/para/queries/relations', () => ({
  getResourcesForProject: vi.fn(),
  linkResourceToProject: vi.fn(async () => {}),
  unlinkResourceFromProject: vi.fn(async () => {}),
}));

vi.mock('@/lib/para/queries/resources', () => ({
  getActiveResources: vi.fn(async () => []),
}));

vi.mock('@/components/context/FileTree', () => ({
  FileTree: ({ projectPath }: { projectPath: string }) => (
    <div data-testid="file-tree" data-path={projectPath} />
  ),
}));

vi.mock('@/lib/para/utils', () => ({
  toDirectoryPath: vi.fn((p: string) => p.replace('/_meta.yaml', '')),
}));

const mockOpen = vi.fn();
vi.mock('@tauri-apps/plugin-opener', () => ({
  openUrl: (...args: unknown[]) => mockOpen(...args),
  openPath: (...args: unknown[]) => mockOpen(...args),
}));

// Render the dropdown items as always-visible buttons so we can click them
// (Radix portals/pointer-events don't open under jsdom synthetic clicks).
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({
    trigger,
    items,
  }: {
    trigger: React.ReactNode;
    items: { label: string; onClick: () => void }[];
  }) => (
    <div data-testid="dropdown">
      {trigger}
      {items.map((it, i) => (
        <button key={i} data-testid="dropdown-item" onClick={it.onClick}>
          {it.label}
        </button>
      ))}
    </div>
  ),
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const mockGetLinked = vi.mocked(getResourcesForProject);
const mockGetActive = vi.mocked(getActiveResources);
const mockLink = vi.mocked(linkResourceToProject);
const mockUnlink = vi.mocked(unlinkResourceFromProject);

function makeResource(overrides: Partial<ParaResource> = {}): ParaResource {
  return {
    id: 'res_1',
    name: 'Design Doc',
    status: 'active',
    category: null,
    path: '/test/Resources/design-doc/_meta.yaml',
    // camelCase — db.select() maps snake_case columns to camelCase keys.
    sourceUrl: null,
    updatedAt: '2026-03-11T00:00:00Z',
    createdAt: '2026-03-01T00:00:00Z',
    description: null,
    tags: null,
    type: 'document',
    metadata: null,
    fileMtime: null,
    syncedAt: null,
    ...overrides,
  };
}

function renderWith({
  linked = [],
  active = [],
  onResourcesChanged,
}: {
  linked?: ParaResource[];
  active?: ParaResource[];
  onResourcesChanged?: () => void;
}) {
  mockGetLinked.mockResolvedValue(linked);
  mockGetActive.mockResolvedValue(active);
  return render(<ProjectResources projectId="proj_1" onResourcesChanged={onResourcesChanged} />);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('ProjectResources', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(invoke).mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
  });

  it('shows "Loading…" initially', () => {
    mockGetLinked.mockReturnValue(new Promise(() => {})); // never resolves
    mockGetActive.mockReturnValue(new Promise(() => {}));
    render(<ProjectResources projectId="proj_1" />);
    expect(screen.getByText('Loading…')).toBeTruthy();
  });

  it('renders linked resource names from getResourcesForProject', async () => {
    renderWith({
      linked: [
        makeResource({ id: 'res_1', name: 'Design Doc' }),
        makeResource({
          id: 'res_2',
          name: 'API Reference',
          sourceUrl: 'https://example.com',
          path: '',
        }),
      ],
    });
    await waitFor(() => {
      expect(screen.getByText('Design Doc')).toBeTruthy();
      expect(screen.getByText('API Reference')).toBeTruthy();
    });
  });

  it('shows "No resources linked yet" when none are linked', async () => {
    renderWith({ linked: [] });
    await waitFor(() => {
      expect(screen.getByText('No resources linked yet')).toBeTruthy();
    });
  });

  it('always renders the "Link a resource" control', async () => {
    renderWith({ linked: [] });
    await waitFor(() => {
      expect(screen.getByText('Link a resource')).toBeTruthy();
    });
  });

  it('lists active resources NOT already linked as dropdown options', async () => {
    renderWith({
      linked: [makeResource({ id: 'res_1', name: 'Linked Doc' })],
      active: [
        makeResource({ id: 'res_1', name: 'Linked Doc' }),
        makeResource({ id: 'res_2', name: 'Unlinked A' }),
        makeResource({ id: 'res_3', name: 'Unlinked B' }),
      ],
    });
    await waitFor(() => screen.getByText('Linked Doc'));
    const items = screen.getAllByTestId('dropdown-item').map((b) => b.textContent);
    expect(items).toContain('Unlinked A');
    expect(items).toContain('Unlinked B');
    expect(items).not.toContain('Linked Doc'); // already linked → filtered out
  });

  it('hides scaffolded structural Resources/ folders from the dropdown', async () => {
    renderWith({
      linked: [],
      active: [
        makeResource({
          id: 'res_real',
          name: 'Ai Vc Intel',
          path: '/v/Resources/ai-vc-intel/_meta.yaml',
        }),
        makeResource({ id: 'res_c', name: 'Contacts', path: '/v/Resources/contacts/_meta.yaml' }),
        makeResource({ id: 'res_n', name: 'Notes', path: '/v/Resources/notes/_meta.yaml' }),
        makeResource({
          id: 'res_s',
          name: 'Session Logs',
          path: '/v/Resources/session-logs/_meta.yaml',
        }),
      ],
    });
    await waitFor(() => screen.getByText('Link a resource'));
    const items = screen.getAllByTestId('dropdown-item').map((b) => b.textContent);
    expect(items).toContain('Ai Vc Intel');
    expect(items).not.toContain('Contacts');
    expect(items).not.toContain('Notes');
    expect(items).not.toContain('Session Logs');
  });

  it('links a resource (user-sourced) and notifies the parent', async () => {
    const onResourcesChanged = vi.fn();
    renderWith({
      linked: [],
      active: [makeResource({ id: 'res_9', name: 'New Resource' })],
      onResourcesChanged,
    });
    await waitFor(() => screen.getByText('New Resource'));
    fireEvent.click(screen.getByText('New Resource'));
    await waitFor(() => {
      expect(mockLink).toHaveBeenCalledWith('res_9', 'proj_1', 'user');
      expect(onResourcesChanged).toHaveBeenCalled();
    });
  });

  it('unlinks a resource and notifies the parent', async () => {
    const onResourcesChanged = vi.fn();
    renderWith({
      linked: [makeResource({ id: 'res_1', name: 'Design Doc' })],
      onResourcesChanged,
    });
    await waitFor(() => screen.getByText('Design Doc'));
    fireEvent.click(screen.getByLabelText('Unlink Design Doc'));
    await waitFor(() => {
      expect(mockUnlink).toHaveBeenCalledWith('res_1', 'proj_1');
      expect(onResourcesChanged).toHaveBeenCalled();
    });
  });

  it('expands a local-dir resource file tree on click', async () => {
    renderWith({ linked: [makeResource({ path: '/test/Resources/design/_meta.yaml' })] });
    await waitFor(() => screen.getByText('Design Doc'));

    expect(screen.queryByTestId('file-tree')).toBeNull();
    fireEvent.click(screen.getByText('Design Doc'));
    expect(screen.getByTestId('file-tree')).toBeTruthy();
    expect(screen.getByTestId('file-tree').getAttribute('data-path')).toBe(
      '/test/Resources/design',
    );

    fireEvent.click(screen.getByText('Design Doc'));
    expect(screen.queryByTestId('file-tree')).toBeNull();
  });

  it('opens URL externally for URL-only resources', async () => {
    renderWith({
      linked: [makeResource({ path: '', sourceUrl: 'https://docs.example.com/api' })],
    });
    await waitFor(() => screen.getByText('Design Doc'));
    fireEvent.click(screen.getByText('Design Doc'));
    expect(mockOpen).toHaveBeenCalledWith('https://docs.example.com/api');
    expect(screen.queryByTestId('file-tree')).toBeNull();
  });

  it('opens an Orion resource action menu on right-click', async () => {
    renderWith({ linked: [makeResource({ path: '/test/Resources/design/_meta.yaml' })] });
    await waitFor(() => screen.getByText('Design Doc'));

    expect(
      fireEvent.contextMenu(screen.getByText('Design Doc'), { clientX: 600, clientY: 300 }),
    ).toBe(false);

    const menu = await screen.findByTestId('file-action-menu');
    expect(within(menu).getByText('Open folder')).toBeInTheDocument();
    expect(within(menu).getByText('Show in Finder')).toBeInTheDocument();
    expect(within(menu).getByText('Copy path')).toBeInTheDocument();

    fireEvent.click(within(menu).getByText('Copy path'));
    await waitFor(() => {
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith('/test/Resources/design');
    });
  });

  it('uses the native Finder IPC for resource action menu reveal', async () => {
    renderWith({ linked: [makeResource({ path: '/test/Resources/design/_meta.yaml' })] });
    await waitFor(() => screen.getByText('Design Doc'));

    fireEvent.contextMenu(screen.getByText('Design Doc'), { clientX: 600, clientY: 300 });
    const menu = await screen.findByTestId('file-action-menu');
    fireEvent.click(within(menu).getByText('Show in Finder'));

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('reveal_in_finder', {
        path: '/test/Resources/design',
      });
    });
  });
});
