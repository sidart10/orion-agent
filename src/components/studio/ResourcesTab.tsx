/**
 * ResourcesTab — query-scoped artifact resources.
 *
 * These entries are renderable recipes, not executable skills. Choosing one
 * starts a chat with an explicit template marker; the sidecar then injects the
 * selected resource into that query's context.
 */

'use client';

import { useEffect, useMemo, useState } from 'react';
import { Layers, Search } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useStudioStore } from '@/stores/studioStore';
import {
  BUNDLED_DESIGN_TEMPLATE_RECORDS,
  getStudioDesignTemplates,
  type StudioDesignTemplate,
} from '@/lib/studio/designTemplates';
import { StudioTabBar } from './StudioTabBar';
import { DesignTemplateWorkspace } from './DesignTemplateWorkspace';

type ResourceFilterKey = 'all' | 'prototype' | 'deck' | 'document' | 'live-artifact';

const RESOURCE_FILTERS: { key: ResourceFilterKey; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'prototype', label: 'Pages' },
  { key: 'deck', label: 'Decks' },
  { key: 'document', label: 'Docs' },
  { key: 'live-artifact', label: 'Live' },
];

function matchesSearch(resource: StudioDesignTemplate, query: string): boolean {
  if (!query) return true;
  const needle = query.toLowerCase();
  return [
    resource.name,
    resource.slug,
    resource.description,
    resource.artifactKind,
    resource.facets.category,
    resource.facets.platform,
    resource.facets.scenario,
    ...resource.tags,
  ]
    .filter((value): value is string => typeof value === 'string')
    .some((value) => value.toLowerCase().includes(needle));
}

function matchesFilter(resource: StudioDesignTemplate, filter: ResourceFilterKey): boolean {
  return filter === 'all' || resource.artifactKind === filter;
}

function GroupHeader({ title, count }: { title: string; count: number }) {
  return (
    <div className="flex items-center gap-2.5 px-3 pb-1.5 pt-4">
      <span className="text-[9px] font-semibold uppercase tracking-[0.1em] text-orion-fg-faint">
        {title}
      </span>
      <span className="text-[10px] tabular-nums text-orion-fg-subtle">{count}</span>
      <span className="h-px flex-1 bg-orion-border-subtle" />
    </div>
  );
}

function ResourceRow({
  resource,
  active,
  onSelect,
}: {
  resource: StudioDesignTemplate;
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      data-testid={`design-template-row-${resource.slug}`}
      aria-pressed={active}
      onClick={onSelect}
      className={cn(
        'flex w-full items-center gap-2.5 rounded-6 px-3 py-2.5 text-left transition-colors',
        active ? 'bg-orion-gold/10' : 'hover:bg-orion-gold/5',
      )}
    >
      <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-6 bg-orion-bg-tertiary text-orion-fg-subtle">
        <Layers className="h-3.5 w-3.5" strokeWidth={1.7} />
      </span>
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            'block truncate text-[13px] font-medium',
            active ? 'text-orion-gold' : 'text-orion-fg',
          )}
        >
          {resource.name}
        </span>
        <span className="block truncate text-[11px] text-orion-fg-subtle">
          {resource.artifactKind.replace(/-/g, ' ')}
        </span>
      </span>
    </button>
  );
}

export function ResourcesTab() {
  const selectedSlug = useStudioStore((state) => state.selectedResourceSlug);
  const selectResource = useStudioStore((state) => state.selectResource);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<ResourceFilterKey>('all');

  const resources = useMemo(() => getStudioDesignTemplates(BUNDLED_DESIGN_TEMPLATE_RECORDS), []);

  const counts = useMemo(
    () => ({
      all: resources.length,
      prototype: resources.filter((resource) => resource.artifactKind === 'prototype').length,
      deck: resources.filter((resource) => resource.artifactKind === 'deck').length,
      document: resources.filter((resource) => resource.artifactKind === 'document').length,
      'live-artifact': resources.filter((resource) => resource.artifactKind === 'live-artifact')
        .length,
    }),
    [resources],
  );

  const filtered = useMemo(
    () =>
      resources
        .filter((resource) => matchesSearch(resource, search))
        .filter((resource) => matchesFilter(resource, filter)),
    [resources, search, filter],
  );

  const bundled = filtered.filter((resource) => resource.source === 'bundled');
  const yours = filtered.filter((resource) => resource.source === 'user');

  useEffect(() => {
    if (selectedSlug || resources.length === 0) return;
    selectResource(resources[0].slug);
  }, [resources, selectResource, selectedSlug]);

  const selected = useMemo(
    () => resources.find((resource) => resource.slug === selectedSlug) ?? null,
    [resources, selectedSlug],
  );

  return (
    <div className="h-full min-h-0" style={{ display: 'grid', gridTemplateColumns: '280px 1fr' }}>
      <div
        className="flex min-h-0 flex-col border-r border-orion-border-subtle bg-orion-bg-secondary"
        data-testid="resources-manager"
      >
        <div className="px-5 pt-5">
          <StudioTabBar />
        </div>

        <div className="flex items-center px-5 pb-2.5 pt-1">
          <span className="text-[11px] tabular-nums text-orion-fg-subtle">
            {resources.length} resources
          </span>
        </div>

        <div className="mx-5 mb-2 flex items-center gap-2 rounded-6 border border-orion-border-subtle bg-orion-bg-tertiary px-3 py-2">
          <Search className="h-3.5 w-3.5 shrink-0 text-orion-fg-faint" strokeWidth={1.5} />
          <input
            type="text"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search resources…"
            className="flex-1 bg-transparent text-[12px] text-orion-fg outline-none placeholder:text-orion-fg-faint"
          />
        </div>

        <div className="flex flex-wrap gap-1.5 px-5 pb-2.5">
          {RESOURCE_FILTERS.map(({ key, label }) => {
            const active = filter === key;
            return (
              <button
                key={key}
                type="button"
                data-testid={`resource-filter-${key}`}
                onClick={() => setFilter(key)}
                className={cn(
                  'rounded-pill border px-2.5 py-1 text-[10.5px] transition-colors',
                  active
                    ? 'border-orion-border bg-orion-bg-tertiary text-orion-fg'
                    : 'border-transparent text-orion-fg-subtle hover:text-orion-fg-muted',
                )}
              >
                {label}
                <span
                  className={cn(
                    'ml-1.5 text-[9.5px] tabular-nums',
                    active ? 'text-orion-gold' : 'text-orion-fg-faint',
                  )}
                >
                  {counts[key]}
                </span>
              </button>
            );
          })}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-4">
          {yours.length > 0 && (
            <section data-testid="section-user-resources">
              <GroupHeader title="Your resources" count={yours.length} />
              {yours.map((resource) => (
                <ResourceRow
                  key={resource.slug}
                  resource={resource}
                  active={resource.slug === selectedSlug}
                  onSelect={() => selectResource(resource.slug)}
                />
              ))}
            </section>
          )}
          {bundled.length > 0 && (
            <section data-testid="section-bundled-resources">
              <GroupHeader title="Built-in resources" count={bundled.length} />
              {bundled.map((resource) => (
                <ResourceRow
                  key={resource.slug}
                  resource={resource}
                  active={resource.slug === selectedSlug}
                  onSelect={() => selectResource(resource.slug)}
                />
              ))}
            </section>
          )}
          {filtered.length === 0 && (
            <p className="px-3 pt-6 text-[11.5px] text-orion-fg-subtle">
              No resources match “{search.trim()}”.
            </p>
          )}
        </div>
      </div>

      <DesignTemplateWorkspace template={selected} />
    </div>
  );
}
