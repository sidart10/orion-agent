'use client';

/**
 * Browse-surface secondary blocks (the coming-soon grid + the honest
 * empty/forward state). Kept out of the main grid components so the catalog
 * sections stay focused on real data.
 *
 * @module components/marketplace/BrowseExtras
 */

interface ComingSoonItem {
  name: string;
  desc: string;
}

/**
 * "Coming soon" verticals — muted, dashed cards, NO install. These are honest
 * forward-signals (verticals Orion is curating next), not fabricated catalog
 * entries. Names/copy are roadmap labels, not claimed installable plugins.
 */
const COMING_SOON: ComingSoonItem[] = [
  { name: 'Marketing & Growth', desc: 'Campaign planning, copy drafting, and channel briefs.' },
  { name: 'Finance & Investing', desc: 'Statement summaries, watchlists, and decision logs.' },
  { name: 'Recruiting & People', desc: 'Candidate triage, interview prep, and scorecards.' },
];

export function ComingSoonSection() {
  return (
    <section className="mb-4">
      <div className="text-[10px] font-semibold uppercase tracking-luxury text-orion-fg-muted mb-1">
        Coming soon
      </div>
      <p className="text-[12px] text-orion-fg-subtle leading-relaxed mb-4 max-w-[640px]">
        Verticals we&apos;re curating next. No install yet.
      </p>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
        {COMING_SOON.map((item) => (
          <div
            key={item.name}
            className="rounded-10 bg-orion-bg-secondary border border-dashed border-orion-border px-5 py-4 flex flex-col gap-1.5"
          >
            <div className="font-serif text-base text-orion-fg-muted leading-tight">
              {item.name}
            </div>
            <p className="text-[11.5px] text-orion-fg-faint leading-relaxed">{item.desc}</p>
            <div className="mt-1 text-[9px] font-semibold uppercase tracking-luxury text-orion-fg-faint">
              Coming soon
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

interface BrowseEmptyStateProps {
  /** True when the empty result is due to an active search query. */
  searching: boolean;
  query?: string;
}

/**
 * Honest empty/forward state for the curated catalog.
 *
 * Empty state for a filtered-out or not-yet-loaded catalog. Browse must NOT
 * fabricate installable entries.
 */
export function BrowseEmptyState({ searching, query }: BrowseEmptyStateProps) {
  if (searching) {
    return (
      <div className="py-12 text-center">
        <p className="text-[13px] text-orion-fg-muted">No plugins match &apos;{query}&apos; yet.</p>
      </div>
    );
  }

  return (
    <section className="mb-10" data-testid="browse-empty-state">
      <div className="text-[10px] font-semibold uppercase tracking-luxury text-orion-fg-muted mb-1">
        Curated by Orion
      </div>
      <div className="rounded-10 bg-orion-bg-secondary border border-orion-border px-6 py-8 text-center">
        <p className="font-serif text-lg text-orion-fg mb-2">No curated plugins yet</p>
        <p className="text-[12.5px] text-orion-fg-muted leading-relaxed max-w-[440px] mx-auto">
          The curated catalog is being assembled. In the meantime, install any plugin straight from
          GitHub using <span className="text-orion-fg-muted font-medium">Bring your own</span> above
          — Orion pins the exact commit and shows you what it accesses first.
        </p>
      </div>
    </section>
  );
}
