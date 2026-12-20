#!/usr/bin/env node
/**
 * Validation script for the continuity harness.
 *
 * Single command that checks the continuity harness is healthy. Each gate runs
 * one focused vitest invocation (or a non-vitest check) and reports pass/fail.
 * The script exits 0 only when every gate passes.
 * On failure the last line of stdout names which gate failed, for grep-ability.
 *
 * Usage:
 *   node scripts/check-harness-continuity.mjs
 *   npm run harness:check
 *
 * Exit codes:
 *   0  HARNESS GREEN — every gate passed
 *   1  HARNESS RED  — at least one gate failed (last stdout line names the gate)
 *
 * Node version: requires Node 22.x. Gate 1 fails fast if the major version is
 * not 22 (matches .nvmrc and the better-sqlite3 ABI pin documented in the
 * Testing section of AGENTS.md).
 */

import { spawnSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, "..");

// ANSI colors — disabled when NO_COLOR is set.
const noColor = Boolean(process.env.NO_COLOR);
const C = {
  reset: noColor ? "" : "\x1b[0m",
  green: noColor ? "" : "\x1b[32m",
  red: noColor ? "" : "\x1b[31m",
  dim: noColor ? "" : "\x1b[2m",
  bold: noColor ? "" : "\x1b[1m",
};

// ---------------------------------------------------------------------------
// Gate registry
// ---------------------------------------------------------------------------

/**
 * Each gate is either:
 *   - kind: "vitest"  → run `npx vitest run <files>` and assert exit 0
 *   - kind: "node"    → run `node <script>` and assert exit 0
 *   - kind: "custom"  → run a synchronous JS function returning {ok, detail}
 *
 * The label is the human-readable gate name printed in the report and used
 * in the "HARNESS RED — gate N failed: <label>" failure line.
 */
const GATES = [
  {
    label: "Node 22 enforcement",
    kind: "custom",
    run: checkNodeVersion,
  },
  {
    label: "Continuity primitives (schema/store/formatter/extractors)",
    kind: "vitest",
    files: ["tests/unit/sidecar/continuity/"],
  },
  // Pi compaction continuity has no gate of its own: the
  // "Pi cross-engine + compaction + subagent continuity" gate below covers it
  // (tests/unit/sidecar/engine/pi-session.spec.ts).
  {
    label: "Stale-session structured recovery",
    kind: "vitest",
    files: [
      "tests/unit/sidecar/conversation-context.spec.ts",
      "tests/unit/sidecar/conversation-context-persistence.spec.ts",
    ],
  },
  {
    label: "Lifecycle hook structured continuity",
    kind: "vitest",
    files: ["tests/unit/sidecar/hook-sdk-alignment-phases-1-3-4-7.spec.ts"],
  },
  {
    label: "Pi cross-engine + compaction + subagent continuity",
    kind: "vitest",
    files: [
      "tests/unit/sidecar/engine/pi-session.spec.ts",
      "tests/unit/sidecar/engine/pi-subagent-runner.spec.ts",
      "tests/unit/sidecar/engine/pi-session-manager.spec.ts",
      "tests/unit/sidecar/query/run-pi-engine.spec.ts",
    ],
  },
  {
    label: "Cleanup + retention (deleteContinuity)",
    kind: "vitest",
    files: ["tests/unit/sidecar/sdk-runner-cleanup.spec.ts"],
  },
  {
    label: "UI structured payload tolerance",
    kind: "vitest",
    files: ["tests/unit/hooks/useNotificationListener.spec.ts"],
  },
  // There is no compact-boundary gate: the sidecar emits no compactBoundary
  // event, so there is nothing to check.
];

// ---------------------------------------------------------------------------
// Custom gate implementations
// ---------------------------------------------------------------------------

/**
 * Gate 1: ensure Node 22.x is the active runtime.
 *
 * better-sqlite3 native ABI is built for Node 22 (per .nvmrc + AGENTS.md);
 * running tests under any other major silently fails migration / DB suites
 * with NODE_MODULE_VERSION mismatches. Refusing to run is the right call.
 */
function checkNodeVersion() {
  const raw = process.version; // e.g. "v22.22.3"
  const major = Number(raw.replace(/^v/, "").split(".")[0]);
  if (major === 22) {
    return { ok: true, detail: raw };
  }
  return {
    ok: false,
    detail: `Node ${raw} — expected v22.x. Run 'nvm use' first.`,
  };
}

// ---------------------------------------------------------------------------
// Gate runners
// ---------------------------------------------------------------------------

