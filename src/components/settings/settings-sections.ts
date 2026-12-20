/**
 * Settings section registry — the single source of truth for the Settings nav.
 *
 * Target IA (PLAN-settings-v3-completion-2026-07-03 §4, locked decision #5):
 * four groups — Personal / Orion / Integrations / Account. Rows appear here
 * only when a real page backs them ("never render a control that isn't
 * wired"); Appearance, Notifications, Privacy & Data, and Data arrive with
 * their pages in later phases.
 *
 * Redirect rows (`redirect` set) leave Settings entirely — they switch the
 * main-app view (Studio / Automations) instead of opening a section, so they
 * are NOT hash-addressable and are excluded from SECTION_IDS.
 */

/** v3 settings-nav groups (plan §4: Personal / Orion / Integrations / Account). */
export type SettingsGroup = 'Personal' | 'Orion' | 'Integrations' | 'Account';

export const SETTINGS_GROUP_ORDER: SettingsGroup[] = [
  'Personal',
  'Orion',
  'Integrations',
  'Account',
];

export interface SettingsSection {
  id: string;
  label: string;
  /** Legacy eyebrow label — accepted by SettingsSectionHeader but no longer rendered. */
  categoryLabel: string;
  /** v3 nav grouping (plan §4). */
  group: SettingsGroup;
  /** Rendered de-emphasised in the nav. */
  muted?: boolean;
  /**
   * Row that leaves Settings instead of opening a section
   * (e.g. Agents → Studio). Handled by the page-level onNavigate.
   */
  redirect?: { view: 'studio' | 'automations' };
}

// Order within this array is the render order inside each group.
export const SETTINGS_SECTIONS: SettingsSection[] = [
  // ── Personal ──────────────────────────────────────────────
  {
    id: 'account',
    label: 'Account',
    categoryLabel: 'Personal',
    group: 'Personal',
  },
  {
    id: 'appearance',
    label: 'Appearance',
    categoryLabel: 'Personal',
    group: 'Personal',
  },
  // NOTE: the legacy 'privacy' hash is NOT an alias for this page — it aliases
  // to 'capabilities' (its historical callers want the capability toggles).
  {
    id: 'privacy-data',
    label: 'Privacy & Data',
    categoryLabel: 'Personal',
    group: 'Personal',
  },
  // ── Orion ─────────────────────────────────────────────────
  {
    id: 'models',
    label: 'AI Models',
    categoryLabel: 'Orion',
    group: 'Orion',
  },
  {
    id: 'capabilities',
    label: 'Capabilities',
    categoryLabel: 'Orion',
    group: 'Orion',
  },
  {
    id: 'memory',
    label: 'Memory',
    categoryLabel: 'Orion',
    group: 'Orion',
  },
  {
    id: 'design',
    label: 'Design Systems',
    categoryLabel: 'Orion',
    group: 'Orion',
  },
  {
    id: 'archive-rules',
    label: 'Archive Rules',
    categoryLabel: 'Orion',
    group: 'Orion',
  },
  {
    id: 'agents',
    label: 'Agents',
    categoryLabel: 'Orion',
    group: 'Orion',
    redirect: { view: 'studio' },
  },
  {
    id: 'automations',
    label: 'Automations',
    categoryLabel: 'Orion',
    group: 'Orion',
    redirect: { view: 'automations' },
  },

  // ── Integrations ──────────────────────────────────────────
  {
    id: 'ai-accounts',
    label: 'AI Accounts',
    categoryLabel: 'Integrations',
    group: 'Integrations',
  },
  {
    id: 'connections',
    label: 'Connections',
    categoryLabel: 'Integrations',
    group: 'Integrations',
  },
  {
    id: 'messaging',
    label: 'Messaging',
    categoryLabel: 'Integrations',
    group: 'Integrations',
  },

  // ── Account ───────────────────────────────────────────────
  {
    id: 'data',
    label: 'Data',
    categoryLabel: 'Account',
    group: 'Account',
  },
  {
    id: 'about',
    label: 'About',
    categoryLabel: 'Account',
    group: 'Account',
  },
  {
    id: 'advanced',
    label: 'Advanced',
    categoryLabel: 'Account',
    group: 'Account',
    muted: true,
  },
];

/** Hash-addressable sections only — redirect rows are not landable. */
export const SECTION_IDS = new Set(SETTINGS_SECTIONS.filter((s) => !s.redirect).map((s) => s.id));

/**
 * Aliases for backward compatibility with retired hash values. Applied in
 * BOTH parseHash and setSection (useSettingsHash) so old deep-links AND
 * old programmatic setSection('...') callers keep working (plan §4).
 */
export const HASH_ALIASES: Record<string, string> = {
  'your-orion': 'account',
  privacy: 'capabilities',
  'automations-archive': 'archive-rules',
  billing: 'ai-accounts',
  usage: 'ai-accounts',
};

// Landing section when no hash is present. Settings opens on the user's own
// page — Account — not the About hub (Sid, 2026-07-04, overriding the Phase-0
// "hub landing" decision).
export const DEFAULT_SECTION = 'account';
