/**
 * <ExploreView /> — the Explore page (memory-graph-consolidation).
 *
 * Layout:
 *
 *   header (Cardo H1 + honest stat) · compact memory toolbar
 *   ─────────────────────────────────────────────
 *   [ graph  (hero, fills height) ] [ ConnectionsRail ]
 *
 * The graph is the hero. The right rail is the re-homed <ConnectionsRail>,
 * shown for the focused PARA entity. Deliberately NO breadcrumb, NO "read-only"
 * caption, NO 3-column mini-rail, NO Esc hint, NO separate status bar section —
 * those were leftover chrome the mockup does not have. A compact status caption
 * floats bottom-right over the graph; the provenance legend + the floating
 * node info card (with the ONE gold Open seam) live inside <MemoryGraph2D>.
 *
 * Design rules: ONE Cardo H1, ONE gold action per view (the info-card Open),
 * no italics / mono / raw Tailwind color utility classes.
 */

'use client';

import type { JSX } from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';

import { ConnectionsRail } from '@/components/memory';
import type { ConnectionsRailEntityType } from '@/components/memory/ConnectionsRail';
import {
  DEFAULT_EDGE_LIMIT,
  fetchGlobalGraph,
  type GraphEdge,
  type GraphNode,
  type MemoryGraphSnapshot,
} from '@/lib/memory/graph';
import {
  PARA_LABELS,
  PARA_VALUES,
  defaultMemoryQuery,
  type MemoryQuery,
  type PARACategory,
} from '@/lib/memory/MemoryQuery';
import { useExploreGraphStore } from '@/stores/exploreGraphStore';
import { cn } from '@/lib/utils';

import { MemoryGraph2D } from './MemoryGraph2D';
import { roomColor } from './graphAdapters';

// ConnectionsRail only handles these focus types today (no AreaDetail yet, but
// area edges resolve fine). Everything else (concepts/inbox/archive/bare ids)
// hides the rail and lets the graph run full-width.
function railEntityTypeFor(entityId: string | null): ConnectionsRailEntityType | null {
  if (!entityId) return null;
  if (entityId.startsWith('proj_')) return 'project';
  if (entityId.startsWith('area_')) return 'area';
  if (entityId.startsWith('res_')) return 'resource';
  const prefix = entityId.slice(0, entityId.indexOf(':'));
  if (prefix === 'project' || prefix === 'area' || prefix === 'resource') return prefix;
  return null;
}

