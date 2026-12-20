/**
 * ConnectionsRail — ambient backlinks rail for PARA entity detail pages.
 *
 * Mounts next to a Project / Resource detail view and shows up to N
 * outgoing memory-graph edges ranked by `(strength DESC, updated_at DESC)`.
 *
 * Data flow:
 *   getOutgoingEdges(entityId)
 *     → resolveEntity(toId) per row (cached)
 *     → rule-based provenance prose
 *     → sorted top-N rendering
 *
 * Design contract:
 *   • "Connected to" title (11px uppercase, fg-3)
 *   • Caption explaining cadence + provenance
 *   • Rows: entity name (13px, fg) + edge-type label (10.5px, fg-3/fg-2) +
 *           provenance 1-liner (11px, fg-4) + PARA chip on right
 *   • Focused row (j/k keyboard target): gold-soft bg + 2px gold left border
 *   • Empty state: plain Inter (no italics, no Cardo)
 *   • Loading state: animate-spin carve-out (border-radius exception)
 *   • Footer (AI-WITH-You seam): "N new proposed" only when inferred-and-new
 *   • Keyboard: j / k walk, Enter open, b focus rail, Esc exit
 *
 * Design-token purity:
 *   • Zero raw Tailwind colors — all styling uses the local CSS variables
 *     fed by design-system/styles/globals.css (--gold, --bg-*, --fg-*).
 *   • Zero `rounded-*` classes (global border-radius:0).
 *   • Zero italic CSS.
 *   • One gold accent per view (focused row + Review-proposed link).
 *
 * Schema reality:
 *   • Only 6 real edge types exist — NO contradicts/supersedes/mentions.
 *   • Today every edge is {edgeType:'related_to', strength:0.5,
 *     source:'inferred'} — the UI must degrade gracefully.
 */

'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getOutgoingEdges, type MemoryEdgeRow, type MemoryEdgeType } from '@/lib/ipc/memory';
import { resolveEntity, type ParaKind, type ResolvedEntity } from '@/lib/memory/resolveEntity';
import { formatRelativeTime } from '@/lib/utils/time';

// ----------------------------------------------------------------------------
// Types
// ----------------------------------------------------------------------------

// NOTE: Area integration deferred — no AreaDetail.tsx exists today.
export type ConnectionsRailEntityType = 'project' | 'area' | 'resource';

export interface ConnectionsRailProps {
  /** Entity key of the form `<paraType>:<id>` (e.g. `project:acme-q3`). */
  entityId: string;
  /** PARA type of the focus entity — used for edge-specific prose. */
  entityType: ConnectionsRailEntityType;
  /** Max rows displayed. Defaults to 8 per mockup. */
  limit?: number;
  /**
   * ISO timestamp of the last time the user accepted/reviewed proposed edges.
   * Inferred edges with `updated_at >= inferredBaseline` count as "new".
   * When omitted, every inferred edge counts as new.
   */
  inferredBaseline?: string | null;
  /** Navigation hook — falls back to a CustomEvent dispatch. */
  onNavigate?: (paraType: ParaKind, id: string) => void;
  /** Hook for the "Review proposed connections" accept seam. Optional. */
  onReviewProposed?: () => void;
  /** Presentation tuned for the surface that owns the rail. */
  variant?: 'detail' | 'explore';
  /**
   * Display name of the focus entity. The detail rail uses it for the legacy
   * `/memory/near` link; the Explore rail uses it as the compact rail title.
   */
  focusName?: string;
}

interface RailRow {
  edge: MemoryEdgeRow;
  entity: ResolvedEntity;
}

function typedEntityKey(rawId: string): string | null {
  if (rawId.includes(':')) return rawId;
  if (rawId.startsWith('proj_')) return `project:${rawId}`;
  if (rawId.startsWith('area_')) return `area:${rawId}`;
  if (rawId.startsWith('res_')) return `resource:${rawId}`;
  return null;
}

async function resolveRailEntity(entityId: string): Promise<ResolvedEntity | null> {
  const direct = await resolveEntity(entityId);
  if (direct) return direct;

  const typed = typedEntityKey(entityId);
  if (!typed || typed === entityId) return null;
  return resolveEntity(typed);
}

