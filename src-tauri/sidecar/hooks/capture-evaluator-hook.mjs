#!/usr/bin/env node
/**
 * Capture Evaluator Hook -- Stop (command) — DATA-ONLY GUARD SHIM
 * (Spec 6 C1, brief M21 / mega-plan L1033-1041).
 *
 * The model-backed evaluation moved IN-PARENT: pure logic lives in
 * hooks/capture-evaluator-core.mjs; the completion callback is bound by
 * hooks/trusted-evaluator-service.mjs to runPiCompletion (all profiles
 * 'none' — recursion-safe). Dispatch is in-process via
 * engine/pi-hook-adapter.mjs (command interception); the Claude programmatic
 * Stop consumer was deleted in Spec 9 Task 12.
 *
 * This subprocess entry stays registered in prompts/settings.json for
 * compatibility but carries ZERO transport — no fetch, no credentials, no
 * policy over stdin (Contract 3). It runs the deterministic guards and
 * fails OPEN ({"ok": true}); the in-parent verdict comes from
 * TrustedEvaluatorService.evaluateCapture, dispatched by
 * engine/pi-hook-adapter.mjs.
 *
 * Session context markers preserved for the guard shim contract:
 * reads ORION_SESSION_TYPE and ORION_ACTIVE_PROJECT_NAME from process.env
 * (set per-query by handler.mjs) — threaded to the core for prompt
 * construction parity if a future caller supplies a completion callback.
 *
 * Input (stdin JSON): SDK Stop hook payload
 * Output (stdout): {"ok": true} or {"ok": false, "reason": "..."}
 */

import { evaluateCaptureSignals } from './capture-evaluator-core.mjs';

// ---------------------------------------------------------------------------
// stdin reader (matches session-briefing-hook pattern)
// ---------------------------------------------------------------------------

let inputData = '';
process.stdin.setEncoding('utf-8');
process.stdin.on('data', chunk => { inputData += chunk; });
process.stdin.on('end', async () => {
  try {
    const result = await main();
    process.stdout.write(JSON.stringify(result));
  } catch (err) {
    process.stderr.write(`[capture-evaluator-hook] Error: ${err.message}\n`);
    // Fail open -- captures are nice-to-have
    process.stdout.write(JSON.stringify({ ok: true }));
  }
});

/**
 * Read session type from environment. handler.mjs sets ORION_SESSION_TYPE
 * from QueryOptions.sessionType on each query. Defaults to 'ad-hoc'.
 */
function getSessionContext() {
  const sessionType = process.env.ORION_SESSION_TYPE || 'ad-hoc';
  const projectName = process.env.ORION_ACTIVE_PROJECT_NAME || '';
  return { sessionType, projectName };
}

async function main() {
  let input;
  try {
    input = JSON.parse(inputData);
  } catch {
    return { ok: true };
  }

  const { sessionType, projectName } = getSessionContext();
  // Subprocess shape: NO completion callback — deterministic guards only,
  // fail open. TrustedEvaluatorService.evaluateCapture owns the model verdict.
  return evaluateCaptureSignals(input, {
    complete: null,
    sessionType,
    projectName,
  });
}
