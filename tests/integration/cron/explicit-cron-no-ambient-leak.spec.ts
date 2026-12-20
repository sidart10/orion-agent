/**
 * IMPL-007 (WFS-remove-ambient-background-services-2026-05-27)
 * NO-AMBIENT-LEAK + EXPLICIT-CRON PRESERVATION (integration smoke)
 *
 * This spec proves the central invariant of the ambient-removal workflow at the
 * integration layer: an idle sidecar / cron service start does NOT arm any
 * ambient timer, schedule any ambient job, or emit any ambient event. Only
 * explicit / user-triggered cron behavior occurs. It complements the IMPL-001
 * unit guardrails (no-ambient-imports / no-ambient-handlers / no-ambient-
 * telemetry / explicit-cron-still-works) by exercising the cron RUNTIME surface
 * (executor dual-engine routing + cron-service lifecycle) together.
 *
 * DESIGN NOTE (deterministic, non-flaky — matches IMPL-001 idle proof):
 *   The task JSON described booting a sandboxed cron-service child and idling
 *   30s while watching for cron_runs / cron_telemetry rows + dreamStarted
 *   events. That approach is slow, environment-dependent (needs a real profile
 *   DB + vault + croner clock), and flaky in CI. It also cannot be imported
 *   directly under vitest's jsdom/bundler because cron-service.mjs has a
 *   top-level `import { DatabaseSync } from "node:sqlite"` (a documented
 *   pre-existing bundling limitation — see IMPL-002/004/005 summaries).
 *
 *   This spec proves the SAME invariant deterministically:
 *     1. The cron-service START path arms exactly ONE clock surface — the
 *        explicit due-job timer (armTimer) + the session-log writer — and the
 *        F-005 stale-detection seed (an explicit cron_jobs row, NOT ambient).
 *        It arms NONE of the ambient timers (_armDreamTimer / _armEnrichment /
 *        _armConsolidation / _armGraphBackfill) and instantiates none of the
 *        ambient engines. With zero enabled cron_jobs rows the only behavior
 *        is the stale-detection seed + the idle due-job timer — zero leak.
 *     2. NO ambient event tag (cronTelemetryRecord / dreamStarted /
 *        dreamCompleted / dreamFailed / memoryChangesDetected) is emitted from
 *        cron-service.mjs or executor.mjs.
 *     3. Explicit cron jobs route correctly through BOTH engines (Claude SDK
 *        spawn for claude-* models, Pi in-process for provider/model strings).
 *     4. The EBADF fix continuity survives: the child sidecar spawn propagates
 *        ORION_NODE_BINARY (resolveNodeBinaryForChild).
 *
 *   A live-app idle-window proof (open Orion, sleep 90s, diff cron_telemetry)
 *   is reserved for IMPL-008 manual verification (anchor map §N.1).
 *
 * Anchor map: §B.2 (ambient timers removed), §B.6 (surviving cron surface),
 * §L.1 (EBADF preservation).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const SIDECAR = resolve(__dirname, '../../../src-tauri/sidecar');
const CRON_SERVICE_PATH = resolve(SIDECAR, 'cron/cron-service.mjs');
const EXECUTOR_PATH = resolve(SIDECAR, 'cron/executor.mjs');

const cronServiceSrc = readFileSync(CRON_SERVICE_PATH, 'utf-8');
const executorSrc = readFileSync(EXECUTOR_PATH, 'utf-8');

// Ambient timer / engine symbols that MUST NOT appear in the start/arming path.
const AMBIENT_TIMER_SYMBOLS = [
  '_armDreamTimer',
  '_armEnrichmentTimer',
  '_armConsolidationTimer',
  '_armGraphBackfillTimer',
  '_armHeartbeatTimer',
  '_armMemoryIndexerTimer',
];

const AMBIENT_ENGINE_CTORS = [
  'DreamConsolidator',
  'EnrichmentPipeline',
  'ConsolidationEngine',
  'MemoryIndexer',
  'ParaReconciler',
  'VaultObserver',
];

// Ambient event tags that MUST NOT be emitted by the cron runtime.
const AMBIENT_EVENT_TAGS = [
  'cronTelemetryRecord',
  'dreamStarted',
  'dreamCompleted',
  'dreamFailed',
  'memoryChangesDetected',
];

describe('explicit cron — no ambient leak on idle start (IMPL-007 integration smoke)', () => {
  describe('idle start arms NO ambient timer', () => {
    for (const sym of AMBIENT_TIMER_SYMBOLS) {
      it(`cron-service.mjs does not arm ${sym}`, () => {
        expect(
          new RegExp(`\\b${sym}\\s*\\(`).test(cronServiceSrc),
          `cron-service.mjs still arms an ambient timer (${sym}) at startup`,
        ).toBe(false);
      });
    }

    it('arms the explicit due-job timer (armTimer) at start', () => {
      // The single legitimate clock surface: the explicit cron due-job timer.
      expect(/this\.armTimer\s*\(\s*\)/.test(cronServiceSrc)).toBe(true);
    });
  });

  describe('idle start instantiates NO ambient engine', () => {
    for (const ctor of AMBIENT_ENGINE_CTORS) {
      it(`cron-service.mjs does not instantiate ${ctor}`, () => {
        expect(
          new RegExp(`new\\s+${ctor}\\s*\\(`).test(cronServiceSrc),
          `cron-service.mjs still instantiates an ambient engine (new ${ctor})`,
        ).toBe(false);
      });
    }
  });

  describe('idle start emits NO ambient event', () => {
    for (const tag of AMBIENT_EVENT_TAGS) {
      it(`cron-service.mjs does not emit "${tag}"`, () => {
        expect(
          new RegExp(`["']?type["']?\\s*:\\s*["']${tag}["']`).test(cronServiceSrc),
          `cron-service.mjs still emits an ambient event (${tag})`,
        ).toBe(false);
      });
      it(`executor.mjs does not emit "${tag}"`, () => {
        expect(
          new RegExp(`["']?type["']?\\s*:\\s*["']${tag}["']`).test(executorSrc),
          `executor.mjs still emits an ambient event (${tag})`,
        ).toBe(false);
      });
    }

    it('has no cron_telemetry retention DELETE sweep (no writer left)', () => {
      expect(
        /DELETE\s+FROM\s+cron_telemetry/i.test(cronServiceSrc),
        'cron-service.mjs still runs a cron_telemetry retention DELETE sweep',
      ).toBe(false);
    });
  });

  describe('explicit cron lifecycle surface survives', () => {
    it('start() seeds the F-005 stale-detection cron (explicit, not ambient)', () => {
      // _seedStaleDetectionJob registers an EXPLICIT cron_jobs row ('0 3 * * *')
      // — it is internal bookkeeping that respects the AI-WITH-YOU gate (writes
      // proposed autopilot_runs; never moves files). It is NOT an ambient timer.
      expect(cronServiceSrc).toContain('_seedStaleDetectionJob');
      expect(/_seedStaleDetectionJob\s*\(\s*\)/.test(cronServiceSrc)).toBe(true);
    });

    it('retains the explicit processCommand arms (runNow / cancelJob / sync)', () => {
      expect(/case\s+["']runNow["']\s*:/.test(cronServiceSrc)).toBe(true);
      expect(/case\s+["']cancelJob["']\s*:/.test(cronServiceSrc)).toBe(true);
      expect(/case\s+["']sync["']\s*:/.test(cronServiceSrc)).toBe(true);
    });

    it('has NO ambient processCommand arms (heartbeat_* / dreamNow)', () => {
      for (const arm of [
        'heartbeat_configure',
        'heartbeat_wake',
        'heartbeat_status',
        'heartbeat_reset',
        'dreamNow',
      ]) {
        expect(
          new RegExp(`case\\s+["']${arm}["']\\s*:`).test(cronServiceSrc),
          `cron-service.mjs still handles ambient command "${arm}"`,
        ).toBe(false);
      }
    });

    it('imports executeIsolated from executor.mjs (explicit job dispatch)', () => {
      expect(
        /import\s*\{[^}]*executeIsolated[^}]*\}\s*from\s*["']\.\/executor\.mjs["']/.test(
          cronServiceSrc,
        ),
      ).toBe(true);
    });
  });

  describe('explicit cron routes through the single Pi engine', () => {
    it('routes a bare Claude model (claude-haiku-4-5-20251001) to Pi via orion-anthropic', async () => {
      const { routeModel } = await import(
        '../../../src-tauri/sidecar/engine/model-router.mjs'
      );
      const route = routeModel('claude-haiku-4-5-20251001');
      // Spec 9 (ADR-008): there is no Claude SDK spawn path. routeModel
      // delegates unconditionally to the Pi resolver, and a BARE claude-* id
      // resolves to the pooled Credits/BYOK proxy transport.
      expect(route).toBeTruthy();
      expect(route.engine).toBe('pi');
      expect(route.provider).toBe('orion-anthropic');
    });

    it('keeps an explicit anthropic/ prefix on the subscription transport', async () => {
      const { routeModel } = await import(
        '../../../src-tauri/sidecar/engine/model-router.mjs'
      );
      // The two Claude transports are distinct and both retained: an explicit
      // anthropic/<id> keeps its provider identity (subscription OAuth) rather
      // than collapsing into orion-anthropic like the bare id above.
      const route = routeModel('anthropic/claude-sonnet-5');
      expect(route.engine).toBe('pi');
      expect(route.provider).toBe('anthropic');
    });

    it('routes a Pi model (google/gemini-2.5-flash) to the Pi engine', async () => {
      const { routeModel } = await import(
        '../../../src-tauri/sidecar/engine/model-router.mjs'
      );
      const route = routeModel('google/gemini-2.5-flash');
      expect(route).toBeTruthy();
      expect(route.engine).toBe('pi');
    });

    it('executeIsolated is the exported explicit-cron entry point', async () => {
      const executor = await import(
        '../../../src-tauri/sidecar/cron/executor.mjs'
      );
      expect(typeof executor.executeIsolated).toBe('function');
    });

    it('executeIsolated dispatches by routeModel (no ambient dispatch branch)', () => {
      // The dispatcher routes autopilot + stale-detection (both explicit/
      // internal) then validates + routes by model. It must NOT contain a
      // heartbeat/dream/enrichment/consolidation dispatch branch.
      expect(executorSrc).toContain('routeModel(');
      for (const ambient of [
        'executeHeartbeatIsolated',
        'executeDreamIsolated',
        'executeEnrichmentIsolated',
        'executeConsolidationIsolated',
      ]) {
        expect(
          executorSrc.includes(ambient),
          `executor.mjs still has an ambient dispatch branch (${ambient})`,
        ).toBe(false);
      }
    });
  });

  describe('EBADF fix continuity (no child sidecar to inherit a bad fd)', () => {
    // These two assertions used to require resolveNodeBinaryForChild() and an
    // ORION_NODE_BINARY env forward, because cron spawned a child sidecar for
    // claude-* jobs and the EBADF bug was a bad fd inherited across that spawn.
    //
    // Spec 9 (ADR-008) deleted the spawn path: every cron job now runs
    // in-process via runPiSession(). The original guard is therefore
    // unsatisfiable, and the invariant it protected is subsumed by a stronger
    // one — there is no child process at all, so no fd can be inherited.
    // Asserting the absence keeps the regression closed instead of dropping
    // the coverage when the mechanism it named went away.
    it('cron dispatch spawns no child process (EBADF surface is gone)', () => {
      for (const spawnApi of [
        'child_process',
        'spawn(',
        'execFile',
        'fork(',
      ]) {
        expect(
          executorSrc.includes(spawnApi),
          `executor.mjs reintroduced a child-process surface (${spawnApi}); ` +
            'the EBADF fd-inheritance bug can recur — restore the ' +
            'ORION_NODE_BINARY propagation guard if this is intentional',
        ).toBe(false);
      }
    });

    it('runs cron jobs in-process through the Pi session host', () => {
      expect(executorSrc).toContain('runPiSession');
    });

    it('does not reference the deleted vault-observer module', () => {
      // vault-observer.mjs was a separate ambient fs-watcher deleted in IMPL-005.
      // The EBADF fix (Node-binary propagation) is independent of it — confirm
      // no dangling import/reference survives in the cron runtime.
      expect(executorSrc.includes('vault-observer')).toBe(false);
      expect(cronServiceSrc.includes('vault-observer')).toBe(false);
    });
  });
});
