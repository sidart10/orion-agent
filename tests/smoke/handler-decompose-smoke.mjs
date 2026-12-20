#!/usr/bin/env node
/**
 * handler-decompose-smoke.mjs — End-to-end smoke harness for TASK-101 step 5.
 *
 * ============================================================================
 * STATUS: Default = dry-run (no API calls). Real run gated behind
 *         ALLOW_SMOKE_RUN=1 environment variable.
 * ============================================================================
 *
 * Purpose: integration-level "did the contract hold end-to-end" signal for
 * TASK-102 + TASK-103 helper extractions. Spawns the real sidecar via
 * SidecarSpawner from evals/langfuse/lib/sidecar-spawner.mjs and asserts
 * each scenario's IPC event stream completes cleanly.
 *
 * Three canonical scenarios (TASK-101 step 5 spec):
 *   (a) chat-claude-haiku    Claude Haiku turn, simple prompt
 *   (b) chat-pi-gemini       Pi via Gemini Flash, simple prompt
 *   (c) autopilot-cron-unrestricted  Autopilot taskRun + cron + Unrestricted
 *
 * Assertions per scenario:
 *   - Final event in stream is type='complete' (no error as terminal event)
 *   - Zero error events anywhere in stream
 *   - Every toolStart has a matching toolComplete with the same id (no
 *     orphaned spans)
 *   - For (c): no permissionRequest events for this tool-free prompt
 *
 *
 * ============================================================================
 * USAGE
 * ============================================================================
 *
 *   npm run test:smoke                       # dry-run, lists scenarios, exit 0
 *   ALLOW_SMOKE_RUN=1 npm run test:smoke     # real execution against live APIs
 *   npm run test:smoke -- --scenario=<name>  # NOT_IMPLEMENTED in skeleton
 *
 * Environment requirements (real-run mode only):
 *
 *   Scenario (a) chat-claude-haiku    ANTHROPIC_API_KEY
 *   Scenario (b) chat-pi-gemini       ANTHROPIC_API_KEY + PROXY_URL +
 *                                     DEVICE_ID (Pi routes through Worker proxy)
 *   Scenario (c) autopilot-cron-unrestricted ANTHROPIC_API_KEY
 *
 * Optional (improves observability):
 *   LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY  — trace upload
 *
 * If a scenario's required env vars are missing, it is SKIPPED (logged) but
 * does NOT fail the run. The run only fails if a scenario's assertions
 * actually fire.
 *
 *
 * ============================================================================
 * KNOWN LIMITATION (scenario b)
 * ============================================================================
 *
 * SidecarSpawner today only forwards ANTHROPIC_API_KEY + Langfuse keys into
 * the spawned sidecar's env. For Pi routes (google/gemini-2.5-flash) the
 * sidecar also needs PROXY_URL + DEVICE_ID (or GEMINI_API_KEY for BYOK).
 * Until SidecarSpawner is extended to forward Pi env vars, scenario (b) will
 * SKIP in real-run mode even when PROXY_URL is set in the harness's own
 * process.env, because the spawner won't pass it through. This is intentional
 * — the alternative is reaching into SidecarSpawner's spawn env to extend it,
 * which is a cross-cutting change better made in its own commit.
 *
 * Workaround for now: scenarios (a) + (c) cover Claude SDK end-to-end paths.
 * Pi-engine paths are covered exhaustively at the unit level in
 * tests/unit/sidecar/query/run-pi-engine.spec.ts (per the AUDIT_v2 Phoenix
 * invariant mapping).
 *
 *
 * ============================================================================
 * EXIT CODES
 * ============================================================================
 *
 *   0   dry-run completed OR all real scenarios passed/skipped (no fails)
 *   1   one or more real scenarios FAILED
 *   2   real run requested without ALLOW_SMOKE_RUN=1
 */

import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { SidecarSpawner } from '../../evals/langfuse/lib/sidecar-spawner.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SIDECAR_DIR = join(REPO_ROOT, 'src-tauri/sidecar');

