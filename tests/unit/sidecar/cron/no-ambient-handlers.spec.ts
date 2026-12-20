/**
 * IMPL-001 (WFS-remove-ambient-background-services-2026-05-27) — ABSENCE GUARDRAIL
 *
 * Asserts that the `processCommand` switch in `cron-service.mjs` has NO command
 * arm for any ambient control message: heartbeat_configure / heartbeat_wake /
 * heartbeat_status / heartbeat_reset / dreamNow. Also asserts there is no
 * cronTelemetryRecord emission helper in this file.
 *
 * TDD RED PHASE: FAILS at IMPL-001 (anchor map §B.3, switch arms at lines
 * 1736-1834 still present). Goes GREEN after IMPL-002 deletes the arms.
 *
 * Anchor map: §B.3 (command handlers to delete from processCommand switch).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const CRON_SERVICE_PATH = resolve(
  __dirname,
  '../../../../src-tauri/sidecar/cron/cron-service.mjs',
);

const AMBIENT_CASE_LABELS = [
  'heartbeat_configure',
  'heartbeat_wake',
  'heartbeat_status',
  'heartbeat_reset',
  'dreamNow',
];

describe('cron-service.mjs — no ambient processCommand handlers (IMPL-001 absence guardrail)', () => {
  const source = readFileSync(CRON_SERVICE_PATH, 'utf-8');

  for (const label of AMBIENT_CASE_LABELS) {
    it(`has no \`case "${label}"\` switch arm`, () => {
      const re = new RegExp(`case\\s+["']${label}["']\\s*:`);
      expect(
        re.test(source),
        `cron-service.mjs still has a processCommand arm for "${label}"`,
      ).toBe(false);
    });
  }

  it('does not emit cronTelemetryRecord from cron-service.mjs', () => {
    // cronTelemetryRecord is owned by cron/telemetry.mjs::recordCronRun. After
    // ambient removal, cron-service.mjs must not emit it directly either.
    expect(
      /["']?type["']?\s*:\s*["']cronTelemetryRecord["']/.test(source),
      'cron-service.mjs still emits a cronTelemetryRecord event',
    ).toBe(false);
  });
});
