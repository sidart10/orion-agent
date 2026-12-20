/**
 * ConnectorGallery — the Browse-connectors marketplace grid (studio-tools).
 *
 * Replaces the old narrow text-list browse view with a logo-card grid (parity
 * with Claude Desktop / Cursor app galleries). Cards carry the full-brand-color
 * ConnectorLogo, the connector name + one-line description, a category chip, and
 * a consequence chip (can send / publish / pay) so the user sees what a connector
 * will be able to do BEFORE connecting (AI-WITH-YOU seam). Addable connectors get
 * a one-click "Connect"; coming-soon connectors are de-emphasized and inert.
 *
 * Gold scarcity: NO gold on cards. The Connect affordance is a ghost button whose
 * border goes gold on hover only; the single gold "commit" lives downstream in the
 * OAuth browser step + the installed-connector "Sign in" detail.
 */

'use client';

import { useMemo } from 'react';
import { Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { ToolSource } from '@/lib/studio/toolCatalog';
import { connectorUxLabel } from '@/lib/studio/connectorUxState';
import { ConnectorLogo } from './ConnectorLogo';

/** Consequence chip label from the catalog `mutating` flag (AI-WITH-YOU). */
function mutatingLabel(mutating: string | null | undefined): string | null {
  switch (mutating) {
    case 'send':
      return 'Can send';
    case 'publish':
      return 'Can publish';
    case 'pay':
      return 'Can pay';
    default:
      return null;
  }
}

interface ConnectorCardProps {
  source: ToolSource;
  adding: boolean;
  onConnect: (s: ToolSource) => void;
}

function ConnectorCard({ source, adding, onConnect }: ConnectorCardProps) {
  const cat = source.catalog;
  const addable = cat?.addable ?? false;
  const mut = mutatingLabel(cat?.mutating);

  return (
    <div
      data-testid={`connector-card-${source.key}`}
      className={cn(
        'group flex flex-col rounded-card border border-orion-border-subtle bg-orion-surface p-3.5 transition-colors',
        addable ? 'hover:border-orion-fg-faint' : 'opacity-60',
      )}
    >
      <div className="mb-2.5 flex items-start gap-3">
        <ConnectorLogo slug={source.key} name={source.name} size={40} />
        <div className="min-w-0 flex-1 pt-0.5">
          <div className="truncate text-[13px] font-medium text-orion-fg">{source.name}</div>
          <div className="mt-0.5 truncate text-[10.5px] text-orion-fg-subtle">{cat?.category}</div>
        </div>
      </div>

      <p className="mb-3 line-clamp-2 text-[11.5px] leading-relaxed text-orion-fg-subtle">
        {source.description}
      </p>

      <div className="mt-auto flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {mut ? (
            <span className="rounded-pill bg-orion-bg-tertiary px-2 py-0.5 text-[9.5px] text-orion-fg-muted">
              {mut}
            </span>
          ) : (
            <span className="text-[9.5px] text-orion-fg-faint">Read-only</span>
          )}
        </div>

        {addable ? (
          <button
            type="button"
            data-testid={`connector-connect-${source.key}`}
            disabled={adding}
            onClick={(e) => {
              e.stopPropagation();
              onConnect(source);
            }}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-6 border px-3 py-1 text-[11px] font-medium transition-colors',
              'border-orion-border text-orion-fg-muted',
              'hover:border-orion-gold hover:text-orion-fg',
              'disabled:cursor-default disabled:opacity-60',
            )}
          >
            {adding && <Loader2 className="h-3 w-3 animate-spin" />}
            {adding ? 'Adding…' : 'Connect'}
          </button>
        ) : (
          <span className="text-[10px] text-orion-fg-faint">
            {cat ? connectorUxLabel(cat) : 'Coming soon'}
          </span>
        )}
      </div>
    </div>
  );
}

function GallerySection({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: React.ReactNode;
}) {
  return (
    <section className="mb-8">
      <div className="mb-3 flex items-center gap-2.5">
        <span className="text-[10px] font-semibold uppercase tracking-[0.1em] text-orion-fg-faint">
          {title}
        </span>
        <span className="text-[10px] tabular-nums text-orion-fg-subtle">{count}</span>
      </div>
      <div
        className="grid gap-3"
        style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(232px, 1fr))' }}
      >
        {children}
      </div>
    </section>
  );
}

interface ConnectorGalleryProps {
  /** Catalog (Browse) rows, already filtered by search + ready/soon chips. */
  sources: ToolSource[];
  addingKey: string | null;
  onConnect: (s: ToolSource) => void;
  searchActive: boolean;
}

export function ConnectorGallery({
  sources,
  addingKey,
  onConnect,
  searchActive,
}: ConnectorGalleryProps) {
  const { ready, soon } = useMemo(() => {
    const ready: ToolSource[] = [];
    const soon: ToolSource[] = [];
    for (const s of sources) {
      if (s.catalog?.addable) {
        ready.push(s);
      } else {
        soon.push(s);
      }
    }
    return { ready, soon };
  }, [sources]);

  if (sources.length === 0) {
    return (
      <p className="px-1 pt-8 text-[12px] text-orion-fg-subtle">
        {searchActive ? 'No connectors match your search.' : 'No connectors to show.'}
      </p>
    );
  }

  const card = (s: ToolSource) => (
    <ConnectorCard key={s.key} source={s} adding={addingKey === s.key} onConnect={onConnect} />
  );

  return (
    <div className="px-8 pb-10 pt-2">
      {ready.length > 0 && (
        <GallerySection title="Ready to connect" count={ready.length}>
          {ready.map(card)}
        </GallerySection>
      )}
      {soon.length > 0 && (
        <GallerySection title="Coming soon" count={soon.length}>
          {soon.map(card)}
        </GallerySection>
      )}
    </div>
  );
}
