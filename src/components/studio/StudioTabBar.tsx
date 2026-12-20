/**
 * StudioTabBar — the primary Studio navigation shared across every tab.
 *
 * Per DESIGN.md §10 (Tabs) the
 * primary Agents/Skills/Resources/Hooks/Tools selector is GOLD-UNDERLINE TEXT TABS — plain
 * compact text, full-strength on the active tab with a gold bottom border, muted
 * otherwise. (It is NOT the bordered "bracket" Segmented — that primitive is for
 * small two/three-option toggles only.) The bar lives at the top of each tab's
 * 280px LEFT list column, so each tab renders <StudioTabBar /> itself and passes
 * the column-appropriate padding via `className`.
 */

'use client';

import { cn } from '@/lib/utils';
import { useStudioStore, type StudioTab } from '@/stores/studioStore';

interface TabDef {
  id: StudioTab;
  label: string;
}

const TABS: TabDef[] = [
  { id: 'agents', label: 'Agents' },
  { id: 'skills', label: 'Skills' },
  { id: 'resources', label: 'Resources' },
  { id: 'hooks', label: 'Hooks' },
  { id: 'tools', label: 'Tools' },
];

interface StudioTabBarProps {
  /** Container padding/layout for the column this bar sits atop. */
  className?: string;
}

export function StudioTabBar({ className }: StudioTabBarProps) {
  const activeTab = useStudioStore((s) => s.activeTab);
  const setActiveTab = useStudioStore((s) => s.setActiveTab);

  return (
    <div
      role="tablist"
      aria-label="Studio sections"
      data-testid="studio-tab-bar"
      className={cn('flex items-baseline gap-2', className)}
    >
      {TABS.map((tab) => {
        const active = tab.id === activeTab;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={active}
            data-testid={`studio-tab-${tab.id}`}
            onClick={() => setActiveTab(tab.id)}
            className={cn(
              'whitespace-nowrap border-b pb-2 text-[12.5px] font-medium transition-colors',
              active
                ? 'border-orion-gold text-orion-fg'
                : 'cursor-pointer border-transparent text-orion-fg-muted hover:text-orion-fg',
            )}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}
