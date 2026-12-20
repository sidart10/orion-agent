/**
 * HooksTab — the Studio Hooks surface (studio-hooks pattern): a narrow 280px
 * list of hooks grouped by EVENT (humanized labels) on the left, and the
 * selected hook opens INLINE on the right as a read-only workspace (curated
 * explanation · registration · script source). Mirrors SkillsTab/ToolsTab.
 *
 * Data: the build-time generated hooks catalog (`hookCatalog.ts` ←
 * `scripts/generate-hooks-catalog.mjs` ← prompts/settings.json + sidecar hook
 * scripts) — browser-safe, synchronous, version-locked with the app build.
 *
 * Grounded scope (deliberate mockup deviations, same discipline as Tools):
 *   - No enable/disable toggles or Enabled/Disabled filters — no per-user
 *     hook-disable mechanism exists in the runtime.
 *   - No Global/Per-agent scope filter — hooks have no per-agent scope today.
 *   - No telemetry (last fired / runs today) — no data source; not faked.
 *   - No "+ New hook" affordance — hooks are configured by the developer in
 *     prompts/settings.json + sidecar hook scripts (infra-only), not created
 *     from the Studio UI. This tab is a read-only catalog viewer.
 */

"use client";

import { useEffect, useMemo, useState } from "react";
import { Search } from "lucide-react";
import { useStudioStore } from "@/stores/studioStore";
import {
  HOOKS_CATALOG,
  allHooks,
  findHook,
  type HookWithEvent,
} from "@/lib/studio/hookCatalog";
import { StudioTabBar } from "./StudioTabBar";
import { HookRow } from "./HookRow";
import { HookWorkspace } from "./HookWorkspace";

function matchesSearch(item: HookWithEvent, q: string): boolean {
  if (!q) return true;
  const t = q.toLowerCase();
  return (
    item.hook.name.toLowerCase().includes(t) ||
    item.hook.slug.toLowerCase().includes(t) ||
    item.hook.description.toLowerCase().includes(t) ||
    item.event.label.toLowerCase().includes(t) ||
    (item.matcher ?? "").toLowerCase().includes(t)
  );
}

function EventHeader({ label, count }: { label: string; count: number }) {
  return (
    <div className="flex items-center gap-2.5 px-3 pb-1.5 pt-4">
      <span className="text-[9px] font-semibold uppercase tracking-[0.1em] text-orion-fg-faint">
        {label}
      </span>
      <span className="text-[10px] tabular-nums text-orion-fg-subtle">{count}</span>
      <span className="h-px flex-1 bg-orion-border-subtle" />
    </div>
  );
}

export function HooksTab() {
  const selectedId = useStudioStore((s) => s.selectedHookId);
  const selectHook = useStudioStore((s) => s.selectHook);
  const [search, setSearch] = useState("");

  const flat = useMemo(() => allHooks(), []);
  const filtered = useMemo(
    () => flat.filter((h) => matchesSearch(h, search.trim())),
    [flat, search],
  );

  // Preserve event-grouped render order from the filtered flat list.
  const grouped = useMemo(() => {
    const byEvent = new Map<string, { label: string; items: HookWithEvent[] }>();
    for (const item of filtered) {
      const g = byEvent.get(item.event.event) ?? {
        label: item.event.label,
        items: [],
      };
      g.items.push(item);
      byEvent.set(item.event.event, g);
    }
    return [...byEvent.values()];
  }, [filtered]);

  // Default selection → first hook so the workspace is never empty.
  useEffect(() => {
    if (selectedId || flat.length === 0) return;
    selectHook(flat[0].hook.id);
  }, [selectedId, flat, selectHook]);

  const selected = useMemo(() => findHook(selectedId), [selectedId]);

  const totals = HOOKS_CATALOG._meta.totals;

  return (
    <div
      className="h-full min-h-0"
      style={{ display: "grid", gridTemplateColumns: "280px 1fr" }}
    >
      {/* ── Left: event-grouped hook list ── */}
      <div
        className="flex min-h-0 flex-col border-r border-orion-border-subtle bg-orion-bg-secondary"
        data-testid="hooks-manager"
      >
        <div className="px-5 pt-5">
          <StudioTabBar />
        </div>

        {/* Header row: catalog count (hooks are developer-configured, not created here) */}
        <div className="flex items-center gap-2 px-5 pb-2.5 pt-1">
          <span className="min-w-0 truncate text-[11px] tabular-nums text-orion-fg-subtle">
            {totals.hooks} hooks · {totals.events} events wired
          </span>
        </div>

        {/* Search */}
        <div className="mx-5 mb-2 flex items-center gap-2 rounded-6 border border-orion-border-subtle bg-orion-bg-tertiary px-3 py-2">
          <Search className="h-3.5 w-3.5 shrink-0 text-orion-fg-faint" strokeWidth={1.5} />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search hooks…"
            className="flex-1 bg-transparent text-[12px] text-orion-fg outline-none placeholder:text-orion-fg-faint"
          />
        </div>

        {/* List */}
        <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-4">
          {grouped.map((g) => (
            <section key={g.label} data-testid={`hooks-event-${g.label}`}>
              <EventHeader label={g.label} count={g.items.length} />
              {g.items.map((item) => (
                <HookRow
                  key={item.hook.id}
                  item={item}
                  active={item.hook.id === selectedId}
                  onSelect={() => selectHook(item.hook.id)}
                />
              ))}
            </section>
          ))}

          {grouped.length === 0 && (
            <p className="px-3 pt-6 text-[11.5px] text-orion-fg-subtle">
              No hooks match &ldquo;{search.trim()}&rdquo;.
            </p>
          )}

          {/* Unwired events (real, from the catalog) */}
          {!search.trim() && HOOKS_CATALOG.unwired.length > 0 && (
            <>
              <EventHeader
                label="Unwired events"
                count={HOOKS_CATALOG.unwired.length}
              />
              <p className="px-3 pb-2 text-[11.5px] leading-relaxed text-orion-fg-subtle">
                {HOOKS_CATALOG.unwired.map((u) => u.label).join(" · ")} have no
                hooks yet. Ask Orion to wire one up.
              </p>
            </>
          )}
        </div>
      </div>

      {/* ── Right: inline workspace ── */}
      <HookWorkspace item={selected} />
    </div>
  );
}
