'use client';

/**
 * Memory Filter Demo — engineering-only smoke page (ISS-20260419-020 T5).
 *
 * Mounts FilterChipBar wired to memory_edge_query_composed so engineers can
 * sanity-check the end-to-end MemoryQuery → IPC → SQL composer → Result Row
 * round trip during development.
 *
 * NOT linked from any sidebar nav — accessed only by typing /memory/filter-demo
 * directly. NEXT_PUBLIC_ORION_ENABLE_EDGES_AUDIT only controls the engineering
 * banner; the page is reachable in every build.
 *
 * Remove this page or promote it to production UI once ISS-20260419-018
 * (Memory Explore page) lands.
 */

import { useEffect, useState } from 'react';

import { FilterChipBar } from '@/components/memory';
import {
  defaultMemoryQuery,
  serializeMemoryQuery,
  type MemoryQuery,
} from '@/lib/memory/MemoryQuery';
import { memoryEdgeQueryComposed, type ComposedEdgeRow } from '@/lib/ipc/memory';

export default function MemoryFilterDemoPage() {
  const [query, setQuery] = useState<MemoryQuery>(() => defaultMemoryQuery());
  const [results, setResults] = useState<ComposedEdgeRow[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Show the engineering banner unless the audit flag is explicitly enabled.
  // In dev builds we always render so engineering can iterate locally.
  const auditEnabled = process.env.NEXT_PUBLIC_ORION_ENABLE_EDGES_AUDIT === '1';
  const isDev = process.env.NODE_ENV !== 'production';
  const showBanner = !auditEnabled || isDev;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    memoryEdgeQueryComposed(query)
      .then((rows) => {
        if (cancelled) return;
        setResults(rows);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
        setResults([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [query]);

  return (
    <div className="min-h-screen bg-orion-bg text-orion-fg">
      <div className="max-w-[1100px] mx-auto px-12 py-12">
        {showBanner && (
          <div className="mb-8 px-4 py-3 bg-orion-warning/10 border border-orion-warning/30">
            <p className="text-sm text-orion-warning">
              Engineering demo · ORION_ENABLE_EDGES_AUDIT required for non-development access.
            </p>
          </div>
        )}

        <h1 className="font-serif text-[34px] leading-[1.15] tracking-[-0.012em] mb-3">
          Memory · filter demo
        </h1>
        <p className="text-sm text-orion-fg-muted leading-relaxed mb-9 max-w-[640px]">
          Compose a MemoryQuery in the chip bar below and watch the live edge results from{' '}
          <code style={{ fontFamily: 'inherit' }}>memory_edge_query_composed</code>. The serialized
          query mirrors the controlled state.
        </p>

        <FilterChipBar query={query} onChange={setQuery} />

        <div className="flex items-baseline gap-4 mb-2">
          <span className="text-[22px] text-orion-fg">{loading ? '…' : results.length}</span>
          <span className="text-xs text-orion-fg-muted">
            {results.length === 1 ? 'result' : 'results'}
          </span>
          {loading && <span className="text-xs text-orion-fg-faint">loading…</span>}
        </div>

        <p className="text-[11px] text-orion-fg-faint mb-6">
          Translated: <code style={{ fontFamily: 'inherit' }}>{serializeMemoryQuery(query)}</code>
        </p>

        {error && (
          <div className="mb-6 px-4 py-3 bg-orion-error/10 border border-orion-error/30">
            <p className="text-sm text-orion-error">IPC error: {error}</p>
          </div>
        )}

        <ul className="border-t border-orion-border">
          {results.map((row) => (
            <li
              key={`${row.fromId}-${row.toId}-${row.edgeType}`}
              className="border-b border-orion-border-muted py-3 grid grid-cols-[1fr_auto_1fr_auto_auto] gap-3 items-baseline text-[12px]"
            >
              <span className="text-orion-fg truncate">{row.fromPathHint ?? row.fromId}</span>
              <span className="text-orion-fg-faint">→</span>
              <span className="text-orion-fg truncate">{row.toPathHint ?? row.toId}</span>
              <span className="text-orion-fg-muted">{row.edgeType}</span>
              <span className="text-orion-fg-faint">
                {row.strength.toFixed(2)} · {row.source}
              </span>
            </li>
          ))}
          {!loading && results.length === 0 && !error && (
            <li className="py-6 text-center text-orion-fg-faint text-sm">
              No edges match this query.
            </li>
          )}
        </ul>
      </div>
    </div>
  );
}
