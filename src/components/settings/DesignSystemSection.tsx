'use client';

/**
 * DesignSystemSection — visual picker for the active design system.
 *
 * Renders each available system (bundled + vault, vault-over-bundle) as a CARD
 * with a real brand specimen — the system's own bg/surface/accent/fg swatches
 * and display font (parsed from its tokens.css) — so you can SEE what selecting
 * it produces. Selecting writes the choice; the sidecar injects that system's
 * DESIGN.md + tokens into every artifact-generation prompt.
 *
 * Scope:
 *   - no `projectDir`  → edits the per-vault default ("house style").
 *   - with `projectDir` → edits THAT project's override; the first card clears
 *     it back to the vault house style.
 *
 * Chrome uses orion-* tokens (no raw Tailwind colors). The SWATCHES intentionally
 * use the brand's literal hex values via inline styles — that is the preview.
 */

import { useCallback, useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import { Button } from '@/components/ui';
import {
  listDesignSystems,
  getDesignSystemDefault,
  setDesignSystemDefault,
  getProjectDesignSystem,
  setProjectDesignSystem,
  listPendingDesignSystems,
  acceptDesignSystem,
  rejectDesignSystem,
  type DesignSystemSummary,
  type PendingDesignSystem,
} from '@/lib/ipc/design-systems';

/**
 * @param projectDir - when provided, the picker edits THIS project's override
 *   and the first card clears it back to the vault house style. When omitted,
 *   it edits the per-vault default.
 */
export function DesignSystemSection({ projectDir }: { projectDir?: string } = {}) {
  const [systems, setSystems] = useState<DesignSystemSummary[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState('');
  // Bumped after a pending candidate is accepted so the picker re-fetches and
  // the newly-promoted system appears.
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // Fetch the available-systems list first. Its failure is the only one
        // that should blank the picker (the `error` branch below).
        const list = await listDesignSystems();
        if (cancelled) return;
        setSystems(list ?? []);
        // The saved-selection read is best-effort: a corrupt
        // <projectDir>/.orion/design-system.json (or vault default file) must not
        // discard the working list. Leave `active` null so the user can re-pick,
        // which overwrites the bad file (self-healing via handleSelect).
        try {
          const def = projectDir
            ? await getProjectDesignSystem(projectDir)
            : await getDesignSystemDefault();
          if (!cancelled) setActive(def);
        } catch {
          /* ignore — picker stays usable; selection just reads as unset */
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectDir, reloadKey]);

  const handleSelect = async (slug: string | null) => {
    if (saving || slug === active) return;
    const prev = active;
    setActive(slug); // optimistic
    setSaving(true);
    try {
      await (projectDir ? setProjectDesignSystem(projectDir, slug) : setDesignSystemDefault(slug));
    } catch (e) {
      setActive(prev); // revert on failure
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <p className="text-sm text-orion-fg-muted">Loading design systems…</p>;
  }

  if (error) {
    return (
      <div className="bg-orion-error/10 border border-orion-error/30 px-4 py-3">
        <p className="text-sm text-orion-error">Couldn’t load design systems: {error}</p>
      </div>
    );
  }

  // Filter (name + category) then group by category for a browsable picker.
  const q = query.trim().toLowerCase();
  const filtered = q
    ? systems.filter(
        (s) => s.name.toLowerCase().includes(q) || (s.category ?? '').toLowerCase().includes(q),
      )
    : systems;

  const groupMap = new Map<string, DesignSystemSummary[]>();
  for (const s of filtered) {
    const cat = s.category ?? 'Other';
    const arr = groupMap.get(cat);
    if (arr) arr.push(s);
    else groupMap.set(cat, [s]);
  }
  for (const arr of groupMap.values()) arr.sort((a, b) => a.name.localeCompare(b.name));
  // 'Other' (uncategorized) sinks to the bottom; the rest are alphabetical.
  const groups = Array.from(groupMap.entries()).sort((a, b) => {
    if (a[0] === 'Other') return 1;
    if (b[0] === 'Other') return -1;
    return a[0].localeCompare(b[0]);
  });

  return (
    <div className="max-w-3xl">
      {/* D.4 review seam — staged imports await the user's accept/reject before
          they shape any artifact. Vault-scoped (the import writes to the vault),
          so only shown on the house-style page, not the per-project override. */}
      {!projectDir ? <PendingReviewSection onPromoted={() => setReloadKey((k) => k + 1)} /> : null}

      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search design systems…"
        aria-label="Search design systems"
        className="mb-4 w-full rounded-card border border-orion-border bg-orion-bg-tertiary px-3 py-2 text-sm text-orion-fg outline-hidden transition-colors placeholder:text-orion-fg-subtle focus:border-orion-gold/60"
      />

      <div role="radiogroup" aria-label="Design system">
        {/* None / inherit card — always first, ungrouped. */}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
          <NoneCard
            isActive={active === null}
            disabled={saving}
            onSelect={() => handleSelect(null)}
            label={projectDir ? 'Use house style' : 'No house style'}
            sub={projectDir ? 'Inherit the vault default' : 'No enforced brand'}
          />
        </div>

        {groups.map(([cat, list]) => (
          <div key={cat} className="mt-6">
            <div className="mb-2 flex items-baseline gap-2">
              <span className="small-caps text-xs font-semibold uppercase tracking-wider text-orion-fg-faint">
                {cat}
              </span>
              <span className="text-xs text-orion-fg-subtle">{list.length}</span>
            </div>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
              {list.map((s) => (
                <SystemCard
                  key={s.slug}
                  system={s}
                  isActive={active === s.slug}
                  disabled={saving}
                  onSelect={() => handleSelect(s.slug)}
                />
              ))}
            </div>
          </div>
        ))}

        {q && filtered.length === 0 ? (
          <p className="mt-4 text-sm text-orion-fg-muted">No design systems match “{query}”.</p>
        ) : null}
      </div>

      <p className="mt-4 text-xs text-orion-fg-subtle">
        {systems.length > 0
          ? `${systems.length} design system${systems.length === 1 ? '' : 's'} available. The selected brand’s colors, type, and components shape every artifact Orion generates.`
          : 'No design systems available yet. Add your own under the vault’s .orion/design-systems/ folder (each needs a DESIGN.md), or reinstall to restore the bundled set.'}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------

function SystemCard({
  system,
  isActive,
  disabled,
  onSelect,
}: {
  system: DesignSystemSummary;
  isActive: boolean;
  disabled: boolean;
  onSelect: () => void;
}) {
  const p = system.preview ?? ({} as DesignSystemSummary['preview']);
  const bg = p.bg ?? '#2a2a2a';
  const fg = p.fg ?? '#e8e6e3';
  const surface = p.surface ?? bg;
  const accent = p.accent ?? '#d4af37';
  const border = p.border ?? 'rgba(255,255,255,0.12)';

  return (
    <button
      type="button"
      role="radio"
      aria-checked={isActive}
      aria-label={system.name}
      disabled={disabled}
      onClick={onSelect}
      className={[
        'group overflow-hidden rounded-card border text-left transition-colors disabled:opacity-60',
        isActive ? 'border-orion-gold' : 'border-orion-border hover:border-orion-fg-faint',
      ].join(' ')}
    >
      {/* Brand specimen — rendered in the system's OWN colors + display font. */}
      <div
        className="relative flex h-[72px] flex-col justify-center gap-2 px-3"
        style={{ background: bg, borderBottom: `1px solid ${border}` }}
      >
        <span
          className="text-[20px] leading-none"
          style={{ color: fg, fontFamily: p.fontDisplay ?? undefined }}
        >
          Aa
        </span>
        <div className="flex items-center gap-1.5">
          <span className="h-3 w-7" style={{ background: accent }} />
          <span
            className="h-3 w-3"
            style={{ background: surface, border: `1px solid ${border}` }}
          />
          <span className="h-3 w-3" style={{ background: fg }} />
        </div>
        {isActive ? (
          <span
            className="absolute right-2 top-2 flex h-5 w-5 items-center justify-center rounded-dot"
            style={{ background: accent }}
          >
            <Check className="h-3 w-3" style={{ color: bg }} />
          </span>
        ) : null}
      </div>
      {/* Label */}
      <div className="flex items-center gap-2 bg-orion-surface px-3 py-2">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm text-orion-fg">{system.name}</span>
          {system.category ? (
            <span className="block truncate text-xs text-orion-fg-muted">{system.category}</span>
          ) : null}
        </span>
        {system.source === 'user' ? (
          <span className="shrink-0 rounded-pill bg-orion-bg-tertiary px-2 py-0.5 text-xs text-orion-fg-muted">
            Custom
          </span>
        ) : null}
      </div>
    </button>
  );
}

function NoneCard({
  isActive,
  disabled,
  onSelect,
  label,
  sub,
}: {
  isActive: boolean;
  disabled: boolean;
  onSelect: () => void;
  label: string;
  sub: string;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={isActive}
      aria-label={label}
      disabled={disabled}
      onClick={onSelect}
      className={[
        'group overflow-hidden rounded-card border text-left transition-colors disabled:opacity-60',
        isActive ? 'border-orion-gold' : 'border-orion-border hover:border-orion-fg-faint',
      ].join(' ')}
    >
      <div className="relative flex h-[72px] items-center justify-center border-b border-orion-border bg-orion-bg-tertiary">
        <span className="text-sm text-orion-fg-faint">∅</span>
        {isActive ? (
          <span className="absolute right-2 top-2 flex h-5 w-5 items-center justify-center rounded-dot bg-orion-gold">
            <Check className="h-3 w-3 text-[#1A1A1A]" />
          </span>
        ) : null}
      </div>
      <div className="bg-orion-surface px-3 py-2">
        <span className="block truncate text-sm text-orion-fg">{label}</span>
        <span className="block truncate text-xs text-orion-fg-muted">{sub}</span>
      </div>
    </button>
  );
}

// ---------------------------------------------------------------------------
// D.4 — review-gated authoring seam. Staged imports (.pending/) await the
// user's accept/reject; the import PROPOSES, the user PROMOTES. One gold action
// (Accept) per row, provenance + self-check shown (AI-with-you).

function PendingReviewSection({ onPromoted }: { onPromoted: () => void }) {
  const [pending, setPending] = useState<PendingDesignSystem[]>([]);

  const reload = useCallback(async () => {
    try {
      setPending((await listPendingDesignSystems()) ?? []);
    } catch {
      // best-effort — a pending-list failure must never blank the picker
      setPending([]);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  if (pending.length === 0) return null;

  return (
    <section className="mb-6" aria-label="Pending design-system imports">
      <div className="mb-1 flex items-baseline gap-2">
        <span className="small-caps text-xs font-semibold uppercase tracking-wider text-orion-gold">
          Pending review
        </span>
        <span className="text-xs text-orion-fg-subtle">{pending.length}</span>
      </div>
      <p className="mb-3 text-xs text-orion-fg-muted">
        Imported brands are staged here. Nothing shapes your artifacts until you accept.
      </p>
      <div className="flex flex-col gap-2">
        {pending.map((c) => (
          <PendingCard
            key={c.slug}
            candidate={c}
            onAccepted={async () => {
              await reload();
              onPromoted();
            }}
            onRejected={reload}
          />
        ))}
      </div>
    </section>
  );
}

function PendingCard({
  candidate,
  onAccepted,
  onRejected,
}: {
  candidate: PendingDesignSystem;
  onAccepted: () => Promise<void>;
  onRejected: () => Promise<void>;
}) {
  const c = candidate;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsForce, setNeedsForce] = useState(false);

  const p = c.preview ?? ({} as PendingDesignSystem['preview']);
  const bg = p.bg ?? '#2a2a2a';
  const fg = p.fg ?? '#e8e6e3';
  const surface = p.surface ?? bg;
  const accent = p.accent ?? '#d4af37';
  const border = p.border ?? 'rgba(255,255,255,0.12)';

  const sourceLabel = c.source?.origin ?? c.source?.type ?? null;
  const provenance = [
    sourceLabel ? `from ${sourceLabel}` : null,
    c.grade ? `capture ${c.grade}${typeof c.score === 'number' ? ` (${c.score})` : ''}` : null,
    c.selfCheckOk
      ? 'self-check ✓'
      : `${c.selfCheckErrorCount} issue${c.selfCheckErrorCount === 1 ? '' : 's'}`,
  ]
    .filter(Boolean)
    .join(' · ');

  const accept = async (force: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await acceptDesignSystem(c.slug, force);
      await onAccepted(); // card unmounts as the slug leaves the pending list
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      if (/already exists/i.test(msg)) setNeedsForce(true);
      setBusy(false);
    }
  };

  const reject = async () => {
    setBusy(true);
    setError(null);
    try {
      await rejectDesignSystem(c.slug);
      await onRejected();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <div className="flex items-center gap-3 rounded-card border border-orion-border bg-orion-surface p-2">
      {/* Brand specimen — the candidate's own colors + display font. */}
      <div
        className="flex h-12 w-16 shrink-0 flex-col justify-center gap-1 rounded-2 px-2"
        style={{ background: bg, border: `1px solid ${border}` }}
      >
        <span
          className="text-sm leading-none"
          style={{ color: fg, fontFamily: p.fontDisplay ?? undefined }}
        >
          Aa
        </span>
        <div className="flex items-center gap-1">
          <span className="h-2 w-4" style={{ background: accent }} />
          <span
            className="h-2 w-2"
            style={{ background: surface, border: `1px solid ${border}` }}
          />
        </div>
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-sm text-orion-fg">{c.name}</span>
          {c.category ? (
            <span className="shrink-0 rounded-pill bg-orion-bg-tertiary px-2 py-0.5 text-xs text-orion-fg-muted">
              {c.category}
            </span>
          ) : null}
        </div>
        <p className="mt-0.5 truncate text-xs text-orion-fg-muted">{provenance}</p>
        {error ? <p className="mt-0.5 text-xs text-orion-error">{error}</p> : null}
      </div>

      {/* One gold action (Accept / Replace); Reject is a quiet text button. */}
      <div className="flex shrink-0 items-center gap-1.5">
        <Button variant="tertiary" size="sm" disabled={busy} onClick={reject}>
          Reject
        </Button>
        {needsForce ? (
          <Button variant="default" size="sm" disabled={busy} onClick={() => accept(true)}>
            Replace
          </Button>
        ) : (
          <Button variant="default" size="sm" disabled={busy} onClick={() => accept(false)}>
            Accept
          </Button>
        )}
      </div>
    </div>
  );
}
