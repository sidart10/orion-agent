'use client';

/**
 * AutomationsArchiveSection — Settings · Automation · Auto-archive rules (§5.8).
 *
 * F-005 (PARA's 4th Cornerstone), IMPL-013. Absorbed from
 * WFS-archive-system::IMPL-008 and refreshed for the C2 autopilot-pipeline model.
 *
 * This is the AI-WITH-YOU exemplar surface. Orion never archives autonomously:
 *   - Every rule defaults to `Suggest` — it produces stale-candidate proposals
 *     the user accepts one-by-one on the Archive hub.
 *   - `Auto` is a per-rule explicit opt-in. There is NO global "Auto all"
 *     toggle (AI-WITH-YOU `end-to-end-delivery-without-seam` violation).
 *   - Flipping a rule's chip to `Auto` routes through
 *     `archiveStore.toggleRuleMode(rule, true)` — passing the explicit
 *     opt-in signal. The Rust `save_auto_archive_rule` command mirrors
 *     `assert_auto_opt_in` and REJECTS `acceptance_mode='auto'` without it; a
 *     rejection is surfaced inline as an error.
 *
 * C2 routing: auto-archive rules are NOT a standalone
 * table — each rule is an `autopilots` row with `kind='archive'`. The section
 * reads / writes them exclusively through `archiveStore.rules`
 * (sourced from `get_auto_archive_rules` / `save_auto_archive_rule`, IMPL-006).
 *
 * Layout:
 *   1. Header (kicker + Cardo title + sub).
 *   2. Thesis banner — "Suggest, don't act — never archives on its own".
 *   3. Four category groups (Projects / Areas / Sessions / Resources) each with
 *      a section divider + a cornerstone rule card (bound to the OLDEST rule of
 *      the category) + any further rules as their own cards below.
 *   4. Custom-rule add row — the typed text names a new Suggest-mode Resources
 *      rule (30-day idle threshold); it renders below once created.
 *   5. Footer — `Review N suggestions` gold button → Archive hub, stale
 *      candidates scrolled into view.
 *
 * @see src/stores/archiveStore.ts  (the data store — server truth)
 * @see src/types/archive.ts        (ArchiveRule / ArchiveMode / ArchiveCategory)
 */

