/**
 * ProjectTabBar — v3 secondary nav for the project page.
 *
 * IA: Home · Tasks · Sessions · Files · Settings (Tasks folds Board/List/Calendar).
 * Active tab gets fg color + a gold bottom underline (the control affordance).
 * No full-width baseline hairline (no-decorative-lines lock) — whitespace + the
 * active underline carry the structure.
 *
 * Counts render only when a real value is provided (gate-on-real-data); an
 * undefined count is omitted, never faked.
 */

export type ProjectTab = 'home' | 'tasks' | 'sessions' | 'files' | 'settings';

export interface ProjectTabCounts {
  tasks?: number;
  sessions?: number;
  files?: number;
}

interface ProjectTabBarProps {
  activeTab: ProjectTab;
  onTabChange: (tab: ProjectTab) => void;
  counts?: ProjectTabCounts;
}

const TABS: { key: ProjectTab; label: string; countKey?: keyof ProjectTabCounts }[] = [
  { key: 'home', label: 'Home' },
  { key: 'tasks', label: 'Tasks', countKey: 'tasks' },
  { key: 'sessions', label: 'Sessions', countKey: 'sessions' },
  { key: 'files', label: 'Files', countKey: 'files' },
  { key: 'settings', label: 'Settings' },
];

export function ProjectTabBar({ activeTab, onTabChange, counts }: ProjectTabBarProps) {
  return (
    <nav className="flex items-center gap-0.5 mb-7" aria-label="Project sections">
      {TABS.map(({ key, label, countKey }) => {
        const isActive = key === activeTab;
        const count = countKey ? counts?.[countKey] : undefined;
        return (
          <button
            key={key}
            type="button"
            onClick={() => onTabChange(key)}
            aria-current={isActive ? 'page' : undefined}
            className={[
              'px-3.5 py-2.5 text-subnav-tab font-medium transition-colors',
              'border-b-2 -mb-px',
              isActive
                ? 'text-orion-fg border-orion-gold'
                : 'text-orion-fg-subtle border-transparent hover:text-orion-fg-muted',
            ].join(' ')}
          >
            {label}
            {typeof count === 'number' && (
              <span
                className={[
                  'ml-1.5 font-normal tabular-nums',
                  isActive ? 'text-orion-fg-muted' : 'text-orion-fg-faint',
                ].join(' ')}
              >
                {count}
              </span>
            )}
          </button>
        );
      })}
    </nav>
  );
}