// ----------------------------------------------------------------------------
// Style helpers — inline style objects so the component uses the design-
// system CSS variables directly (no raw Tailwind colors).
// ----------------------------------------------------------------------------

const paraChipStyle: Record<ParaKind, React.CSSProperties> = {
  project: {
    color: 'var(--gold)',
    backgroundColor: 'var(--gold-soft)',
  },
  area: {
    color: 'var(--fg-2)',
    backgroundColor: 'var(--bg-3)',
  },
  resource: {
    color: 'var(--fg-3)',
    backgroundColor: 'var(--bg-2)',
  },
  contact: {
    color: 'var(--fg-3)',
    backgroundColor: 'var(--bg-2)',
  },
  archive: {
    color: 'var(--fg-3)',
    backgroundColor: 'var(--bg-2)',
  },
  unknown: {
    color: 'var(--fg-3)',
    backgroundColor: 'var(--bg-2)',
  },
};

const paraChipLabel: Record<ParaKind, string> = {
  project: 'Project',
  area: 'Area',
  resource: 'Resource',
  contact: 'Contact',
  archive: 'Archive',
  unknown: 'Entity',
};

/**
 * Whether the edge-type label should use the "strong" color variant.
 * Matches the mockup: depends_on and belongs_to are emphasized vs.
 * references/related_to/spawned_from/uses which are fg-3.
 */
function isStrongEdgeType(t: MemoryEdgeType): boolean {
  return t === 'depends_on' || t === 'belongs_to';
}

// ----------------------------------------------------------------------------
// Provenance (rule-based, no LLM — per issue scope, T1/T3 acknowledges this).
// ----------------------------------------------------------------------------

/**
 * Human-readable 1-liner describing WHY this edge exists. Rule-based; future
 * work (ISS-021) upgrades to LLM-generated prose.
 */
export function provenanceLine(edge: MemoryEdgeRow, parent: ResolvedEntity): string {
  const touched = formatRelativeTime(edge.updatedAt);
  switch (edge.edgeType) {
    case 'depends_on':
      return `depends on this · last touched ${touched}`;
    case 'belongs_to':
      return parent.paraType === 'area'
        ? 'Parent area · grouped under this'
        : 'belongs to this parent';
    case 'references':
      return edge.conversationId
        ? 'cited in notes · mentioned in a recent conversation'
        : 'cited in notes · mentioned in this record';
    case 'related_to':
      return edge.source === 'inferred'
        ? 'via inferred overlap · updated ' + touched
        : 'via shared topics · updated ' + touched;
    case 'spawned_from':
      return `grew from ${formatRelativeTime(edge.createdAt)} conversation`;
    case 'uses':
      return 'uses this · referenced in this record';
    default:
      return `connected · updated ${touched}`;
  }
}

// ----------------------------------------------------------------------------
// Component
// ----------------------------------------------------------------------------

