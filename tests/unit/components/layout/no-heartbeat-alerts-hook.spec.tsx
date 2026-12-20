/**
 * IMPL-001 (WFS-remove-ambient-background-services-2026-05-27) — ABSENCE GUARDRAIL
 *
 * Asserts that AppShell does NOT import or invoke `useHeartbeatAlerts`. The hook
 * (src/hooks/useHeartbeatAlerts.ts) drives the ambient heartbeat alert surface and
 * is deleted by IMPL-004; its only invocation site is AppShell.
 *
 * TDD RED PHASE: FAILS at IMPL-001 (anchor map §F.4, import at L89 + invocation at
 * L419 still present). Goes GREEN after IMPL-004 strips both.
 *
 * Anchor map: §F.4 (AppShell.tsx edits).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const APP_SHELL_PATH = resolve(
  __dirname,
  '../../../../src/components/layout/AppShell.tsx',
);

describe('AppShell — no useHeartbeatAlerts (IMPL-001 absence guardrail)', () => {
  const source = readFileSync(APP_SHELL_PATH, 'utf-8');

  it('does not reference useHeartbeatAlerts', () => {
    expect(
      /useHeartbeatAlerts/.test(source),
      'AppShell.tsx still imports/invokes useHeartbeatAlerts (ambient heartbeat alert hook)',
    ).toBe(false);
  });
});
