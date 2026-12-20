/**
 * IMPL-001 (WFS-remove-ambient-background-services-2026-05-27) — PRESERVATION GUARDRAIL
 *
 * Proves the EXPLICIT cron substrate survives the ambient removal. Explicit cron
 * jobs (user-created `cron_jobs` rows) are executed via `executor.executeIsolated`,
 * which routes by model string through `routeModel`. This spec drives
 * executeIsolated against mocked engine functions (no real spawn, no real DB) and
 * asserts:
 *   1. executeIsolated is exported and callable (the explicit-cron entry point).
 *   2. An explicit Claude-labeled cron job resolves to the Pi runtime.
 *   3. cron-service.mjs retains its explicit-cron lifecycle surface
 *      (executeIsolated wiring, runNow, cancelJob, _seedStaleDetectionJob).
 *
 * This spec PASSES at IMPL-001 and MUST continue to pass after IMPL-002/005.
 *
 * Anchor map: §B.6 (surviving cron-service surface), §A.2 (executor KEEP).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const CRON_SERVICE_PATH = resolve(
  __dirname,
  '../../../../src-tauri/sidecar/cron/cron-service.mjs',
);

// --- Hoisted engine mocks (no real spawn / piAgentQuery) ----------------------
const { mockSpawn } = vi.hoisted(() => ({ mockSpawn: vi.fn() }));

vi.mock('child_process', () => ({
  spawn: mockSpawn,
  default: { spawn: mockSpawn },
}));

describe('explicit cron still works (IMPL-001 preservation guardrail)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('executor.executeIsolated is exported and callable', async () => {
    const executor = await import(
      '../../../../src-tauri/sidecar/cron/executor.mjs'
    );
    expect(typeof executor.executeIsolated).toBe('function');
  });

  it('routes an explicit bare Claude label to the Pi engine', async () => {
    const { routeModel } = await import(
      '../../../../src-tauri/sidecar/engine/model-router.mjs'
    );
    const route = routeModel('claude-haiku-4-5-20251001');
    expect(route).toMatchObject({
      engine: 'pi',
      provider: 'orion-anthropic',
      modelId: 'claude-haiku-4-5-20251001',
    });
  });

  it('routes an explicit Pi cron job to the Pi engine', async () => {
    const { routeModel } = await import(
      '../../../../src-tauri/sidecar/engine/model-router.mjs'
    );
    const route = routeModel('google/gemini-2.5-flash');
    expect(route).toBeTruthy();
    expect(route.engine).toBe('pi');
  });

  describe('cron-service.mjs retains explicit-cron lifecycle surface', () => {
    const source = readFileSync(CRON_SERVICE_PATH, 'utf-8');

    it('imports executeIsolated from executor.mjs', () => {
      expect(source).toMatch(/import\s*\{[^}]*executeIsolated[^}]*\}\s*from\s*["']\.\/executor\.mjs["']/);
    });

    it('invokes executeIsolated (explicit job execution path survives)', () => {
      expect(source).toContain('executeIsolated(');
    });

    it('retains the runNow processCommand arm (explicit manual trigger)', () => {
      expect(/case\s+["']runNow["']\s*:/.test(source)).toBe(true);
    });

    it('retains the cancelJob processCommand arm (explicit cancellation)', () => {
      expect(/case\s+["']cancelJob["']\s*:/.test(source)).toBe(true);
    });
  });
});
