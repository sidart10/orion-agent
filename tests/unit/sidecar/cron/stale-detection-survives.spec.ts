/**
 * IMPL-001 (WFS-remove-ambient-background-services-2026-05-27) — PRESERVATION GUARDRAIL
 * (F-L2 fix from plan-verify)
 *
 * The F-005 Archive nightly auto-archive scan is implemented by
 * `cron/stale-detection.mjs` and wired as an EXPLICIT `cron_jobs` row (seeded at
 * 3am via `cron-service.mjs::_seedStaleDetectionJob`). It is NOT an ambient timer
 * and respects the AI-WITH-YOU gate (suggest mode → proposed autopilot_runs; never
 * moves files). It sits adjacent to the ambient modules in cron/ and could be
 * mistakenly deleted during the IMPL-002/IMPL-005 strip.
 *
 * This spec PASSES at IMPL-001 and MUST continue to pass after IMPL-002/005.
 * If it ever goes red, the F-005 Archive cron was wrongly removed.
 *
 * Anchor map: §A.2 (explicit KEEPs in cron/), §B.6 (surviving surface).
 */

import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'fs';
import { resolve } from 'path';

const CRON_DIR = resolve(__dirname, '../../../../src-tauri/sidecar/cron');
const STALE_DETECTION_PATH = resolve(CRON_DIR, 'stale-detection.mjs');
const CRON_SERVICE_PATH = resolve(CRON_DIR, 'cron-service.mjs');

describe('stale-detection survives (IMPL-001 preservation guardrail, F-L2)', () => {
  it('stale-detection.mjs still exists on disk', () => {
    expect(
      existsSync(STALE_DETECTION_PATH),
      'F-005 Archive stale-detection.mjs was deleted — this is the auto-archive scan, NOT an ambient service',
    ).toBe(true);
  });

  const source = readFileSync(CRON_SERVICE_PATH, 'utf-8');

  it('cron-service.mjs::_seedStaleDetectionJob symbol survives', () => {
    expect(
      /_seedStaleDetectionJob\s*\(/.test(source),
      'cron-service.mjs lost the _seedStaleDetectionJob method (F-005 Archive cron seeding)',
    ).toBe(true);
  });

  it('cron-service.mjs::start() invokes _seedStaleDetectionJob', () => {
    // The invocation wires up the explicit cron_jobs row (not an ambient timer).
    expect(
      /this\._seedStaleDetectionJob\s*\(\s*\)/.test(source),
      'cron-service.mjs::start() no longer seeds the F-005 Archive auto-archive cron job',
    ).toBe(true);
  });
});