const SCENARIOS = [
  {
    name: 'chat-claude-haiku',
    description: 'Claude Haiku, simple "Say hello", no tools',
    requiresEnv: ['ANTHROPIC_API_KEY'],
    prompt: 'Say hello in one short sentence.',
    options: {
      model: 'claude-haiku-4-5-20251001',
      sessionType: 'chat',
      maxTurns: 2,
    },
    expectations: {
      lastEventType: 'complete',
      noErrors: true,
      pairedTools: true,
      noPermissionRequest: false, // chat mode may legitimately prompt
    },
  },
  {
    name: 'chat-pi-gemini',
    description: 'Pi via Gemini Flash, simple "Say hello"',
    requiresEnv: ['ANTHROPIC_API_KEY', 'PROXY_URL', 'DEVICE_ID'],
    prompt: 'Say hello in one short sentence.',
    options: {
      model: 'google/gemini-2.5-flash',
      sessionType: 'chat',
      maxTurns: 2,
    },
    expectations: {
      lastEventType: 'complete',
      noErrors: true,
      pairedTools: true,
      noPermissionRequest: false,
    },
    knownLimitation:
      'SidecarSpawner does not forward PROXY_URL/DEVICE_ID; scenario will skip until spawner is extended.',
  },
  {
    name: 'autopilot-cron-unrestricted',
    description: 'Autopilot taskRun in cron mode with Unrestricted access',
    requiresEnv: ['ANTHROPIC_API_KEY'],
    prompt: 'Hello from autopilot cron mode.',
    options: {
      model: 'claude-haiku-4-5-20251001',
      sessionType: 'cron',
      accessMode: 'unrestricted',
      paraTaskId: 'task_smoke_autopilot_001',
      agentId: 'agent_smoke_general',
      source: 'autopilot',
      maxTurns: 2,
    },
    expectations: {
      lastEventType: 'complete',
      noErrors: true,
      pairedTools: true,
      noPermissionRequest: true,
    },
  },
];

function checkEnv(scenario) {
  const missing = scenario.requiresEnv.filter((k) => !process.env[k]);
  return { ok: missing.length === 0, missing };
}

function printDryRun() {
  process.stdout.write('# handler-decompose-smoke (dry-run)\n');
  process.stdout.write(`# ${SCENARIOS.length} scenarios defined:\n\n`);
  for (const s of SCENARIOS) {
    const envCheck = checkEnv(s);
    const status = envCheck.ok
      ? '[env OK]    '
      : `[missing: ${envCheck.missing.join(',')}]`;
    process.stdout.write(
      `  ${s.name.padEnd(28)} ${status.padEnd(40)} ${s.description}\n`,
    );
    if (s.knownLimitation) {
      process.stdout.write(`    note: ${s.knownLimitation}\n`);
    }
  }
  process.stdout.write('\nTo execute: ALLOW_SMOKE_RUN=1 npm run test:smoke\n');
  process.stdout.write(`Sidecar:    ${SIDECAR_DIR}\n\n`);
}

/**
 * Assert expectations on a SidecarQueryResult. Throws on first failure.
 */
function assertExpectations(result, expectations, scenarioName) {
  const events = result.events || [];

  if (expectations.lastEventType) {
    const last = events[events.length - 1];
    if (!last || last.type !== expectations.lastEventType) {
      throw new Error(
        `${scenarioName}: expected last event type='${expectations.lastEventType}', ` +
          `got '${last?.type || '<none>'}'`,
      );
    }
  }

  if (expectations.noErrors) {
    const errors = events.filter((e) => e.type === 'error');
    if (errors.length > 0) {
      throw new Error(
        `${scenarioName}: expected no error events, got ${errors.length} ` +
          `(first: ${JSON.stringify(errors[0]).slice(0, 200)})`,
      );
    }
  }

  if (expectations.pairedTools) {
    const starts = new Map();
    for (const e of events) {
      if (e.type === 'toolStart') starts.set(e.id, e);
      else if (e.type === 'toolComplete') starts.delete(e.id);
    }
    if (starts.size > 0) {
      const orphanIds = [...starts.keys()].join(', ');
      throw new Error(
        `${scenarioName}: ${starts.size} orphan toolStart event(s) without ` +
          `matching toolComplete (ids: ${orphanIds})`,
      );
    }
  }

  if (expectations.noPermissionRequest) {
    const prompts = events.filter((e) => e.type === 'permissionRequest');
    if (prompts.length > 0) {
      throw new Error(
        `${scenarioName}: expected no permissionRequest events, ` +
          `got ${prompts.length}`,
      );
    }
  }
}

