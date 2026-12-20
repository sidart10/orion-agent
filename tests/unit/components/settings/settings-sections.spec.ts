/**
 * Settings registry invariants (settings-v3 Phase 0 IA restructure).
 *
 * Guards the alias/redirect mechanics from PLAN-settings-v3-completion §4:
 * - every HASH_ALIASES target is a real, landable section
 * - redirect rows are NOT hash-addressable (excluded from SECTION_IDS)
 * - DEFAULT_SECTION is a real, landable section (Account — Sid 2026-07-04)
 * - retired ids never reappear as live sections (they must stay aliases)
 */

import { describe, it, expect } from 'vitest';
import {
  SETTINGS_SECTIONS,
  SETTINGS_GROUP_ORDER,
  SECTION_IDS,
  HASH_ALIASES,
  DEFAULT_SECTION,
} from '@/components/settings/settings-sections';

describe('settings-sections registry invariants', () => {
  it('every alias target is a live, landable section id', () => {
    for (const [retired, target] of Object.entries(HASH_ALIASES)) {
      expect(
        SECTION_IDS.has(target),
        `alias ${retired} → ${target} points at a non-existent section`,
      ).toBe(true);
    }
  });

  it('retired ids are never live sections (alias keys must not collide)', () => {
    for (const retired of Object.keys(HASH_ALIASES)) {
      expect(
        SECTION_IDS.has(retired),
        `retired id "${retired}" is both an alias key and a live section`,
      ).toBe(false);
    }
  });

  it('redirect rows are excluded from SECTION_IDS (not hash-addressable)', () => {
    const redirectRows = SETTINGS_SECTIONS.filter((s) => s.redirect);
    expect(redirectRows.length).toBeGreaterThan(0);
    for (const row of redirectRows) {
      expect(SECTION_IDS.has(row.id), `redirect row "${row.id}" must not be hash-addressable`).toBe(
        false,
      );
    }
  });

  it('DEFAULT_SECTION is the Account page and is landable', () => {
    expect(DEFAULT_SECTION).toBe('account');
    expect(SECTION_IDS.has(DEFAULT_SECTION)).toBe(true);
  });

  it('retired page ids never reappear as live sections', () => {
    // Shortcuts was removed entirely (Sid, 2026-07-04) — no page, no nav row.
    expect(SECTION_IDS.has('shortcuts')).toBe(false);
  });

  it('every section belongs to a declared group', () => {
    for (const section of SETTINGS_SECTIONS) {
      expect(SETTINGS_GROUP_ORDER).toContain(section.group);
    }
  });

  it('section ids are unique', () => {
    const ids = SETTINGS_SECTIONS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