function runVitestGate(files) {
  // We capture stdout/stderr so we can pluck out the test-summary line for
  // the report. The full output is suppressed unless the gate fails (in which
  // case we dump it so the user can diagnose).
  const res = spawnSync(
    "npx",
    ["vitest", "run", ...files],
    {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env: process.env,
      // 10 minutes hard cap — single gate should never come close to this.
      timeout: 10 * 60 * 1000,
    },
  );

  // Extract the "Tests:  N passed (N)" line from the vitest summary.
  const stdout = (res.stdout || "") + (res.stderr || "");
  const stripAnsi = (s) =>
    s.replace(/\x1B\[[0-9;]*[A-Za-z]/g, "");
  const plain = stripAnsi(stdout);
  // Match lines like "Tests       136 passed (136)" or "Tests   2 failed | 8 passed (10)"
  const summaryMatch = plain.match(
    /Tests\s+(?:[\d]+ failed[^\n]*\|\s*)?(\d+) (?:passed|failed)[^\n]*/,
  );
  const summary = summaryMatch ? summaryMatch[0].trim() : null;

  const ok = res.status === 0;
  return {
    ok,
    detail: summary || (ok ? "ran" : "exited non-zero"),
    fullOutput: ok ? "" : stdout,
  };
}

function runCustomGate(fn) {
  try {
    const out = fn();
    return { ok: !!out.ok, detail: out.detail || "", fullOutput: "" };
  } catch (e) {
    return {
      ok: false,
      detail: `unexpected error: ${e?.message || e}`,
      fullOutput: e?.stack || "",
    };
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function pad(n, width) {
  const s = String(n);
  return s.length >= width ? s : " ".repeat(width - s.length) + s;
}

async function main() {
  const total = GATES.length;
  const results = [];

  for (let i = 0; i < GATES.length; i++) {
    const gate = GATES[i];
    const index = i + 1;
    const prefix = `[${pad(index, 2)}/${total}]`;
    const label = gate.label;

    let result;
    if (gate.kind === "vitest") {
      result = runVitestGate(gate.files);
    } else if (gate.kind === "node") {
      const res = spawnSync("node", [gate.script], {
        cwd: REPO_ROOT,
        encoding: "utf8",
        env: process.env,
        timeout: 10 * 60 * 1000,
      });
      result = {
        ok: res.status === 0,
        detail: res.status === 0 ? "ok" : `exited ${res.status}`,
        fullOutput: res.status === 0 ? "" : (res.stdout || "") + (res.stderr || ""),
      };
    } else if (gate.kind === "custom") {
      result = runCustomGate(gate.run);
    } else {
      result = { ok: false, detail: `unknown gate kind: ${gate.kind}`, fullOutput: "" };
    }

    results.push({ index, label, result });

    const labelPad = label.length >= 55 ? label : label + " ".repeat(55 - label.length);
    if (result.ok) {
      console.log(
        `${prefix} ${labelPad} ${C.green}OK${C.reset}  ${C.dim}${result.detail}${C.reset}`,
      );
    } else {
      console.log(
        `${prefix} ${labelPad} ${C.red}FAIL${C.reset} ${C.dim}${result.detail}${C.reset}`,
      );
      // Dump the captured output for the failing gate so the user can diagnose
      // without re-running. Keep it under stderr so stdout-grepping for the
      // last line ("HARNESS RED — ...") still works.
      if (result.fullOutput) {
        process.stderr.write("\n--- failing gate output ---\n");
        process.stderr.write(result.fullOutput);
        process.stderr.write("\n--- end failing gate output ---\n\n");
      }

      // A failing gate does not stop the run. The remaining gates still run so
      // a single run surfaces ALL failing gates, then the script exits 1 at the
      // end with the FIRST failure named on the last line of stdout.
    }
  }

  // Final summary
  const firstFail = results.find((r) => !r.result.ok);
  console.log("");
  if (!firstFail) {
    console.log(
      `${C.bold}${C.green}HARNESS GREEN${C.reset} — all ${total} gates pass`,
    );
    process.exit(0);
  } else {
    const failCount = results.filter((r) => !r.result.ok).length;
    const plural = failCount === 1 ? "gate" : "gates";
    console.log(
      `${C.bold}${C.red}HARNESS RED${C.reset} — ${failCount} ${plural} failed`,
    );
    // Last line is grep-friendly: "HARNESS RED — gate <N> failed: <label>"
    console.log(
      `HARNESS RED — gate ${firstFail.index} failed: ${firstFail.label}`,
    );
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(`[check-harness-continuity] FATAL: ${err?.message || err}`);
  console.error(err?.stack || "");
  process.exit(1);
});
