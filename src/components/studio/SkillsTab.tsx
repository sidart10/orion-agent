/**
 * SkillsTab — executable workflows only.
 *
 * Renderable recipes live in ResourcesTab and are provided to a query when
 * selected. Keeping them out of this catalog prevents resource state from
 * masquerading as skill enablement or slash-command behavior.
 */

'use client';

import { useEffect, useMemo, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { Loader2, Plus, Search } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useResourceConfigStore, type ManagedSkill } from '@/stores/resourceConfigStore';
import { useStudioStore } from '@/stores/studioStore';
import { startSkillInChat, STUDIO_SKILLS } from '@/lib/studio/studioActions';
import { StudioTabBar } from './StudioTabBar';
import { SkillRow } from './SkillRow';
import { SkillWorkspace } from './SkillWorkspace';
import { skillToStudio, type StudioSkill } from './skillIdentity';

type FilterKey = 'all' | 'bundled' | 'user' | 'enabled' | 'disabled';

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'bundled', label: 'Built-in' },
  { key: 'user', label: 'Yours' },
  { key: 'enabled', label: 'On' },
  { key: 'disabled', label: 'Off' },
];

/** Vault skills override bundled ones of the same slug (vault-first). */
function dedupeUserWins(skills: ManagedSkill[]): ManagedSkill[] {
  const bySlug = new Map<string, ManagedSkill>();
  for (const skill of skills) {
    const existing = bySlug.get(skill.name);
    if (!existing || skill.source === 'user') bySlug.set(skill.name, skill);
  }
  return [...bySlug.values()];
}

function matchesSearch(skill: StudioSkill, query: string): boolean {
  if (!query) return true;
  const needle = query.toLowerCase();
  return (
    skill.name.toLowerCase().includes(needle) || skill.description.toLowerCase().includes(needle)
  );
}

function matchesFilter(skill: StudioSkill, filter: FilterKey): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'bundled':
    case 'user':
      return skill.source === filter;
    case 'enabled':
      return skill.enabled;
    case 'disabled':
      return !skill.enabled;
  }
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

export function SkillsTab() {
  const skillsRaw = useResourceConfigStore((state) => state.skills);
  const loadAll = useResourceConfigStore((state) => state.loadAll);
  const loading = useResourceConfigStore((state) => state.loading);
  const initialized = useResourceConfigStore((state) => state.initialized);
  const selectedName = useStudioStore((state) => state.selectedSkillName);
  const selectSkill = useStudioStore((state) => state.selectSkill);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<FilterKey>('all');

  useEffect(() => {
    void loadAll();
    let unlisten: (() => void) | undefined;
    listen('skill-changed', () => void loadAll())
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => unlisten?.();
  }, [loadAll]);

  const studioSkills = useMemo(
    () =>
      dedupeUserWins(skillsRaw)
        .filter((skill) => skill.userInvocable !== false)
        .map(skillToStudio),
    [skillsRaw],
  );

  const counts = useMemo(
    () => ({
      all: studioSkills.length,
      bundled: studioSkills.filter((skill) => skill.source === 'bundled').length,
      user: studioSkills.filter((skill) => skill.source === 'user').length,
      enabled: studioSkills.filter((skill) => skill.enabled).length,
      disabled: studioSkills.filter((skill) => !skill.enabled).length,
    }),
    [studioSkills],
  );

  const filtered = useMemo(
    () =>
      studioSkills
        .filter((skill) => matchesSearch(skill, search))
        .filter((skill) => matchesFilter(skill, filter)),
    [studioSkills, search, filter],
  );

  const bundled = filtered.filter((skill) => skill.source === 'bundled');
  const yours = filtered.filter((skill) => skill.source === 'user');

  useEffect(() => {
    if (selectedName || studioSkills.length === 0) return;
    selectSkill(studioSkills[0].slug);
  }, [selectedName, studioSkills, selectSkill]);

  const selectedSkill = useMemo(
    () => studioSkills.find((skill) => skill.slug === selectedName) ?? null,
    [studioSkills, selectedName],
  );

  const noResults = bundled.length === 0 && yours.length === 0;

  const renderRows = (skills: StudioSkill[]) =>
    skills.map((skill) => (
      <SkillRow
        key={skill.slug}
        skill={skill}
        active={skill.slug === selectedName}
        onSelect={() => selectSkill(skill.slug)}
      />
    ));

  return (
    <div className="h-full min-h-0" style={{ display: 'grid', gridTemplateColumns: '280px 1fr' }}>
      <div
        className="flex min-h-0 flex-col border-r border-orion-border-subtle bg-orion-bg-secondary"
        data-testid="skills-manager"
      >
        <div className="px-5 pt-5">
          <StudioTabBar />
        </div>

        <div className="flex items-center justify-between px-5 pb-2.5 pt-1">
          <span className="text-[11px] tabular-nums text-orion-fg-subtle">
            {studioSkills.length} skills
          </span>
          <button
            type="button"
            onClick={() => void startSkillInChat(STUDIO_SKILLS.newSkill, 'New skill')}
            className="inline-flex items-center gap-1 rounded-6 bg-orion-gold px-2.5 py-1 text-[11px] font-medium text-[#1A1A1A] transition-opacity hover:opacity-90"
          >
            <Plus className="h-3 w-3" strokeWidth={2.5} />
            New skill
          </button>
        </div>

        <div className="mx-5 mb-2 flex items-center gap-2 rounded-6 border border-orion-border-subtle bg-orion-bg-tertiary px-3 py-2">
          <Search className="h-3.5 w-3.5 shrink-0 text-orion-fg-faint" strokeWidth={1.5} />
          <input
            type="text"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search skills…"
            className="flex-1 bg-transparent text-[12px] text-orion-fg outline-none placeholder:text-orion-fg-faint"
          />
        </div>

        <div className="flex flex-wrap gap-1.5 px-5 pb-2.5">
          {FILTERS.map(({ key, label }) => {
            const active = filter === key;
            return (
              <button
                key={key}
                type="button"
                data-testid={`filter-${key}`}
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
            <section data-testid="section-user">
              <GroupHeader title="Your skills" count={yours.length} />
              {renderRows(yours)}
            </section>
          )}
          {bundled.length > 0 && (
            <section data-testid="section-bundled">
              <GroupHeader title="Built-in" count={bundled.length} />
              {renderRows(bundled)}
            </section>
          )}
          {loading && studioSkills.length === 0 ? (
            <div className="flex justify-center pt-8">
              <Loader2 className="h-4 w-4 animate-spin text-orion-fg-subtle" />
            </div>
          ) : noResults ? (
            <p className="px-3 pt-6 text-[11.5px] text-orion-fg-subtle">
              {search.trim()
                ? `No skills match “${search.trim()}”.`
                : initialized
                  ? 'No executable skills to show.'
                  : ''}
            </p>
          ) : null}
        </div>
      </div>

      <SkillWorkspace skill={selectedSkill} />
    </div>
  );
}