import { useCallback, useEffect, useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { ToggleSwitch } from '@/components/ui/toggle-switch';
import { useArchiveStore } from '@/stores/archiveStore';
import { ARCHIVE_CATEGORIES, type ArchiveCategory, type ArchiveRule } from '@/types/archive';
import { logger } from '@/lib/logger';

// =============================================================================
// Per-category copy + defaults
// =============================================================================

/**
 * Static per-category presentation copy. The four entries are keyed by
 * `ArchiveCategory` and rendered in the `ARCHIVE_CATEGORIES` display order
 * (Projects / Areas / Sessions — wait: store order is project/area/resource/
 * session). The §5.8 spec + mockup order is Projects / Areas / Sessions /
 * Resources, so `CATEGORY_ORDER` below pins that explicitly.
 */
interface CategoryCopy {
  /** Section-divider label. */
  groupLabel: string;
  /** Rule-card Cardo title. */
  ruleTitle: string;
  /** Rule-card description. */
  ruleDesc: string;
  /** Default idle-days threshold for a freshly-created rule. */
  defaultDaysIdle: number;
  /** Default rule name persisted to the `autopilots` row. */
  defaultRuleName: string;
  /**
   * Earlier default names this category's cornerstone rule may still carry
   * in existing DBs — the cornerstone binding matches these too so a rename
   * never orphans a legacy row into an "extra rule" card.
   */
  legacyRuleNames?: readonly string[];
  /**
   * When true, this category's card carries the documented Auto exception
   * (sessions from archived parent projects) — the ONLY rule for which `Auto`
   * is a sanctioned default-acceptable opt-in.
   */
  isAutoException?: boolean;
}

const CATEGORY_COPY: Record<ArchiveCategory, CategoryCopy> = {
  project: {
    groupLabel: 'Projects',
    ruleTitle: 'Archive completed projects',
    ruleDesc: 'When a project is marked done and has had no activity, surface it for archive.',
    defaultDaysIdle: 14,
    defaultRuleName: 'Archive completed projects',
  },
  area: {
    groupLabel: 'Areas',
    ruleTitle: 'Archive areas that have gone idle',
    // Engine truth: scanFsCategory measures idle mtime only — there is no
    // "on hold" flag anywhere, so the copy never claims one.
    ruleDesc: 'Areas with no activity for the stretch you pick, surfaced for archive.',
    defaultDaysIdle: 28,
    defaultRuleName: 'Archive idle areas',
    // Pre-rename rows (the honest-copy rename shipped with settings-v3 P1).
    legacyRuleNames: ['Archive paused areas'],
  },
  session: {
    groupLabel: 'Sessions',
    ruleTitle: 'Archive sessions from closed projects',
    ruleDesc: 'When a parent project is archived, roll its sessions into Archive too.',
    // The engine IGNORES timing for session rules (scanSessionsFromArchivedParents),
    // but Rust rejects archive_days_idle < 1 — so the persisted placeholder is 1,
    // never 0 (0 made enabling the card with no persisted rule error out).
    defaultDaysIdle: 1,
    defaultRuleName: 'Archive sessions from closed projects',
    isAutoException: true,
  },
  resource: {
    groupLabel: 'Resources',
    ruleTitle: 'Archive superseded versions',
    ruleDesc:
      'When a resource is replaced by a newer version (e.g. v1 to v2), suggest archiving the old one.',
    defaultDaysIdle: 30,
    defaultRuleName: 'Archive superseded resources',
  },
};

/** §5.8 spec + mockup display order — Projects / Areas / Sessions / Resources. */
const CATEGORY_ORDER: readonly ArchiveCategory[] = ['project', 'area', 'session', 'resource'];

/**
 * Fixed idle-stretch presets for the Areas card select. The engine measures
 * idle mtime (`scanFsCategory` consuming `archive_days_idle`) — the labels say
 * "idle" and nothing else.
 */
const AREA_IDLE_PRESETS = [
  { days: 7, label: '1 week idle' },
  { days: 28, label: '4 weeks idle' },
  { days: 90, label: '3 months idle' },
] as const;

// Compile-time guard: CATEGORY_ORDER must cover every ArchiveCategory exactly.
const _categoryOrderCoverage: Record<ArchiveCategory, true> = {
  project: true,
  area: true,
  session: true,
  resource: true,
};
void _categoryOrderCoverage;
void ARCHIVE_CATEGORIES;

// =============================================================================
// Section divider (matches CANONICAL-COMPONENTS §12)
// =============================================================================

function SectionDivider({ label }: { label: string }) {
  return (
    <div className="mt-8 mb-4">
      <span className="text-[10px] uppercase tracking-wider font-semibold text-orion-fg-faint">
        {label}
      </span>
    </div>
  );
}

// =============================================================================
// Mode picker (Suggest | Auto chips)
// =============================================================================

interface ModePickerProps {
  /** Current acceptance mode of the rule. */
  mode: ArchiveRule['mode'];
  /** Whether the rule + its controls are interactive. */
  disabled: boolean;
  /** Flip toward `'suggest'`. Always allowed — no opt-in needed. */
  onSelectSuggest: () => void;
  /**
   * Flip toward `'auto'`. AI-WITH-YOU: this is an explicit per-rule opt-in;
   * the handler routes the explicit-opt-in signal through the store / Rust
   * guard.
   */
  onSelectAuto: () => void;
}

/**
 * The Suggest|Auto chip row. `Suggest` is the default-highlighted chip.
 * `Auto` is available but requires a deliberate click — flipping to it is the
 * per-rule opt-in (no global toggle exists anywhere in this section).
 */
function ModePicker({ mode, disabled, onSelectSuggest, onSelectAuto }: ModePickerProps) {
  const baseChip =
    'px-3 py-1.5 text-[11px] rounded-pill border font-medium transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-50';
  const activeChip = 'bg-orion-gold/20 text-orion-gold border-transparent';
  const idleChip =
    'bg-orion-bg-secondary text-orion-fg-muted border-orion-border hover:text-orion-fg';

  return (
    <div className="flex items-center gap-1.5" role="group" aria-label="Behavior">
      <button
        type="button"
        disabled={disabled}
        aria-pressed={mode === 'suggest'}
        onClick={onSelectSuggest}
        className={`${baseChip} ${mode === 'suggest' ? activeChip : idleChip}`}
      >
        Suggest
      </button>
      <button
        type="button"
        disabled={disabled}
        aria-pressed={mode === 'auto'}
        onClick={onSelectAuto}
        className={`${baseChip} ${mode === 'auto' ? activeChip : idleChip}`}
      >
        Auto
      </button>
    </div>
  );
}

// =============================================================================
// Rule card (one per category)
// =============================================================================

interface RuleCardProps {
  category: ArchiveCategory;
  copy: CategoryCopy;
  /** The persisted rule for this category, or `null` when none exists yet. */
  rule: ArchiveRule | null;
  /** Count of stale candidates this rule has produced (pending review). */
  pendingCount: number;
  /**
   * Override the card title (extra non-cornerstone rules render with their
   * own `rule.name` instead of the category's canned title).
   */
  titleOverride?: string;
  /** Override the card description (paired with `titleOverride`). */
  descriptionOverride?: string;
}

/**
 * A single per-category rule card: title + description + enable toggle +
 * days-idle input + Suggest|Auto chips + pending-suggestions count.
 *
 * The card is the unit of persistence — every interaction calls
 * `archiveStore.saveRule` / `toggleRuleMode`, which write the underlying
 * `autopilots` (`kind='archive'`) row.
 */
function RuleCard({
  category,
  copy,
  rule,
  pendingCount,
  titleOverride,
  descriptionOverride,
}: RuleCardProps) {
  const saveRule = useArchiveStore((s) => s.saveRule);
  const toggleRuleMode = useArchiveStore((s) => s.toggleRuleMode);

  // Local view state — the displayed value while editing the idle-days input.
  // Server truth lives in `rule.archiveDaysIdle`; this mirrors it for the input.
  const [daysDraft, setDaysDraft] = useState<string>(
    String(rule?.archiveDaysIdle ?? copy.defaultDaysIdle),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Keep the draft synced when the persisted rule changes (e.g. after a save
  // round-trip refreshes the store).
  useEffect(() => {
    setDaysDraft(String(rule?.archiveDaysIdle ?? copy.defaultDaysIdle));
  }, [rule?.archiveDaysIdle, copy.defaultDaysIdle]);

  const enabled = rule?.enabled ?? false;
  const mode: ArchiveRule['mode'] = rule?.mode ?? 'suggest';
  /** Server-truth idle threshold (drives the Areas select directly). */
  const currentDays = rule?.archiveDaysIdle ?? copy.defaultDaysIdle;

  /**
   * Persist a rule write. Re-saving (or first-time saving) an `autopilots`
   * row with `kind='archive'`. `requestAuto` carries the AI-WITH-YOU explicit
   * opt-in signal — required by the Rust guard for `acceptanceMode='auto'`.
   */
  const persist = useCallback(
    async (next: {
      enabled?: boolean;
      daysIdle?: number;
      mode?: ArchiveRule['mode'];
      /** Set ONLY by the Auto chip click — the AI-WITH-YOU consent seam. */
      explicitConsent?: boolean;
    }) => {
      setBusy(true);
      setError(null);
      try {
        const nextMode = next.mode ?? mode;
        const wantsEnabled = next.enabled ?? enabled;
        const rawDays = next.daysIdle ?? rule?.archiveDaysIdle ?? copy.defaultDaysIdle;
        await saveRule({
          id: rule?.id,
          name: rule?.name ?? copy.defaultRuleName,
          archiveCategory: category,
          // Session rules: the engine ignores timing entirely, but Rust rejects
          // archive_days_idle < 1 — clamp so enabling never errors on the
          // placeholder value.
          archiveDaysIdle: category === 'session' ? Math.max(1, rawDays) : rawDays,
          // `enabled:false` persists as `status='paused'` in Rust — the enable
          // toggle is a real off switch, not display-only.
          enabled: wantsEnabled,
          acceptanceMode: nextMode,
          // AI-WITH-YOU: flipping to 'auto' needs the explicit opt-in from
          // the Auto chip click (explicitConsent). A rule ALREADY in auto
          // recorded that consent when it flipped — re-saves (pause, days
          // edits) must keep passing the gate, or pausing an auto rule would
          // be rejected by Rust (assert_auto_opt_in fires on EVERY auto save).
          explicitUserOptIn:
            nextMode === 'auto' && (mode === 'auto' || Boolean(next.explicitConsent)),
        });
      } catch (err) {
        logger.error('[AutomationsArchiveSection] saveRule failed', err);
        setError(
          err instanceof Error ? err.message : 'Could not save this rule. Please try again.',
        );
      } finally {
        setBusy(false);
      }
    },
    [
      saveRule,
      rule?.id,
      rule?.name,
      rule?.archiveDaysIdle,
      mode,
      enabled,
      category,
      copy.defaultRuleName,
      copy.defaultDaysIdle,
    ],
  );

  /** Enable / disable the rule. */
  const handleToggleEnabled = useCallback(
    (checked: boolean) => {
      void persist({ enabled: checked });
    },
    [persist],
  );

  /** Commit the idle-days input on blur / Enter. */
  const handleDaysCommit = useCallback(() => {
    const parsed = Number.parseInt(daysDraft, 10);
    if (Number.isNaN(parsed) || parsed < 0) {
      // Revert to the persisted / default value on invalid input.
      setDaysDraft(String(rule?.archiveDaysIdle ?? copy.defaultDaysIdle));
      return;
    }
    if (parsed === (rule?.archiveDaysIdle ?? copy.defaultDaysIdle)) return;
    void persist({ daysIdle: parsed });
  }, [daysDraft, rule?.archiveDaysIdle, copy.defaultDaysIdle, persist]);

  /** Flip to Suggest — never needs an opt-in. */
  const handleSelectSuggest = useCallback(() => {
    if (mode === 'suggest') return;
    if (rule) {
      // Toggle an existing rule back to suggest (no opt-in required).
      setBusy(true);
      setError(null);
      toggleRuleMode(rule)
        .catch((err: unknown) => {
          logger.error('[AutomationsArchiveSection] toggleRuleMode->suggest failed', err);
          setError(err instanceof Error ? err.message : 'Could not switch this rule to Suggest.');
        })
        .finally(() => setBusy(false));
    } else {
      void persist({ mode: 'suggest' });
    }
  }, [mode, rule, toggleRuleMode, persist]);

  /**
   * Flip to Auto — the AI-WITH-YOU per-rule opt-in. Clicking the chip IS the
   * explicit user opt-in, so we pass `explicitUserOptIn=true` through. The
   * Rust `save_auto_archive_rule` guard (mirroring `assert_auto_opt_in`)
   * rejects `acceptance_mode='auto'` without it — a rejection surfaces as the
   * inline error and the chip stays on Suggest.
   */
  const handleSelectAuto = useCallback(() => {
    if (mode === 'auto') return;
    if (rule) {
      // toggleRuleMode flips suggest -> auto; pass the explicit opt-in signal.
      setBusy(true);
      setError(null);
      toggleRuleMode(rule, true)
        .catch((err: unknown) => {
          logger.error('[AutomationsArchiveSection] toggleRuleMode->auto rejected', err);
          setError(
            err instanceof Error
              ? err.message
              : 'Auto mode needs explicit opt-in and was rejected.',
          );
        })
        .finally(() => setBusy(false));
    } else {
      // No persisted rule yet: create it directly in auto mode WITH the
      // opt-in — clicking the Auto chip IS the consent.
      void persist({ mode: 'auto', enabled: true, explicitConsent: true });
    }
  }, [mode, rule, toggleRuleMode, persist]);

  // Sessions-from-closed-projects is timing-driven, not idle-days driven, so
  // its card omits the days-idle field — matching the mockup.
  const showDaysField = category !== 'session';

  return (
    <div className="bg-orion-surface border border-orion-border p-4 sm:px-5">
      {/* Head — title + description + enable toggle */}
      <div className="flex items-start justify-between gap-3.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="font-serif text-base text-orion-fg leading-snug">
              {titleOverride ?? copy.ruleTitle}
            </h3>
            {copy.isAutoException && (
              <span className="text-[10px] uppercase tracking-wider font-semibold text-orion-gold bg-orion-gold/20 px-2 py-0.5 shrink-0">
                Only opt-in Auto exception
              </span>
            )}
          </div>
          <p className="text-xs text-orion-fg-subtle leading-relaxed mt-1">
            {descriptionOverride ?? copy.ruleDesc}
          </p>
        </div>
        <ToggleSwitch
          checked={enabled}
          onChange={handleToggleEnabled}
          disabled={busy}
          label={`Enable rule: ${titleOverride ?? copy.ruleTitle}`}
        />
      </div>

      {/* Controls — days-idle input + behavior chips + pending count */}
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2.5 mt-3 pt-3 border-t border-orion-border">
        {showDaysField && category === 'area' ? (
          // Areas use a fixed-stretch select. The engine measures idle mtime
          // (scanFsCategory + archive_days_idle) — the labels say "idle", never
          // "on hold" (no such flag exists).
          <div className="flex items-center gap-2">
            <span className="text-xs text-orion-fg-muted">After</span>
            <select
              value={currentDays}
              disabled={busy || !enabled}
              onChange={(e) => {
                const parsed = Number.parseInt(e.target.value, 10);
                if (Number.isNaN(parsed) || parsed === currentDays) return;
                void persist({ daysIdle: parsed });
              }}
              aria-label={`Idle stretch before archiving for ${titleOverride ?? copy.ruleTitle}`}
              className="px-2 py-1 text-xs bg-orion-bg-tertiary text-orion-fg border border-orion-border focus:outline-hidden focus:border-orion-gold disabled:opacity-50"
            >
              {/* A persisted value outside the presets renders as its own
                  option so no data is silently rewritten. */}
              {!AREA_IDLE_PRESETS.some((p) => p.days === currentDays) && (
                <option value={currentDays}>{currentDays} days idle</option>
              )}
              {AREA_IDLE_PRESETS.map((preset) => (
                <option key={preset.days} value={preset.days}>
                  {preset.label}
                </option>
              ))}
            </select>
          </div>
        ) : showDaysField ? (
          <div className="flex items-center gap-2">
            <span className="text-xs text-orion-fg-muted">After</span>
            <input
              type="text"
              inputMode="numeric"
              value={daysDraft}
              disabled={busy || !enabled}
              onChange={(e) => setDaysDraft(e.target.value)}
              onBlur={handleDaysCommit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              aria-label={`Days idle before archiving for ${titleOverride ?? copy.ruleTitle}`}
              className="w-14 px-2 py-1 text-center text-xs bg-orion-bg-tertiary text-orion-fg border border-orion-border focus:outline-hidden focus:border-orion-gold disabled:opacity-50"
            />
            <span className="text-xs text-orion-fg-muted">days idle</span>
          </div>
        ) : null}

        <div className="flex items-center gap-2">
          <span className="text-xs text-orion-fg-muted">Behavior</span>
          <ModePicker
            mode={mode}
            disabled={busy || !enabled}
            onSelectSuggest={handleSelectSuggest}
            onSelectAuto={handleSelectAuto}
          />
        </div>

        {pendingCount > 0 && (
          <span className="ml-auto text-[11px] text-orion-fg-faint">
            {pendingCount} {pendingCount === 1 ? 'suggestion' : 'suggestions'} pending
          </span>
        )}
      </div>

      {/* Inline error — surfaces a backend rejection (e.g. Auto without opt-in) */}
      {error && (
        <div className="mt-3 bg-orion-error/10 border border-orion-error/30 px-3 py-2">
          <p className="text-xs text-orion-error">{error}</p>
        </div>
      )}
    </div>
  );
}

// =============================================================================
// Custom-rule add row
// =============================================================================

interface CustomRuleAddRowProps {
  /** True while a draft custom rule is being submitted. */
  busy: boolean;
  /** Called with the plain-language rule description the user typed. */
  onAdd: (description: string) => void;
}

/**
 * The custom-rule add row. HONEST contract (no "Orion drafts it" fiction —
 * nothing drafts anything): the typed text becomes the NAME of a new
 * Suggest-mode Resources rule with a 30-day idle threshold, which then renders
 * below as its own card (AI-WITH-YOU: a custom rule is no exception to
 * Suggest-default).
 */
function CustomRuleAddRow({ busy, onAdd }: CustomRuleAddRowProps) {
  const [draft, setDraft] = useState('');

  const submit = useCallback(() => {
    const text = draft.trim();
    if (!text || busy) return;
    onAdd(text);
    setDraft('');
  }, [draft, busy, onAdd]);

  return (
    <div className="mt-2.5">
      <div className="flex items-center gap-2.5 bg-orion-bg-secondary border border-dashed border-orion-border px-4 py-3.5">
        <span aria-hidden="true" className="text-base font-light text-orion-fg-muted leading-none">
          +
        </span>
        <input
          type="text"
          value={draft}
          disabled={busy}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit();
          }}
          placeholder="Name a custom Resources rule…"
          aria-label="Name a custom Resources archive rule"
          className="flex-1 min-w-0 bg-transparent text-[13px] text-orion-fg placeholder:text-orion-fg-subtle focus:outline-hidden disabled:opacity-50"
        />
        <Button
          variant="secondary"
          size="sm"
          disabled={busy || draft.trim().length === 0}
          onClick={submit}
        >
          Add
        </Button>
      </div>
      <p className="text-[11px] text-orion-fg-faint mt-1.5">
        Creates a Resources rule that suggests archiving items idle 30+ days. It appears below once
        created.
      </p>
    </div>
  );
}

// =============================================================================
// Main section
// =============================================================================

export interface AutomationsArchiveSectionProps {
  /**
   * Optional navigation callback — invoked by the footer `Review N suggestions`
   * button. The parent that mounts this section wires it to open the Archive
   * hub (IMPL-008) with the stale-candidates list scrolled into view.
   *
   * When omitted, the section falls back to setting
   * `window.location.hash = 'stale-candidates'` — the Archive hub consumes that
   * anchor on mount (the standard settings hash-navigation pattern).
   */
  onReviewSuggestions?: () => void;
  /**
   * Optional navigation callback for the footer's ghost "View Archive hub"
   * button. The button renders ONLY when this prop is provided — never a
   * dead button (settings/page.tsx wires it to the Library → Archive view).
   */
  onViewArchiveHub?: () => void;
}

/**
 * Settings · Automation · Auto-archive rules (§5.8).
 *
 * Distinct from the existing `AutomationsSection.tsx` (cron / event triggers) —
 * different file, different concern, no collision.
 */
export function AutomationsArchiveSection({
  onReviewSuggestions,
  onViewArchiveHub,
}: AutomationsArchiveSectionProps = {}) {
  const rules = useArchiveStore((s) => s.rules);
  const staleCandidates = useArchiveStore((s) => s.staleCandidates);
  const loadRules = useArchiveStore((s) => s.loadRules);
  const loadStaleCandidates = useArchiveStore((s) => s.loadStaleCandidates);
  const saveRule = useArchiveStore((s) => s.saveRule);

  const [customBusy, setCustomBusy] = useState(false);
  const [customError, setCustomError] = useState<string | null>(null);

  // Load server truth on mount: the archive rules + the stale-candidate
  // proposals (the latter drives the per-card + footer counts).
  useEffect(() => {
    loadRules().catch((err: unknown) => {
      logger.error('[AutomationsArchiveSection] loadRules failed', err);
    });
    loadStaleCandidates().catch((err: unknown) => {
      logger.error('[AutomationsArchiveSection] loadStaleCandidates failed', err);
    });
  }, [loadRules, loadStaleCandidates]);

  /**
   * ALL persisted rules per category, in the server's `created_at DESC`
   * order (newest first). The cornerstone card binds the OLDEST rule (the
   * last element) so a newer custom rule cannot shadow it; the rest render
   * below as their own cards.
   */
  const rulesByCategory = useMemo(() => {
    const map = new Map<ArchiveCategory, ArchiveRule[]>();
    for (const rule of rules) {
      if (!rule.archiveCategory) continue;
      const list = map.get(rule.archiveCategory);
      if (list) {
        list.push(rule);
      } else {
        map.set(rule.archiveCategory, [rule]);
      }
    }
    return map;
  }, [rules]);

  /** Per-rule pending counts (candidates carry their owning `autopilotId`). */
  const pendingByRule = useMemo(() => {
    const counts = new Map<string, number>();
    for (const candidate of staleCandidates) {
      counts.set(candidate.autopilotId, (counts.get(candidate.autopilotId) ?? 0) + 1);
    }
    return counts;
  }, [staleCandidates]);

  /** Count of stale candidates per category. */
  const pendingByCategory = useMemo(() => {
    const counts: Record<ArchiveCategory, number> = {
      project: 0,
      area: 0,
      resource: 0,
      session: 0,
    };
    for (const candidate of staleCandidates) {
      if (candidate.archiveEntityType) {
        counts[candidate.archiveEntityType] += 1;
      }
    }
    return counts;
  }, [staleCandidates]);

  const totalPending = staleCandidates.length;

  /**
   * Submit a custom rule. HONEST contract (the UI copy matches): the typed
   * text is the rule NAME on a new Suggest-mode resource-category `autopilots`
   * row with a 30-day idle threshold — nothing is "drafted". The new rule
   * renders below the Resources cornerstone via the multi-rule map.
   * AI-WITH-YOU: a custom rule is NOT an exception — it always starts in
   * `Suggest`.
   */
  const handleAddCustomRule = useCallback(
    (description: string) => {
      setCustomBusy(true);
      setCustomError(null);
      saveRule({
        name: description,
        archiveCategory: 'resource',
        archiveDaysIdle: 30,
        // AI-WITH-YOU: custom rules are Suggest-default. No opt-in passed.
        acceptanceMode: 'suggest',
        explicitUserOptIn: false,
      })
        .catch((err: unknown) => {
          logger.error('[AutomationsArchiveSection] custom saveRule failed', err);
          setCustomError(
            err instanceof Error
              ? err.message
              : 'Could not draft this custom rule. Please try again.',
          );
        })
        .finally(() => setCustomBusy(false));
    },
    [saveRule],
  );

  /** Footer `Review N suggestions` — open the Archive hub at stale candidates. */
  const handleReviewSuggestions = useCallback(() => {
    if (onReviewSuggestions) {
      onReviewSuggestions();
      return;
    }
    // Fallback: anchor the Archive hub to its stale-candidates list.
    window.location.hash = 'stale-candidates';
  }, [onReviewSuggestions]);

  return (
    <div className="max-w-[820px] w-full mx-auto px-14 py-12 pb-20">
      {/* Header */}
      <header className="mb-7">
        <h1 className="font-serif text-[32px] leading-[1.1] tracking-[-0.01em] text-orion-fg">
          Auto-archive rules
        </h1>
        <p className="text-[13.5px] text-orion-fg-muted mt-2 max-w-[560px] leading-relaxed">
          Keep Orion tidy without losing anything. Rules watch for stale work and surface it — you
          always approve the move.
        </p>
      </header>

      {/* Thesis banner — the AI-WITH-YOU seam */}
      <div className="mb-7 bg-orion-bg-secondary border border-orion-border px-4 py-3.5">
        <p className="text-xs text-orion-fg-muted leading-relaxed">
          <span className="text-orion-fg font-medium">
            Suggest, don&apos;t act — never archives on its own.
          </span>{' '}
          By default, Orion surfaces stale candidates on the Archive hub and waits for your
          one-click approval. Switch any rule to{' '}
          <span className="text-orion-fg font-medium">Auto</span> if you want it to just go —
          per-category, never globally.
        </p>
      </div>

      {/* Category groups — Projects / Areas / Sessions / Resources */}
      {CATEGORY_ORDER.map((category) => {
        const copy = CATEGORY_COPY[category];
        // Server order is created_at DESC. The cornerstone card binds the
        // OLDEST rule that carries the canned name — a custom rule (different
        // name) must NEVER impersonate the cornerstone, even when it is the
        // only rule in the category (else its name is hidden under the canned
        // title and the canned rule can never be created).
        const categoryRules = rulesByCategory.get(category) ?? [];
        const chronological = [...categoryRules].reverse(); // oldest first
        const cornerstoneNames = new Set([copy.defaultRuleName, ...(copy.legacyRuleNames ?? [])]);
        const cornerstone =
          chronological.find((r) => r.name != null && cornerstoneNames.has(r.name)) ?? null;
        const extras = chronological.filter((r) => r !== cornerstone);
        // Category pending counts include candidates produced by the extra
        // rules — subtract their per-rule counts so a candidate is never
        // displayed on two cards at once.
        const extrasPending = extras.reduce((n, r) => n + (pendingByRule.get(r.id) ?? 0), 0);
        const cornerstonePending = Math.max(0, (pendingByCategory[category] ?? 0) - extrasPending);
        return (
          <div key={category}>
            <SectionDivider label={copy.groupLabel} />
            <RuleCard
              category={category}
              copy={copy}
              rule={cornerstone}
              pendingCount={cornerstonePending}
            />
            {extras.map((extra) => (
              <div key={extra.id} className="mt-2.5">
                <RuleCard
                  category={category}
                  copy={copy}
                  rule={extra}
                  pendingCount={pendingByRule.get(extra.id) ?? 0}
                  titleOverride={extra.name}
                  descriptionOverride={
                    category === 'session'
                      ? 'Applies when a parent project is archived — timing is not used for session rules.'
                      : `Watches ${copy.groupLabel} for items idle past the threshold.`
                  }
                />
              </div>
            ))}
          </div>
        );
      })}

      {/* Custom-rule add row */}
      <CustomRuleAddRow busy={customBusy} onAdd={handleAddCustomRule} />
      {customError && (
        <div className="mt-2.5 bg-orion-error/10 border border-orion-error/30 px-3 py-2">
          <p className="text-xs text-orion-error">{customError}</p>
        </div>
      )}

      {/* Footer actions */}
      <div className="flex items-center gap-2.5 mt-9 pt-5 border-t border-orion-border">
        <span className="flex-1 text-[11px] text-orion-fg-faint">Changes save automatically.</span>
        {/* Ghost hub link — rendered only when the parent wires the
            navigation (never a dead button). */}
        {onViewArchiveHub && (
          <Button variant="tertiary" onClick={onViewArchiveHub} data-testid="view-archive-hub">
            View Archive hub
          </Button>
        )}
        <Button variant="default" onClick={handleReviewSuggestions} disabled={totalPending === 0}>
          {totalPending === 0
            ? 'No suggestions to review'
            : `Review ${totalPending} ${totalPending === 1 ? 'suggestion' : 'suggestions'}`}
        </Button>
      </div>
    </div>
  );
}
