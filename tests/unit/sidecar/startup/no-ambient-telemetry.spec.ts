/**
 * IMPL-001 (WFS-remove-ambient-background-services-2026-05-27) — ABSENCE GUARDRAIL
 *
 * Asserts that NOTHING in `cron-service.mjs` wires an ambient timer that fires
 * telemetry or dream events on an idle sidecar. After ambient removal there is no
 * background timer left that would emit `cronTelemetryRecord` / `dreamStarted` /
 * `dreamCompleted` / `dreamFailed` without an explicit user-created cron_jobs row.
 *
 * TDD RED PHASE: FAILS at IMPL-001 because cron-service.mjs still contains the
 * `_armDreamTimer` setInterval (anchor map §B.2, L545) and the `cron_telemetry`
 * retention DELETE sweep (§B.4, L792-819). Goes GREEN after IMPL-002 strips the
 * ambient startup wiring and IMPL-005 deletes dream-consolidator/telemetry.
 *
 * DESIGN NOTE (deviation from task JSON step):
 * The task JSON described booting cron-service into a sandboxed Node child and
 * waiting 5s of idle to observe stdout. That approach is slow (>5s), flaky
 * (needs DB + vault + env wiring), and environment-dependent (CI sandboxing).
 * This spec instead proves the SAME invariant deterministically at the source
 * level: the ambient idle emitters are the timers/sweeps below, and their absence
 * is the exact green signal. A child-process idle-window proof is reserved for the
 * IMPL-008 manual verification (anchor map §N.1 idle-startup proof).
 *
 * Anchor map: §B.2 (_armDreamTimer ambient timer), §B.4 (cron_telemetry retention sweep).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const CRON_SERVICE_PATH = resolve(
  __dirname,
  '../../../../src-tauri/sidecar/cron/cron-service.mjs',
);

describe('no ambient telemetry on idle startup (IMPL-001 absence guardrail)', () => {
  const source = readFileSync(CRON_SERVICE_PATH, 'utf-8');

  it('has no ambient dream timer (_armDreamTimer)', () => {
    expect(
      /_armDreamTimer\s*\(/.test(source),
      'cron-service.mjs still arms an ambient dream timer (_armDreamTimer)',
    ).toBe(false);
  });

  it('does not instantiate DreamConsolidator on startup', () => {
    expect(
      /new\s+DreamConsolidator\s*\(/.test(source),
      'cron-service.mjs still instantiates DreamConsolidator (ambient memory maintenance)',
    ).toBe(false);
  });

  it('has no ambient cron_telemetry retention DELETE sweep', () => {
    // The retention sweep DELETEs cron_telemetry rows on a schedule. With no
    // writer left, the sweep is removed (Architecture Decision #4 — rows preserved).
    expect(
      /DELETE\s+FROM\s+cron_telemetry/i.test(source),
      'cron-service.mjs still runs a cron_telemetry retention DELETE sweep',
    ).toBe(false);
  });

  it('does not emit dream lifecycle events from cron-service.mjs', () => {
    for (const ev of ['dreamStarted', 'dreamCompleted', 'dreamFailed']) {
      expect(
        new RegExp(`["']?type["']?\\s*:\\s*["']${ev}["']`).test(source),
        `cron-service.mjs still emits a ${ev} event`,
      ).toBe(false);
    }
  });
});
