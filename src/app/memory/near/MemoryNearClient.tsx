/**
 * MemoryNearClient — 2-hop local graph for a single entity (client renderer).
 *
 * Client half of the route: `./page.tsx` is a Server Component that renders
 * this component inside a <Suspense> boundary, which `useSearchParams()` needs
 * under `output: 'export'`. This component holds the client logic and reads the
 * runtime entityId from the query string.
 *
 * ISS-20260419-019 T4. Hosts `<LocalGraph />` inside the mockup's crumbs → H1 →
 * filter-strip → legend → graph → provenance bar shell, plus the re-homed
 * `<ConnectionsRail>` right rail (memory-graph-consolidation, Task 7).
 *
 * Deep-link/dev route: `/memory/near?entityId=…`. The main app shell exposes
 * memory through Explore only; this route survives for direct debugging.
 *
 * Filter strip + legend are VISUAL only in v1 — clicks are a no-op until
 * the filter state machine lands in a follow-up issue.
 */

'use client';

import { useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';

import { LocalGraph, ConnectionsRail } from '@/components/memory';
import type { ConnectionsRailEntityType } from '@/components/memory/ConnectionsRail';
import { resolveEntity, type ParaKind } from '@/lib/memory/resolveEntity';

/** ConnectionsRail only handles these focus types today (no AreaDetail yet). */
function railEntityType(kind: ParaKind): ConnectionsRailEntityType | null {
  if (kind === 'project' || kind === 'area' || kind === 'resource') return kind;
  return null;
}

export function MemoryNearClient() {
  // The entity id is a runtime query param (?entityId=…), not a path segment —
  // a `[entityId]` path route is incompatible with `output: 'export'`, which
  // forces dynamicParams=false (see ./page.tsx). useSearchParams() decodes the
  // value and stays reactive when navigating near→near. Must be rendered inside
  // a <Suspense> boundary (page.tsx provides it) per Next's export rules.
  const searchParams = useSearchParams();
  const decodedEntityId = searchParams.get('entityId') ?? '';
  const router = useRouter();

  const [focusName, setFocusName] = useState<string>('Entity');
  const [focusParaType, setFocusParaType] = useState<ParaKind>('unknown');

  useEffect(() => {
    let cancelled = false;
    setFocusName('Entity');
    setFocusParaType('unknown');
    if (!decodedEntityId) return;
    resolveEntity(decodedEntityId).then((r) => {
      if (cancelled || !r) return;
      setFocusName(r.name);
      setFocusParaType(r.paraType);
    });
    return () => {
      cancelled = true;
    };
  }, [decodedEntityId]);

  // Stay in the /memory/near page (near→near). The old `/projects/{id}` push
  // targeted a route that does not exist — removed.
  const handleNavigate = (_paraType: ParaKind, id: string) => {
    router.push(`/memory/near?entityId=${encodeURIComponent(id)}`);
  };

  // Empty state — reached by opening the deep-link route without an entity.
  if (!decodedEntityId) {
    return (
      <div
        data-testid="memory-near-empty"
        style={{
          minHeight: '100%',
          background: 'var(--bg-0)',
          color: 'var(--fg)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '56px',
        }}
      >
        <div style={{ maxWidth: 420, textAlign: 'center' }}>
          <h1
            style={{
              fontSize: 28,
              fontWeight: 400,
              marginBottom: 12,
            }}
          >
            Local graph
          </h1>
          <p style={{ fontSize: 13.5, color: 'var(--fg-3)', lineHeight: 1.6 }}>
            Add an entityId query parameter to inspect what Orion knows that connects to it within
            two hops.
          </p>
        </div>
      </div>
    );
  }

  const rail = railEntityType(focusParaType);

  return (
    <div
      style={{
        minHeight: '100%',
        background: 'var(--bg-0)',
        color: 'var(--fg)',
        display: 'flex',
      }}
    >
      <main
        style={{
          flex: 1,
          minWidth: 0,
          maxWidth: 1240,
          margin: '0 auto',
          padding: '44px 56px 40px 56px',
        }}
      >
        {/* Crumbs */}
        <div
          data-testid="near-crumbs"
          style={{
            fontSize: 11,
            color: 'var(--fg-3)',
            marginBottom: 14,
          }}
        >
          <a
            href="#"
            onClick={(e) => {
              e.preventDefault();
              router.back();
            }}
            style={{ color: 'var(--fg-3)', textDecoration: 'none' }}
          >
            {crumbLabel(focusParaType)}
          </a>
          <span style={{ color: 'var(--fg-4)', margin: '0 6px' }}>/</span>
          <span>{focusName}</span>
          <span style={{ color: 'var(--fg-4)', margin: '0 6px' }}>/</span>
          <span style={{ color: 'var(--fg-2)' }}>near</span>
        </div>

        {/* H1 */}
        <h1
          data-testid="near-h1"
          style={{
            fontSize: 34,
            fontWeight: 400,
            lineHeight: 1.15,
            letterSpacing: '-0.012em',
            marginBottom: 10,
          }}
        >
          Near{' '}
          <span data-testid="near-h1-focus" style={{ color: 'var(--gold)', fontWeight: 700 }}>
            {focusName}
          </span>
        </h1>
        <p
          style={{
            fontSize: 13,
            color: 'var(--fg-3)',
            marginBottom: 28,
            maxWidth: 640,
            lineHeight: 1.6,
          }}
        >
          Everything Orion knows that connects to this entity within two hops. Node position tells
          you the kind of connection.
        </p>

        {/* Filter strip (visual-only in v1) */}
        <div
          data-testid="near-filter-strip"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            marginBottom: 8,
            flexWrap: 'wrap',
          }}
        >
          <FilterChip active>depth 2 ▾</FilterChip>
          <FilterChip active>all PARA ▾</FilterChip>
          <FilterChip>edge types: all ▾</FilterChip>
          <FilterChip>strength: any ▾</FilterChip>
          <FilterChip>past 90 days ▾</FilterChip>
        </div>

        {/* Legend */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 18,
            marginBottom: 16,
            fontSize: 11,
            color: 'var(--fg-3)',
            flexWrap: 'wrap',
          }}
        >
          <LegendItem label="Project" bg="var(--gold-soft)" border="rgba(212,175,55,0.4)" />
          <LegendItem label="Area" bg="var(--bg-3)" border="var(--border-strong)" />
          <LegendItem label="Resource" bg="var(--bg-2)" border="var(--fg-4)" />
          <LegendItem label="Archive" bg="var(--bg-1)" border="var(--border-strong)" />
        </div>

        {/* Graph */}
        <LocalGraph
          entityId={decodedEntityId}
          onBack={() => router.back()}
          onNavigate={handleNavigate}
        />

        {/* Caption */}
        <div
          data-testid="near-caption"
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginTop: 14,
            fontSize: 11.5,
            color: 'var(--fg-3)',
          }}
        >
          <span>
            All edges currently same weight; distinct strengths arrive with the enrichment upgrade.
          </span>
        </div>

        {/* Provenance bar — AI-WITH-You seam */}
        <div
          data-testid="near-provenance"
          style={{
            marginTop: 18,
            padding: '12px 16px',
            background: 'var(--bg-1)',
            border: '1px solid var(--border)',
            display: 'flex',
            alignItems: 'baseline',
            gap: 14,
          }}
        >
          <span
            style={{
              fontSize: 11,
              fontWeight: 600,
              textTransform: 'uppercase',
              letterSpacing: '0.12em',
              color: 'var(--fg-4)',
            }}
          >
            How this was built
          </span>
          <span
            style={{
              fontSize: 12,
              color: 'var(--fg-3)',
              lineHeight: 1.55,
              flex: 1,
            }}
          >
            Nothing in this view was written by you directly. Edges come from the enrichment pass —
            open the Connected to panel on the entity page to accept or redirect anything that looks
            wrong.
          </span>
        </div>
      </main>

      {/* Re-homed ConnectionsRail (memory-graph-consolidation, Task 7). A
          persistent right rail for project/area/resource focus entities, with a
          real user-owned accept seam for proposed (inferred) connections. */}
      {rail && (
        <aside
          data-testid="memory-near-rail"
          style={{
            width: 300,
            flexShrink: 0,
            borderLeft: '1px solid var(--border)',
            background: 'var(--bg-1)',
            overflowY: 'auto',
          }}
        >
          <ConnectionsRail
            entityId={decodedEntityId}
            entityType={rail}
            focusName={focusName}
            onNavigate={handleNavigate}
          />
        </aside>
      )}
    </div>
  );
}

// ----------------------------------------------------------------------------
// Tiny local UI helpers
// ----------------------------------------------------------------------------

function FilterChip({ children, active }: { children: React.ReactNode; active?: boolean }) {
  return (
    <span
      data-testid="near-f-chip"
      aria-disabled="true"
      style={{
        fontSize: 11.5,
        padding: '5px 11px',
        background: active ? 'var(--bg-3)' : 'var(--bg-2)',
        border: `1px solid ${active ? 'var(--border-strong)' : 'var(--border)'}`,
        color: active ? 'var(--fg)' : 'var(--fg-3)',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 7,
        cursor: 'default',
      }}
    >
      {children}
    </span>
  );
}

function LegendItem({ label, bg, border }: { label: string; bg: string; border: string }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      <span
        style={{
          width: 10,
          height: 10,
          background: bg,
          border: `1px solid ${border}`,
          display: 'inline-block',
        }}
      />
      {label}
    </span>
  );
}

function crumbLabel(kind: ParaKind): string {
  switch (kind) {
    case 'project':
      return 'Projects';
    case 'area':
      return 'Areas';
    case 'resource':
      return 'Resources';
    case 'contact':
      return 'Contacts';
    case 'archive':
      return 'Archive';
    default:
      return 'Memory';
  }
}
