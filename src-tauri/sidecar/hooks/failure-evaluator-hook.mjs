#!/usr/bin/env node
/**
 * Failure Evaluator Hook -- PostToolUseFailure (command) — DATA-ONLY GUARD
 * SHIM (Spec 6 C1, brief M21 / mega-plan L1033-1041).
 *
 * The model-backed evaluation moved IN-PARENT: pure logic lives in
 * hooks/failure-evaluator-core.mjs; the completion callback is bound by
 * hooks/trusted-evaluator-service.mjs to runPiCompletion (all profiles
 * 'none' — recursion-safe). Dispatch is in-process via
 * engine/pi-hook-adapter.mjs (command interception); the Claude programmatic
 * PostToolUseFailure consumer was deleted in Spec 9 Task 12.
 *
 * This subprocess entry stays registered in prompts/settings.json for
 * compatibility but carries ZERO transport — no fetch, no credentials, no
 * policy over stdin (Contract 3). It runs the deterministic guards and
 * fails OPEN ({"ok": true}).
 *
 * Input (stdin JSON): SDK PostToolUseFailure hook payload
 * Output (stdout): {"ok": true} or {"ok": false, "reason": "..."}
 */

import { evaluateFailureSignals } from './failure-evaluator-core.mjs';

// ---------------------------------------------------------------------------
// stdin reader
// ---------------------------------------------------------------------------

let inputData = '';
process.stdin.setEncoding('utf-8');
process.stdin.on('data', chunk => { inputData += chunk; });
process.stdin.on('end', async () => {
  try {
    const result = await main();
    process.stdout.write(JSON.stringify(result));
  } catch (err) {
    process.stderr.write(`[failure-evaluator-hook] Error: ${err.message}\n`);
    process.stdout.write(JSON.stringify({ ok: true }));
  }
});

async function main() {
  let input;
  try {
    input = JSON.parse(inputData);
  } catch {
    return { ok: true };
  }

  // Subprocess shape: NO completion callback — deterministic guards only,
  // fail open. The in-parent programmatic hook owns the model verdict.
  return evaluateFailureSignals(input, { complete: null });
}