async function runScenario(scenario) {
  const spawner = new SidecarSpawner({
    sidecarDir: SIDECAR_DIR,
    projectDir: REPO_ROOT,
    anthropicApiKey: process.env.ANTHROPIC_API_KEY,
    langfusePublicKey: process.env.LANGFUSE_PUBLIC_KEY,
    langfuseSecretKey: process.env.LANGFUSE_SECRET_KEY,
    langfuseBaseUrl: process.env.LANGFUSE_BASE_URL,
  });

  try {
    await spawner.start();
    const result = await spawner.sendQuery(scenario.prompt, scenario.options);
    assertExpectations(result, scenario.expectations, scenario.name);
    return { status: 'pass', durationMs: result.durationMs, costUsd: result.costUsd };
  } finally {
    try {
      await spawner.close();
    } catch (closeErr) {
      // close errors are non-fatal at this layer; surface for observability
      process.stderr.write(
        `  warn: spawner.close() failed for ${scenario.name}: ${closeErr.message}\n`,
      );
    }
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const args = new Set(argv);

  // Mode resolution:
  //   --dry-run        → dry-run (explicit)
  //   --run + env=1    → real
  //   --run + env≠1    → refuse with exit 2 (user asked but didn't authorize)
  //   env=1 (no flag)  → real
  //   neither          → dry-run (default)
  const explicitDryRun = args.has('--dry-run');
  const explicitRunRequest = args.has('--run');
  const envAuthorizes = process.env.ALLOW_SMOKE_RUN === '1';

  if (explicitRunRequest && !envAuthorizes && !explicitDryRun) {
    process.stderr.write(
      'refusing to run smoke scenarios: --run requires ALLOW_SMOKE_RUN=1.\n',
    );
    process.exit(2);
  }

  const realRun = !explicitDryRun && envAuthorizes;

  if (!realRun) {
    printDryRun();
    process.exit(0);
  }

  process.stdout.write('# handler-decompose-smoke (real run)\n\n');
  const results = [];

  for (const scenario of SCENARIOS) {
    const envCheck = checkEnv(scenario);
    if (!envCheck.ok) {
      process.stdout.write(
        `SKIP  ${scenario.name.padEnd(28)} missing: ${envCheck.missing.join(', ')}\n`,
      );
      results.push({ scenario: scenario.name, status: 'skipped' });
      continue;
    }

    const start = Date.now();
    try {
      const r = await runScenario(scenario);
      const elapsed = Date.now() - start;
      process.stdout.write(
        `PASS  ${scenario.name.padEnd(28)} ${elapsed}ms` +
          (r.costUsd ? ` ($${r.costUsd.toFixed(4)})` : '') +
          '\n',
      );
      results.push({ scenario: scenario.name, status: 'pass', durationMs: elapsed });
    } catch (err) {
      const elapsed = Date.now() - start;
      process.stdout.write(
        `FAIL  ${scenario.name.padEnd(28)} ${elapsed}ms — ${err.message}\n`,
      );
      results.push({
        scenario: scenario.name,
        status: 'fail',
        error: err.message,
        durationMs: elapsed,
      });
    }
  }

  const passed = results.filter((r) => r.status === 'pass').length;
  const skipped = results.filter((r) => r.status === 'skipped').length;
  const failed = results.filter((r) => r.status === 'fail').length;

  process.stdout.write(
    `\nSummary: ${passed} passed, ${skipped} skipped, ${failed} failed ` +
      `(${SCENARIOS.length} total)\n`,
  );

  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  process.stderr.write(`fatal: ${err.message}\n`);
  if (err.stack) process.stderr.write(`${err.stack}\n`);
  process.exit(1);
});

export { SCENARIOS, checkEnv, assertExpectations, runScenario };
