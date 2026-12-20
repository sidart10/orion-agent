/**
 * studioStore — UI state for the Studio surface (viewMode 'studio').
 *
 * Mirrors the libraryStore pattern: a Zustand store survives the column's
 * unmount/remount (AppShell renders ActiveView in BOTH a resizable <Panel>
 * and a plain tree, so toggling the canvas remounts the column and would kill
 * useState). Holds the active tab + the selected item per tab so the
 * master-detail selection persists across remounts.
 *
 * Studio = 5 tabs (Agents / Skills / Resources / Hooks / Tools). Default = Agents.
 */

'use client';

import { create } from 'zustand';

export type StudioTab = 'agents' | 'skills' | 'resources' | 'hooks' | 'tools';

interface StudioState {
  activeTab: StudioTab;
  selectedAgentSlug: string | null;
  selectedSkillName: string | null;
  selectedResourceSlug: string | null;
  selectedHookId: string | null;
  /** Tools tab is two-level master-detail: a tool SOURCE (server/cli) … */
  selectedToolSource: string | null;
  /** … and the selected TOOL within it (catalog sources only). */
  selectedToolName: string | null;

  setActiveTab: (tab: StudioTab) => void;
  selectAgent: (slug: string | null) => void;
  selectSkill: (name: string | null) => void;
  selectResource: (slug: string | null) => void;
  selectHook: (id: string | null) => void;
  /** Select a tool source; clears the per-tool selection (caller re-defaults it). */
  selectToolSource: (key: string | null) => void;
  selectToolName: (name: string | null) => void;
  /**
   * Reset all selection + tab to defaults. Not registered in
   * lib/store-reset.ts, so sign-out does not call it; only tests do.
   */
  reset: () => void;
}

const INITIAL = {
  activeTab: 'agents' as StudioTab,
  selectedAgentSlug: null as string | null,
  selectedSkillName: null as string | null,
  selectedResourceSlug: null as string | null,
  selectedHookId: null as string | null,
  selectedToolSource: null as string | null,
  selectedToolName: null as string | null,
};

export const useStudioStore = create<StudioState>((set) => ({
  ...INITIAL,

  setActiveTab: (activeTab) => set({ activeTab }),
  selectAgent: (selectedAgentSlug) => set({ selectedAgentSlug }),
  selectSkill: (selectedSkillName) => set({ selectedSkillName }),
  selectResource: (selectedResourceSlug) => set({ selectedResourceSlug }),
  selectHook: (selectedHookId) => set({ selectedHookId }),
  selectToolSource: (selectedToolSource) => set({ selectedToolSource, selectedToolName: null }),
  selectToolName: (selectedToolName) => set({ selectedToolName }),
  reset: () => set({ ...INITIAL }),
}));
