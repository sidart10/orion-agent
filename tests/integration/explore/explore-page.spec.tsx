/**
 * Explore page integration test (ISS-20260419-018 / S-7 T8).
 *
 * Covers the page-level flow:
 *   mount <ExploreView />
 *     → fetchGlobalGraph (mocked — returns 6-node / 4-edge fixture)
 *     → renders H1 "Explore"
 *     → renders the compact Explore filter toolbar
 *     → renders the fluid <canvas> graph (<FluidMemoryGraph />)
 *     → (canvas node-click → info card is verified by the live tauri:dev proof,
 *        not jsdom — see the skipped case below)
 *
 * Design-token guard: No raw Tailwind `gray/red/amber/blue`, no `italic`,
 * no `font-mono`, no `dark:` variants in the Explore component source.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('@/lib/memory/graph', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/lib/memory/graph');
  return {
    ...actual,
    fetchGlobalGraph: vi.fn(),
  };
});

vi.mock('@/lib/memory/resolveEntity', () => ({
  resolveEntity: vi.fn(async (id: string) => ({
    id,
    name: id.split(':').pop() ?? id,
    paraType: id.split(':')[0] ?? 'unknown',
    route: id.replace(':', '://'),
  })),
  clearEntityCache: vi.fn(),
}));

// The graph is a react-force-graph-2d <canvas> loaded via next/dynamic(ssr:false)
// — not renderable in jsdom. Stub it so the page-level flow is testable; the
// real graph is verified live (tauri:dev proof).
vi.mock('@/components/explore/MemoryGraph2D', () => ({
  MemoryGraph2D: () => <div data-testid="memory-graph-2d" />,
}));

import { fetchGlobalGraph, type MemoryGraphSnapshot } from '@/lib/memory/graph';
import { ExploreView } from '@/components/explore';

const mockFetch = vi.mocked(fetchGlobalGraph);

function fixture(): MemoryGraphSnapshot {
  return {
    nodes: [
      {
        entityId: 'project:acme',
        entityName: 'Acme Q3',
        entityType: 'project',
        paraCategory: 'Projects',
        chunkCount: 10,
        degree: 17,
      },
      {
        entityId: 'project:brand',
        entityName: 'Brand Refresh',
        entityType: 'project',
        paraCategory: 'Projects',
        chunkCount: 8,
        degree: 8,
      },
      {
        entityId: 'area:client-work',
        entityName: 'Client Work',
        entityType: 'area',
        paraCategory: 'Areas',
        chunkCount: 5,
        degree: 14,
      },
      {
        entityId: 'resource:tokens',
        entityName: 'Motion Tokens',
        entityType: 'resource',
        paraCategory: 'Resources',
        chunkCount: 3,
        degree: 9,
      },
      {
        entityId: 'archive:old',
        entityName: 'Old Thing',
        entityType: 'archive',
        paraCategory: 'Archive',
        chunkCount: 1,
        degree: 2,
      },
      {
        entityId: 'inbox:new',
        entityName: 'New Inbox Item',
        entityType: 'inbox',
        paraCategory: 'Inbox',
        chunkCount: 1,
        degree: 1,
      },
    ],
    edges: [
      {
        fromId: 'project:acme',
        toId: 'area:client-work',
        edgeType: 'related_to',
        strength: 0.5,
        source: 'inferred',
      },
      {
        fromId: 'project:acme',
        toId: 'resource:tokens',
        edgeType: 'related_to',
        strength: 0.5,
        source: 'inferred',
      },
      {
        fromId: 'project:brand',
        toId: 'resource:tokens',
        edgeType: 'related_to',
        strength: 0.5,
        source: 'inferred',
      },
      {
        fromId: 'area:client-work',
        toId: 'project:acme',
        edgeType: 'related_to',
        strength: 0.5,
        source: 'inferred',
      },
    ],
    truncated: false,
    totalNodes: 6,
    totalEdges: 4,
  };
}

describe('Explore page — ExploreView integration', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockFetch.mockResolvedValue(fixture());
  });

  afterEach(() => {
    cleanup();
  });

  it("renders the Cardo H1 'Explore'", async () => {
    render(<ExploreView />);
    const heading = await screen.findByRole('heading', {
      level: 1,
      name: /explore/i,
    });
    expect(heading).toBeInTheDocument();
  });

  it('calls fetchGlobalGraph on mount with the default query', async () => {
    render(<ExploreView />);
    await screen.findByRole('heading', { level: 1, name: /explore/i });
    expect(mockFetch).toHaveBeenCalled();
    const firstCall = mockFetch.mock.calls[0];
    expect(firstCall[0]).toMatchObject({
      para: [],
      edgeType: [],
      timeWindow: 'all',
      source: [],
      minStrength: 0,
    });
  });

  it('renders the compact Explore filter toolbar', async () => {
    render(<ExploreView />);
    const bar = await screen.findByRole('toolbar', {
      name: /explore filters/i,
    });
    expect(bar).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^all$/i })).toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: /narrow graph/i })).toBeInTheDocument();
  });

  it('does not render the retired multi-row query builder chrome', async () => {
    render(<ExploreView />);
    await screen.findByRole('toolbar', { name: /explore filters/i });

    expect(screen.queryByText(/^Edge$/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Source$/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/belongs_to/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/facets active/i)).not.toBeInTheDocument();
  });

  it('renders the memory-graph surface (react-force-graph, stubbed in jsdom)', async () => {
    render(<ExploreView />);
    expect(await screen.findByTestId('memory-graph-2d')).toBeInTheDocument();
  });

  it('keeps the force-graph renderer active after layout so native gestures redraw', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/components/explore/MemoryGraph2DInner.tsx'),
      'utf8',
    );

    expect(source).toContain('resumeAnimation');
    expect(source).not.toContain('pauseAnimation');
  });

  it('renders the compact status caption with the entity count', async () => {
    render(<ExploreView />);
    const status = await screen.findByTestId('explore-status-bar');
    expect(status.textContent).toMatch(/showing/i);
    expect(status.textContent).toMatch(/6/);
  });

  // Node selection + info card live on the <canvas> force simulation (a
  // coordinate hit-test against runtime node positions). jsdom has no layout,
  // no canvas raster, and getBoundingClientRect() → 0, so it cannot be driven
  // deterministically here — verified by the live tauri:dev proof against real
  // vault data. Needs an e2e/canvas harness to assert in-process.
  it.skip('shows the info card with Open button when a node is clicked (canvas — covered by live proof)', () => {});
});