export function ConnectionsRail({
  entityId,
  entityType,
  limit = 8,
  inferredBaseline = null,
  onNavigate,
  onReviewProposed,
  variant = 'detail',
  focusName,
}: ConnectionsRailProps) {
  const [loading, setLoading] = useState(true);
  const [rows, setRows] = useState<RailRow[]>([]);
  const [focusedIdx, setFocusedIdx] = useState(0);
  const [hasError, setHasError] = useState(false);
  const rootRef = useRef<HTMLElement>(null);
  const rowRefs = useRef<Array<HTMLDivElement | null>>([]);
  const isExplore = variant === 'explore';

  // AI-WITH-YOU accept seam (memory-graph-consolidation, Task 7).
  // `reviewing` toggles the inline accept/dismiss cards; `reviewedIds` tracks
  // proposals the user has resolved this session; `localBaseline` is a persisted
  // "you reviewed up to here" timestamp so resolved proposals stay resolved
  // across mounts. Nothing auto-joins the graph — the user reviews; a real
  // edge-write backend is a separate follow-up (no backend is invented here).
  const reviewKey = `orion:memory-reviewed:${entityId}`;
  const [reviewing, setReviewing] = useState(false);
  const [reviewedIds, setReviewedIds] = useState<Set<string>>(() => new Set());
  const [localBaseline, setLocalBaseline] = useState<string | null>(null);

  useEffect(() => {
    setReviewing(false);
    setReviewedIds(new Set());
    if (typeof window === 'undefined') {
      setLocalBaseline(null);
      return;
    }
    setLocalBaseline(window.localStorage.getItem(reviewKey));
  }, [reviewKey]);

  // --------------------------------------------------------------------------
  // Fetch + resolve on mount / entity change
  // --------------------------------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setHasError(false);

    (async () => {
      try {
        const edges = await getOutgoingEdges(entityId);

        // Sort (strength DESC, updated_at DESC) client-side.
        const sorted = [...edges].sort((a, b) => {
          if (b.strength !== a.strength) return b.strength - a.strength;
          return b.updatedAt.localeCompare(a.updatedAt);
        });

        const resolvedRows: RailRow[] = [];
        for (const edge of sorted) {
          // 2e: resolve the entity opposite the focus (`neighborId`), not
          // `toId` — reverse edges have `toId === entityId` (the focus itself).
          const entity = await resolveRailEntity(edge.neighborId);
          if (entity) {
            resolvedRows.push({ edge, entity });
            if (resolvedRows.length >= limit) break;
          }
        }

        if (!cancelled) {
          setRows(resolvedRows);
          setFocusedIdx(0);
          setLoading(false);
        }
      } catch {
        if (!cancelled) {
          setHasError(true);
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [entityId, limit]);

  // --------------------------------------------------------------------------
  // AI-WITH-You seam: count inferred-and-new edges
  // --------------------------------------------------------------------------
  // The effective "reviewed up to" baseline = the later of the caller's prop
  // and the locally-persisted timestamp.
  const effectiveBaselineMs = useMemo(() => {
    const propMs = inferredBaseline ? new Date(inferredBaseline).getTime() : 0;
    const localMs = localBaseline ? new Date(localBaseline).getTime() : 0;
    return Math.max(propMs, localMs);
  }, [inferredBaseline, localBaseline]);

  // Proposed = inferred, newer than the baseline, not yet resolved this session.
  const proposedRows = useMemo(() => {
    return rows.filter((r) => {
      if (r.edge.source !== 'inferred') return false;
      if (reviewedIds.has(r.edge.neighborId)) return false;
      return new Date(r.edge.updatedAt).getTime() >= effectiveBaselineMs;
    });
  }, [rows, reviewedIds, effectiveBaselineMs]);

  const proposedCount = proposedRows.length;

  // Resolve a single proposal (accept OR dismiss — both are "you reviewed it";
  // nothing joins the graph automatically). When the last one is resolved,
  // persist a baseline timestamp so they stay resolved across mounts.
  const resolveProposed = useCallback(
    (neighborId: string) => {
      setReviewedIds((prev) => {
        const next = new Set(prev);
        next.add(neighborId);
        const remaining = proposedRows.filter((r) => !next.has(r.edge.neighborId)).length;
        if (remaining === 0 && typeof window !== 'undefined') {
          const now = new Date().toISOString();
          window.localStorage.setItem(reviewKey, now);
          setLocalBaseline(now);
          onReviewProposed?.();
        }
        return next;
      });
    },
    [proposedRows, reviewKey, onReviewProposed],
  );

  // --------------------------------------------------------------------------
  // Navigation
  // --------------------------------------------------------------------------
  const navigate = useCallback(
    (entity: ResolvedEntity) => {
      if (onNavigate) {
        onNavigate(entity.paraType, entity.id);
      } else if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('orion:navigate-entity', {
            detail: { paraType: entity.paraType, id: entity.id },
          }),
        );
      }
    },
    [onNavigate],
  );

  // --------------------------------------------------------------------------
  // Keyboard: j/k walk, Enter open, b focus rail, Esc exit
  // --------------------------------------------------------------------------
  useEffect(() => {
    if (rows.length === 0) return;

    function onKeyDown(e: KeyboardEvent) {
      // Ignore when editing text
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }

      if (e.key === 'b' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        rowRefs.current[0]?.focus();
        setFocusedIdx(0);
        return;
      }

      // j/k/Enter/Esc only active when focus is inside the rail
      const root = rootRef.current;
      if (!root || !root.contains(document.activeElement)) return;

      if (e.key === 'j') {
        e.preventDefault();
        const next = Math.min(focusedIdx + 1, rows.length - 1);
        setFocusedIdx(next);
        rowRefs.current[next]?.focus();
      } else if (e.key === 'k') {
        e.preventDefault();
        const prev = Math.max(focusedIdx - 1, 0);
        setFocusedIdx(prev);
        rowRefs.current[prev]?.focus();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const row = rows[focusedIdx];
        if (row) navigate(row.entity);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        (document.activeElement as HTMLElement | null)?.blur();
      }
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [rows, focusedIdx, navigate]);

  // --------------------------------------------------------------------------
  // Render
  // --------------------------------------------------------------------------
  return (
    <aside
      ref={rootRef}
      data-testid="connections-rail"
      aria-label="Connected to"
      style={{
        position: isExplore ? 'relative' : 'sticky',
        top: isExplore ? undefined : '44px',
        alignSelf: isExplore ? 'stretch' : 'start',
        height: isExplore ? '100%' : undefined,
        boxSizing: 'border-box',
        padding: isExplore ? '18px 18px 16px' : '4px 0 0',
      }}
    >
      <div
        style={{
          display: 'grid',
          gap: isExplore ? 6 : 0,
          marginBottom: isExplore ? 18 : 6,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'baseline',
            justifyContent: 'space-between',
            gap: 12,
            minWidth: 0,
          }}
        >
          <span
            data-testid="rail-title"
            style={{
              fontSize: isExplore ? 10 : 11,
              fontWeight: 600,
              letterSpacing: isExplore ? '0.1em' : '0.14em',
              textTransform: 'uppercase',
              color: isExplore ? 'var(--fg-2)' : 'var(--fg-3)',
            }}
          >
            {isExplore ? 'Connections' : 'Connected to'}
          </span>
          <span data-testid="rail-count" style={{ fontSize: 11, color: 'var(--fg-4)' }}>
            {rows.length}
          </span>
        </div>

        {isExplore && focusName && (
          <div
            data-testid="rail-focus-name"
            title={focusName}
            style={{
              minWidth: 0,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              fontSize: 13,
              fontWeight: 500,
              lineHeight: 1.35,
              color: 'var(--fg)',
            }}
          >
            {focusName}
          </div>
        )}

        {!isExplore && focusName && (
          <a
            data-testid="rail-near-link"
            href={`/memory/near?entityId=${encodeURIComponent(entityId)}`}
            style={{
              justifySelf: 'end',
              fontSize: 10.5,
              color: 'var(--fg-3)',
              textDecoration: 'none',
              letterSpacing: '0.04em',
            }}
          >
            Near {focusName} ›
          </a>
        )}
      </div>

      {!isExplore && (
        <div
          style={{
            fontSize: 11.5,
            color: 'var(--fg-3)',
            marginBottom: 22,
            lineHeight: 1.55,
          }}
        >
          Updated every 6 hours by the enrichment pass. Edges reflect what Orion has seen, not what
          you&apos;ve approved.
        </div>
      )}

      {loading && (
        <div
          data-testid="rail-loading"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            color: 'var(--fg-3)',
            fontSize: isExplore ? 12 : 11,
          }}
        >
          <span
            className="animate-spin"
            aria-label="Loading connections"
            style={{
              width: 10,
              height: 10,
              border: '1.5px solid var(--border-strong)',
              borderTopColor: 'var(--gold)',
              display: 'inline-block',
            }}
          />
          <span>Loading connections…</span>
        </div>
      )}

      {!loading && hasError && (
        <div
          data-testid="rail-error"
          style={{ fontSize: 12, color: 'var(--fg-3)', padding: '12px 0' }}
        >
          Could not load connections. The graph will refresh on the next enrichment pass.
        </div>
      )}

      {!loading && !hasError && rows.length === 0 && (
        <div
          data-testid="rail-empty"
          style={{
            fontSize: 12,
            color: 'var(--fg-3)',
            padding: isExplore ? '2px 0' : '18px 0',
            textAlign: isExplore ? 'left' : 'center',
            lineHeight: 1.45,
          }}
        >
          <div style={{ color: 'var(--fg-2)' }}>No connections yet</div>
          {isExplore ? (
            <div style={{ marginTop: 4, fontSize: 11, color: 'var(--fg-4)' }}>
              Related nodes will appear here when Orion has saved links for this entity.
            </div>
          ) : (
            <div>The enrichment pass runs every 6h.</div>
          )}
        </div>
      )}

      {!loading && !hasError && rows.length > 0 && (
        <div data-testid="rail-rows">
          {rows.map((row, idx) => {
            const focused = idx === focusedIdx;
            const strong = isStrongEdgeType(row.edge.edgeType);
            return (
              <div
                key={`${row.edge.fromId}->${row.edge.toId}->${row.edge.edgeType}`}
                data-testid="bl-row"
                ref={(el) => {
                  rowRefs.current[idx] = el;
                }}
                tabIndex={0}
                role="button"
                onClick={() => navigate(row.entity)}
                onFocus={() => setFocusedIdx(idx)}
                onMouseEnter={() => setFocusedIdx(idx)}
                style={{
                  display: 'grid',
                  gridTemplateColumns: isExplore ? '1fr' : '1fr auto',
                  gap: 10,
                  padding: isExplore ? '10px 8px' : '11px 10px 10px 10px',
                  margin: isExplore ? '0 -8px 1px' : '0 -10px',
                  cursor: 'pointer',
                  transition: 'background 0.1s',
                  position: 'relative',
                  background: focused
                    ? isExplore
                      ? 'var(--bg-2)'
                      : 'var(--gold-soft)'
                    : 'transparent',
                  outline: 'none',
                }}
              >
                {focused && !isExplore && (
                  <span
                    aria-hidden="true"
                    style={{
                      content: "''",
                      position: 'absolute',
                      left: -10,
                      top: 10,
                      bottom: 10,
                      width: 2,
                      background: 'var(--gold)',
                    }}
                  />
                )}
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'baseline',
                      gap: 8,
                      minWidth: 0,
                    }}
                  >
                    <span
                      data-testid="bl-name"
                      style={{
                        fontSize: 13,
                        fontWeight: 500,
                        color: 'var(--fg)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {row.entity.name}
                    </span>
                    {!isExplore && (
                      <span
                        data-testid="bl-edge"
                        style={{
                          fontSize: 10.5,
                          color: strong ? 'var(--fg-2)' : 'var(--fg-3)',
                          letterSpacing: '0.04em',
                          flexShrink: 0,
                        }}
                      >
                        {row.edge.edgeType}
                      </span>
                    )}
                  </div>
                  <div
                    data-testid="bl-prov"
                    style={{
                      fontSize: isExplore ? 10.5 : 11,
                      color: isExplore ? 'var(--fg-3)' : 'var(--fg-4)',
                      marginTop: 2,
                      lineHeight: 1.4,
                    }}
                  >
                    {provenanceLine(row.edge, row.entity)}
                  </div>
                </div>
                {!isExplore && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 8,
                    }}
                  >
                    <span
                      data-testid="para-chip"
                      data-para-type={row.entity.paraType}
                      style={{
                        fontSize: 9,
                        fontWeight: 600,
                        letterSpacing: '0.08em',
                        textTransform: 'uppercase',
                        padding: '2px 6px',
                        flexShrink: 0,
                        marginTop: 1,
                        ...paraChipStyle[row.entity.paraType],
                      }}
                    >
                      {paraChipLabel[row.entity.paraType]}
                    </span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {!isExplore && !loading && !hasError && proposedCount > 0 && (
        <div
          data-testid="rail-foot"
          style={{
            marginTop: 28,
            padding: 14,
            background: 'var(--bg-1)',
            border: '1px solid var(--border)',
          }}
        >
          <div
            data-testid="rail-foot-title"
            style={{
              fontSize: 11,
              fontWeight: 600,
              color: 'var(--fg-2)',
              marginBottom: 4,
            }}
          >
            {proposedCount} new connection{proposedCount === 1 ? '' : 's'} proposed
          </div>
          <div
            style={{
              fontSize: 11.5,
              color: 'var(--fg-3)',
              lineHeight: 1.5,
              marginBottom: 8,
            }}
          >
            The last enrichment pass suggested linking this {entityType} to {proposedCount} more{' '}
            {proposedCount === 1 ? 'entity' : 'entities'} it has not connected to before.
          </div>

          {!reviewing ? (
            <button
              data-testid="rail-foot-action"
              type="button"
              onClick={() => setReviewing(true)}
              style={{
                fontSize: 11,
                color: 'var(--gold)',
                background: 'transparent',
                border: 'none',
                padding: 0,
                cursor: 'pointer',
                fontFamily: 'inherit',
                textAlign: 'left',
              }}
            >
              Review proposed connections ›
            </button>
          ) : (
            <div data-testid="rail-proposed-list">
              {proposedRows.map((r) => (
                <div
                  key={r.edge.neighborId}
                  data-testid="rail-proposed-card"
                  style={{
                    border: '1px solid var(--border)',
                    background: 'var(--bg-2)',
                    padding: '12px 13px',
                    marginBottom: 9,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                    <span style={{ fontSize: 12.5, fontWeight: 500, color: 'var(--fg)', flex: 1 }}>
                      {r.entity.name}
                    </span>
                    <span
                      style={{
                        fontSize: 9.5,
                        color: 'var(--fg-3)',
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {r.edge.strength.toFixed(2)}
                    </span>
                  </div>
                  <div style={{ fontSize: 10.5, color: 'var(--fg-2)', margin: '5px 0 10px' }}>
                    {provenanceLine(r.edge, r.entity)}
                  </div>
                  <div style={{ display: 'flex', gap: 7 }}>
                    <button
                      type="button"
                      data-testid="rail-proposed-accept"
                      onClick={() => resolveProposed(r.edge.neighborId)}
                      style={{
                        fontFamily: 'inherit',
                        fontSize: 11,
                        padding: '6px 12px',
                        border: '1px solid var(--gold)',
                        background: 'var(--gold)',
                        color: '#1a1a1a',
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      Accept link
                    </button>
                    <button
                      type="button"
                      data-testid="rail-proposed-dismiss"
                      onClick={() => resolveProposed(r.edge.neighborId)}
                      style={{
                        fontFamily: 'inherit',
                        fontSize: 11,
                        padding: '6px 12px',
                        border: '1px solid var(--border-2)',
                        background: 'transparent',
                        color: 'var(--fg-2)',
                        cursor: 'pointer',
                      }}
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              ))}
              <div style={{ fontSize: 10, color: 'var(--fg-3)', marginTop: 5, lineHeight: 1.45 }}>
                Orion proposes — you decide. Nothing joins the graph until you accept.
              </div>
            </div>
          )}
        </div>
      )}

      {!isExplore && !loading && rows.length > 0 && (
        <div
          data-testid="rail-kbd"
          style={{
            marginTop: 18,
            fontSize: 10.5,
            color: 'var(--fg-4)',
            lineHeight: 1.6,
          }}
        >
          <kbd style={kbdStyle}>j</kbd> <kbd style={kbdStyle}>k</kbd> walk ·{' '}
          <kbd style={kbdStyle}>⏎</kbd> open · <kbd style={kbdStyle}>b</kbd> focus rail ·{' '}
          <kbd style={kbdStyle}>esc</kbd> exit
        </div>
      )}
    </aside>
  );
}

const kbdStyle: React.CSSProperties = {
  fontFamily: 'inherit',
  fontSize: 10,
  padding: '1px 5px',
  background: 'var(--bg-2)',
  color: 'var(--fg-3)',
  border: '1px solid var(--border)',
};
