/**
 * Spec 6 (C1, brief M21) — evaluator transport boundary gates.
 *
 * (a) The mega-plan L1057 rg gate as a blocking vitest scan: the three
 *     evaluator wrapper files carry NO transport — no fetch(), no
 *     ANTHROPIC_AUTH_TOKEN read, no completeSimple. Model-backed evaluation
 *     lives in hooks/trusted-evaluator-service.mjs (in-parent, bound to
 *     runPiCompletion).
 * (b) No policy brand or credential rides shell-hook JSON: the wrapper CLI
 *     shims never read the branded RunPolicyContext (Contract 3 — a
 *     subprocess cannot hold one, and must not receive one over stdin).
 * (c) The injected callback cannot re-trigger hooks: runPiCompletion
 *     derives all-profiles-none and dispatches piAgentQuery DIRECTLY
 *     (never the lifecycle wrapper); the service never imports
 *     pi-query-lifecycle.
 * (d) Both engines are wired: build-sdk-hooks (Claude programmatic
 *     Stop/PostToolUseFailure/UserPromptSubmit — SDK 0.3.199 supports all
 *     three, OQ1) and pi-hook-adapter (in-process interception of the
 *     configured evaluator commands — never spawned on Pi).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';

const REPO_ROOT = resolve(__dirname, '..', '..', '..', '..');
const SIDECAR_ROOT = join(REPO_ROOT, 'src-tauri', 'sidecar');

const read = (rel: string) => readFileSync(join(SIDECAR_ROOT, rel), 'utf8');

const WRAPPER_FILES = [
  'hooks/capture-evaluator-hook.mjs',
  'hooks/signal-detector-hook.mjs',
  'hooks/failure-evaluator-hook.mjs',
];

describe('evaluator transport boundary (Spec 6 M21)', () => {
  it('(a) wrapper files are transport-free: no fetch(, ANTHROPIC_AUTH_TOKEN, or completeSimple', () => {
    const TRANSPORT = /fetch\(|ANTHROPIC_AUTH_TOKEN|completeSimple/;
    for (const rel of WRAPPER_FILES) {
      const source = read(rel);
      expect(
        TRANSPORT.test(source),
        `${rel} must not carry model transport (mega-plan L1057 gate)`,
      ).toBe(false);
    }
  });

  it('(b) wrapper files never touch the branded policy surface (Contract 3)', () => {
    const POLICY =
      /runPolicyContext|policyIdentity|assertTrustedRunPolicyContext|mintBackgroundRunPolicyContext/;
    for (const rel of WRAPPER_FILES) {
      expect(POLICY.test(read(rel)), `${rel} must not reference the branded policy surface`).toBe(
        false,
      );
    }
  });

  it('(c) the service callback is recursion-safe: runPiCompletion is all-profiles-none + direct piAgentQuery; the service never imports the lifecycle', () => {
    const host = read('engine/pi-session-host.mjs');
    const completionBody = host.slice(host.indexOf('export async function runPiCompletion'));
    expect(completionBody).toMatch(/toolProfile: "none"/);
    expect(completionBody).toMatch(/hookProfile: "none"/);
    expect(completionBody).toMatch(/import\("\.\/pi-session\.mjs"\)/);
    expect(completionBody).not.toMatch(/pi-query-lifecycle/);

    const service = read('hooks/trusted-evaluator-service.mjs');
    expect(service).toMatch(/runPiCompletion/);
    expect(service).toMatch(/resolvePiModelRoute/);
    expect(service).not.toMatch(/pi-query-lifecycle/);
    expect(service).not.toMatch(/fetch\(/);
  });

  it('(d) Pi dispatches the evaluators in-process', () => {
    // Spec 9 Task 12: the Claude half of this assertion read
    // query/build-sdk-hooks.mjs, deleted with the runtime. Pi is now the only
    // engine, and the trusted-evaluator boundary it shares is asserted below.
    const adapter = read('engine/pi-hook-adapter.mjs');
    expect(adapter).toMatch(/trusted-evaluator-service|evaluatorService/);
    // The three evaluator commands are recognized and dispatched in-process,
    // never spawned as child processes on Pi.
    expect(adapter).toMatch(/capture-evaluator-hook/);
    expect(adapter).toMatch(/failure-evaluator-hook/);
    expect(adapter).toMatch(/signal-detector-hook/);
  });
});
