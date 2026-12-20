/**
 * IMPL-001 (WFS-remove-ambient-background-services-2026-05-27) — ABSENCE GUARDRAIL
 *
 * Asserts the Settings navigation has no ambient sections: the `heartbeat` section
 * (Settings → Heartbeat) and the `background-tasks` section (Settings → Background
 * Tasks, the 5-key ambient model picker). Both are deleted by IMPL-004. The
 * explicit-automation archive-rules section must SURVIVE (renamed from
 * `automations-archive` in the settings-v3 Phase 0 IA restructure — the
 * guardrail's intent is unchanged: explicit automations keep a settings home).
 *
 * TDD RED PHASE: FAILS at IMPL-001 (anchor map §F.2, entries at lines 71 + 77 still
 * present). Goes GREEN after IMPL-004 removes the two entries.
 *
 * Anchor map: §F.2 (settings-sections.ts entries to delete).
 */

import { describe, it, expect } from 'vitest';
import { SETTINGS_SECTIONS, HASH_ALIASES } from '@/components/settings/settings-sections';

describe('settings-sections — no ambient sections (IMPL-001 absence guardrail)', () => {
  const ids = SETTINGS_SECTIONS.map((s) => s.id);

  it('has no "heartbeat" section', () => {
    expect(ids, 'Settings still has a "heartbeat" section').not.toContain('heartbeat');
  });

  it('has no "background-tasks" section', () => {
    expect(
      ids,
      'Settings still has a "background-tasks" (ambient model picker) section',
    ).not.toContain('background-tasks');
  });

  it('KEEPS the archive-rules section (explicit automations survive)', () => {
    // Renamed automations-archive → archive-rules (settings-v3 Phase 0);
    // the retired id must keep resolving via HASH_ALIASES.
    expect(
      ids,
      'archive-rules section was wrongly removed — explicit automation archive must survive',
    ).toContain('archive-rules');
    expect(HASH_ALIASES['automations-archive']).toBe('archive-rules');
  });
});
