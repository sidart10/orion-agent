/**
 * StudioColumn — the Studio surface shell (viewMode 'studio').
 *
 * A FULL_PAGE_VIEW: fills the full width right of the global 240px Sidebar,
 * bypassing the chat↔canvas split (canvas closes on entry, handled by
 * layoutStore.FULL_PAGE_VIEWS). Thin switcher only — it reads the active tab
 * from studioStore and renders that tab full-area. Each tab owns its own
 * master-detail layout (including the StudioTabBar atop its left column).
 */

'use client';

import { lazy, Suspense } from 'react';
import { useStudioStore } from '@/stores/studioStore';

const AgentsTab = lazy(() => import('./AgentsTab').then((m) => ({ default: m.AgentsTab })));
const SkillsTab = lazy(() => import('./SkillsTab').then((m) => ({ default: m.SkillsTab })));
const ResourcesTab = lazy(() =>
  import('./ResourcesTab').then((m) => ({ default: m.ResourcesTab })),
);
const HooksTab = lazy(() => import('./HooksTab').then((m) => ({ default: m.HooksTab })));
const ToolsTab = lazy(() => import('./ToolsTab').then((m) => ({ default: m.ToolsTab })));

export function StudioColumn() {
  const activeTab = useStudioStore((s) => s.activeTab);

  return (
    <div data-testid="studio-column" className="flex h-full min-h-0 flex-1 flex-col bg-orion-bg">
      <Suspense fallback={null}>
        {activeTab === 'agents' && <AgentsTab />}
        {activeTab === 'skills' && <SkillsTab />}
        {activeTab === 'resources' && <ResourcesTab />}
        {activeTab === 'hooks' && <HooksTab />}
        {activeTab === 'tools' && <ToolsTab />}
      </Suspense>
    </div>
  );
}