function projectNavigationId(entityId: string): string | null {
  if (entityId.startsWith('proj_')) return entityId;
  const separator = entityId.indexOf(':');
  if (separator < 0) return null;
  const paraType = entityId.slice(0, separator);
  if (paraType !== 'project') return null;
  return entityId.slice(separator + 1);
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export interface ExploreViewProps {
  /** Override the initial fetcher — used by tests and Storybook. Defaults
   * to the live `fetchGlobalGraph` IPC wrapper. */
  fetchGraph?: (query: MemoryQuery) => Promise<MemoryGraphSnapshot>;
}

// Module-level STABLE default fetcher. Must NOT be an inline default arrow —
// that creates a new function every render, and the fetch effect below depends
// on `fetchGraph`, so an inline default re-runs the effect every render →
// refetch → setSnapshot(new object) → react-force-graph full relayout → repeat.
// That infinite refetch/relayout loop is what made the graph flicker forever.
const defaultFetchGraph = (q: MemoryQuery): Promise<MemoryGraphSnapshot> =>
  fetchGlobalGraph(q, DEFAULT_EDGE_LIMIT);

export function ExploreView({
  fetchGraph = defaultFetchGraph,
}: ExploreViewProps = {}): JSX.Element {
  const [query, setQuery] = useState<MemoryQuery>(() => defaultMemoryQuery());
  const [searchTerm, setSearchTerm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null);

  // Snapshot lives in the store (stale-while-revalidate): a revisit renders
  // the cached graph instantly; the effect below refreshes it silently in
  // the background. First-ever visit shows the empty placeholder until the
  // initial fetch lands — same as before the cache existed.
  const snapshot = useExploreGraphStore((s) => s.snapshot);
  const fetchedAt = useExploreGraphStore((s) => s.fetchedAt);
  const loadGraph = useExploreGraphStore((s) => s.load);

  // Fetch on mount + whenever the query changes (deduped in the store so
  // rapid page toggling doesn't stack IPC calls).
  useEffect(() => {
    let cancelled = false;
    setError(null);
    loadGraph(query, fetchGraph).catch((err: unknown) => {
      if (cancelled) return;
      setError(err instanceof Error ? err.message : String(err));
    });
    return () => {
      cancelled = true;
    };
  }, [fetchGraph, query, loadGraph]);

  const graphSnapshot = useMemo(() => filterSnapshot(snapshot, searchTerm), [snapshot, searchTerm]);

  useEffect(() => {
    if (!focusedNodeId) return;
    if (graphSnapshot.nodes.some((node) => node.entityId === focusedNodeId)) return;
    setFocusedNodeId(null);
  }, [focusedNodeId, graphSnapshot]);

  const handleNodeClick = useCallback((entityId: string) => {
    setFocusedNodeId((current) => (current === entityId ? null : entityId));
  }, []);

  // Navigate only projects out of Explore. Non-project nodes stay focused here;
  // the right-side ConnectionsRail is their detail surface.
  const handleOpenEntity = useCallback((entityId: string) => {
    if (typeof window === 'undefined') return;
    const id = projectNavigationId(entityId);
    if (!id) return;
    window.dispatchEvent(
      new CustomEvent('orion:navigate-entity', {
        detail: { paraType: 'project', id },
      }),
    );
  }, []);

  const railType = railEntityTypeFor(focusedNodeId);
  const focusName = useMemo(() => {
    if (!focusedNodeId) return '';
    return snapshot.nodes.find((n) => n.entityId === focusedNodeId)?.entityName ?? '';
  }, [snapshot, focusedNodeId]);

  return (
    <section
      data-testid="explore-view"
      aria-label="Explore memory graph"
      className="relative flex flex-col w-full h-full min-h-0 bg-orion-bg overflow-y-auto"
    >
      {/* Header — ONE Cardo H1 per page + honest stat */}
      <header className="flex flex-col gap-1.5 px-10 pt-7 pb-2 shrink-0">
        <h1 className="font-serif text-[30px] text-orion-fg leading-tight tracking-tight">
          Explore
        </h1>
        <p className="text-[13px] text-orion-fg-muted">
          What Orion knows &mdash; {snapshot.totalNodes} entities · {snapshot.totalEdges}{' '}
          connections · clustered by PARA.
        </p>
      </header>

      <ExploreToolbar
        query={query}
        searchTerm={searchTerm}
        onQueryChange={setQuery}
        onSearchChange={setSearchTerm}
      />

      {/* Stage: graph (hero) + ConnectionsRail rail */}
      <div className="flex-1 flex min-h-[520px] border-t border-orion-border-muted">
        <div className="relative flex-1 min-w-0 min-h-[520px]">
          {error ? (
            <div className="m-10 rounded-card bg-orion-error/10 border border-orion-error/30 px-4 py-3">
              <p className="text-sm text-orion-error">Could not load graph: {error}</p>
            </div>
          ) : (
            <MemoryGraph2D
              snapshot={graphSnapshot}
              focusedNodeId={focusedNodeId}
              onNodeClick={handleNodeClick}
              onOpenEntity={handleOpenEntity}
            />
          )}

          {/* Compact status caption — floats bottom-right over the graph */}
          {!error && (
            <div
              data-testid="explore-status-bar"
              className={cn(
                'absolute right-4 bottom-4 z-10 px-3 py-1.5',
                'bg-orion-surface/90 border border-orion-border rounded-card backdrop-blur-xs',
                'text-[11px] text-orion-fg-muted tabular-nums',
              )}
            >
              Showing{' '}
              <strong className="font-semibold text-orion-fg">{graphSnapshot.nodes.length}</strong>{' '}
              of {snapshot.totalNodes}
              {searchTerm.trim() ? ` · ${graphSnapshot.edges.length} visible links` : ''}
              {snapshot.truncated ? ' · view caps at 200 — narrow with chips' : ''}
              {' · updated '}
              {formatTime(fetchedAt)}
            </div>
          )}
        </div>

        {/* Right rail: re-homed ConnectionsRail for the focused PARA entity */}
        {railType && focusedNodeId && (
          <aside
            data-testid="explore-connections-rail"
            className="w-[280px] shrink-0 border-l border-orion-border bg-orion-bg-secondary overflow-y-auto"
          >
            <ConnectionsRail
              entityId={focusedNodeId}
              entityType={railType}
              focusName={focusName}
              limit={6}
              variant="explore"
            />
          </aside>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface ExploreToolbarProps {
  query: MemoryQuery;
  searchTerm: string;
  onQueryChange: (next: MemoryQuery) => void;
  onSearchChange: (next: string) => void;
}

function ExploreToolbar({
  query,
  searchTerm,
  onQueryChange,
  onSearchChange,
}: ExploreToolbarProps): JSX.Element {
  const hasActivePara = query.para.length > 0;
  const hasSearch = searchTerm.trim().length > 0;

  function reset(): void {
    onQueryChange(defaultMemoryQuery());
    onSearchChange('');
  }

  function togglePara(value: PARACategory): void {
    const next = query.para.includes(value)
      ? query.para.filter((item) => item !== value)
      : [...query.para, value];
    onQueryChange({ ...query, para: next });
  }

  return (
    <div className="px-10 pb-3 shrink-0">
      <div
        data-testid="explore-toolbar"
        role="toolbar"
        aria-label="Explore filters"
        className="flex flex-wrap items-center gap-2 border-t border-orion-border pt-3"
      >
        <button
          type="button"
          aria-pressed={!hasActivePara && !hasSearch}
          onClick={reset}
          className={toolbarChipClass(!hasActivePara && !hasSearch)}
        >
          All
        </button>

        {PARA_VALUES.map((value) => {
          const active = query.para.includes(value);
          return (
            <button
              key={value}
              type="button"
              aria-pressed={active}
              onClick={() => togglePara(value)}
              className={toolbarChipClass(active)}
            >
              <span
                aria-hidden="true"
                className="size-2 rounded-pill border border-orion-border-muted"
                style={{ backgroundColor: roomColor(value) }}
              />
              {PARA_LABELS[value]}
            </button>
          );
        })}

        <label className="ml-auto flex min-w-[240px] max-w-[360px] flex-1 items-center gap-2 rounded-card border border-orion-border bg-orion-bg-secondary px-3 py-2 text-[12px] text-orion-fg-muted">
          <Search className="size-3.5 text-orion-fg-faint" strokeWidth={1.7} aria-hidden="true" />
          <span className="uppercase tracking-[0.18em] text-[9px] text-orion-fg-faint">Narrow</span>
          <input
            type="search"
            aria-label="Narrow graph"
            value={searchTerm}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder="Find an entity"
            className="min-w-0 flex-1 bg-transparent text-[12px] text-orion-fg placeholder:text-orion-fg-faint outline-hidden"
          />
        </label>
      </div>
    </div>
  );
}

function toolbarChipClass(active: boolean): string {
  return cn(
    'inline-flex h-8 items-center gap-2 rounded-pill border px-3 text-[12px] font-medium transition-colors',
    'focus:outline-hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-orion-gold focus-visible:outline-offset-2',
    active
      ? 'border-orion-gold/50 bg-orion-primary-muted text-orion-gold-accessible'
      : 'border-orion-border bg-orion-bg-secondary text-orion-fg-muted hover:border-orion-gold/35 hover:text-orion-fg',
  );
}

function filterSnapshot(snapshot: MemoryGraphSnapshot, searchTerm: string): MemoryGraphSnapshot {
  const needle = searchTerm.trim().toLowerCase();
  if (!needle) return snapshot;

  const matchingNodes = snapshot.nodes.filter((node) => matchesNode(node, needle));
  const visibleIds = new Set(matchingNodes.map((node) => node.entityId));
  const edges = snapshot.edges.filter((edge) => edgeIsVisible(edge, visibleIds));
  const visibleDegree = degreeMap(edges);
  const nodes = matchingNodes.map((node) => ({
    ...node,
    degree: visibleDegree.get(node.entityId) ?? 0,
  }));

  return {
    ...snapshot,
    nodes,
    edges,
  };
}

function matchesNode(node: GraphNode, needle: string): boolean {
  return [node.entityId, node.entityName, node.entityType, node.paraCategory ?? ''].some((value) =>
    value.toLowerCase().includes(needle),
  );
}

function edgeIsVisible(edge: GraphEdge, visibleIds: Set<string>): boolean {
  return visibleIds.has(edge.fromId) && visibleIds.has(edge.toId);
}

function degreeMap(edges: readonly GraphEdge[]): Map<string, number> {
  const degrees = new Map<string, number>();
  for (const edge of edges) {
    degrees.set(edge.fromId, (degrees.get(edge.fromId) ?? 0) + 1);
    degrees.set(edge.toId, (degrees.get(edge.toId) ?? 0) + 1);
  }
  return degrees;
}

function formatTime(d: Date | null): string {
  if (!d) return 'just now';
  const seconds = Math.max(1, Math.floor((Date.now() - d.getTime()) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ago`;
}
