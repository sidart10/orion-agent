#!/usr/bin/env node
/**
 * Handler size guard for src-tauri/sidecar/query/handler.mjs (helper
 * inventory: docs/architecture/query-helper-inventory.md).
 *
 * Asserts that handleQueryInternal stays at or under MAX_ORCH LOC and that
 * any PLANNED_HELPERS function declared in handler.mjs stays at or under
 * MAX_HELPER LOC. Counts non-blank,
 * non-comment-only lines inside the function body (between the opening
 * and matching closing brace). Strings and comments are tracked so braces
 * inside them do not throw off the brace-walker.
 *
 * Exit codes:
 *   0   no violations (or running with --soft when violations exist)
 *   1   violations found AND --soft not passed
 *
 * --soft: warn-only mode — violations are printed and the exit code stays 0.
 *         package.json runs the hard mode from `prebuild`
 *         (`check:handler-size`) and exposes this mode as
 *         `check:handler-size:soft`.
 *
 * --json: emit a machine-readable size report (intended for CI dashboards).
 */
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HANDLER_PATH = join(
  REPO_ROOT,
  "src-tauri/sidecar/query/handler.mjs",
);

const MAX_ORCH = 300;
const MAX_HELPER = 250;

const ORCHESTRATOR = "handleQueryInternal";

// Helper names the guard looks for inside handler.mjs. A name with no
// function declaration in that file is silently skipped — it appears in the
// report only when handler.mjs declares it.
const PLANNED_HELPERS = [
  "buildQueryContext",
  "assembleMcpServers",
  "buildPermissionContext",
  "runPiEngine",
  "runPiEngineCached",
  "runPiEngineFresh",
  "composePiToolMiddleware",
  "buildSandboxAndEnv",
  "applySessionFlags",
  "handleEngineError",
];
// Spec 9 Task 12 removed the Claude-engine helpers from this budget with the
// runtime itself: buildClaudeSdkOptions, buildSdkHooks, runClaudeEngine,
// tryStartQuery, runIteration, finalizeQuerySuccess.
// Task 15 removed two more with their modules: assembleSystemPrompt,
// setupTaskRun. buildSandboxAndEnv is RETAINED — its module survives as a
// documented dormant capability (sandboxed-mode Desktop/Documents write scope).

const args = new Set(process.argv.slice(2));
const SOFT = args.has("--soft");
const JSON_OUT = args.has("--json");

function findFunctionBodyLOC(src, fnName) {
  // Match: `function fnName(`, `async function fnName(`, or
  // `export [async] function fnName(`. We do NOT match arrow-fn
  // assignments — every helper in the plan is a named function decl.
  const pattern = new RegExp(
    `(?:^|\\n)\\s*(?:export\\s+)?(?:async\\s+)?function\\s+${fnName}\\s*\\(`,
    "g",
  );
  const m = pattern.exec(src);
  if (!m) return null;
  // The match ends at the opening `(` of the parameter list. Walk to the
  // matching `)` (multi-line signatures with default values like `deps = {}`
  // contain braces themselves), then to the function-body `{`.
  let i = m.index + m[0].length; // points at first char after `(`
  let parenDepth = 1;
  let inS = false,
    inD = false,
    inT = false,
    inLC = false,
    inBC = false;
  while (i < src.length && parenDepth > 0) {
    const c = src[i];
    const n = src[i + 1];
    if (inLC) {
      if (c === "\n") inLC = false;
      i++;
      continue;
    }
    if (inBC) {
      if (c === "*" && n === "/") {
        inBC = false;
        i += 2;
        continue;
      }
      i++;
      continue;
    }
    if (inS) {
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === "'") inS = false;
      i++;
      continue;
    }
    if (inD) {
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === '"') inD = false;
      i++;
      continue;
    }
    if (inT) {
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === "`") inT = false;
      i++;
      continue;
    }
    if (c === "/" && n === "/") {
      inLC = true;
      i += 2;
      continue;
    }
    if (c === "/" && n === "*") {
      inBC = true;
      i += 2;
      continue;
    }
    if (c === "'") {
      inS = true;
      i++;
      continue;
    }
    if (c === '"') {
      inD = true;
      i++;
      continue;
    }
    if (c === "`") {
      inT = true;
      i++;
      continue;
    }
    if (c === "(") parenDepth++;
    else if (c === ")") parenDepth--;
    i++;
  }
  if (parenDepth !== 0) return null;
  // Now skip whitespace + return-type annotations (none in JS, but safe) until `{`.
  while (i < src.length && src[i] !== "{") i++;
  if (src[i] !== "{") return null;
  const startIdx = i;
  const startLine = src.slice(0, startIdx).split("\n").length;

  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  let endIdx = -1;

  for (let j = startIdx; j < src.length; j++) {
    const c = src[j];
    const next = src[j + 1];
    const prev = src[j - 1];

    if (inLineComment) {
      if (c === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (c === "*" && next === "/") {
        inBlockComment = false;
        j++;
      }
      continue;
    }
    if (inSingle) {
      if (c === "\\") {
        j++;
        continue;
      }
      if (c === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (c === "\\") {
        j++;
        continue;
      }
      if (c === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (c === "\\") {
        j++;
        continue;
      }
      if (c === "`") inTemplate = false;
      // ${...} interpolations contribute braces; we count them so the
      // template's close-brace doesn't terminate the function. To keep
      // the parser tiny we treat `${` as opening a brace pair tracked
      // by the same depth counter.
      else if (c === "$" && next === "{") {
        depth++;
        j++;
      } else if (c === "}") {
        depth--;
      }
      continue;
    }

    if (c === "/" && next === "/") {
      inLineComment = true;
      j++;
      continue;
    }
    if (c === "/" && next === "*") {
      inBlockComment = true;
      j++;
      continue;
    }
    if (c === "'") {
      inSingle = true;
      continue;
    }
    if (c === '"') {
      inDouble = true;
      continue;
    }
    if (c === "`") {
      inTemplate = true;
      continue;
    }
    if (c === "{") {
      depth++;
      continue;
    }
    if (c === "}") {
      depth--;
      if (depth === 0) {
        endIdx = j;
        break;
      }
    }
  }

  if (endIdx === -1) return null;

  const endLine = src.slice(0, endIdx).split("\n").length;
  // Body = lines strictly between { and }, excluding blank + comment-only.
  const bodyLines = src.slice(startIdx + 1, endIdx).split("\n");
  let count = 0;
  let inBlock = false;
  for (const raw of bodyLines) {
    const line = raw.trim();
    if (!line) continue;
    if (inBlock) {
      if (line.includes("*/")) inBlock = false;
      continue;
    }
    if (line.startsWith("/*")) {
      if (!line.includes("*/")) inBlock = true;
      continue;
    }
    if (line.startsWith("//")) continue;
    if (line.startsWith("*")) continue; // continuation of JSDoc
    count++;
  }
  return { loc: count, startLine, endLine };
}

function main() {
  if (!existsSync(HANDLER_PATH)) {
    console.error(`[check-handler-size] handler not found: ${HANDLER_PATH}`);
    process.exit(SOFT ? 0 : 1);
  }
  const src = readFileSync(HANDLER_PATH, "utf8");

  const report = [];
  const violations = [];

  const orch = findFunctionBodyLOC(src, ORCHESTRATOR);
  if (!orch) {
    const msg = `[check-handler-size] ${ORCHESTRATOR}: not found`;
    if (SOFT) console.warn(msg);
    else {
      console.error(msg);
      process.exit(1);
    }
  } else {
    report.push({
      name: ORCHESTRATOR,
      kind: "orchestrator",
      loc: orch.loc,
      max: MAX_ORCH,
      ok: orch.loc <= MAX_ORCH,
      startLine: orch.startLine,
    });
    if (orch.loc > MAX_ORCH)
      violations.push(`${ORCHESTRATOR}: ${orch.loc} > ${MAX_ORCH}`);
  }

  for (const helper of PLANNED_HELPERS) {
    const r = findFunctionBodyLOC(src, helper);
    if (!r) continue; // not declared in handler.mjs
    report.push({
      name: helper,
      kind: "helper",
      loc: r.loc,
      max: MAX_HELPER,
      ok: r.loc <= MAX_HELPER,
      startLine: r.startLine,
    });
    if (r.loc > MAX_HELPER)
      violations.push(`${helper}: ${r.loc} > ${MAX_HELPER}`);
  }

  if (JSON_OUT) {
    console.log(
      JSON.stringify(
        { handler: HANDLER_PATH, report, violations, soft: SOFT },
        null,
        2,
      ),
    );
  } else {
    console.log(`[check-handler-size] ${HANDLER_PATH}`);
    for (const r of report) {
      const status = r.ok ? "OK " : "OVER";
      console.log(
        `  ${status} ${r.name.padEnd(28)} ${String(r.loc).padStart(5)} / ${r.max} (line ${r.startLine})`,
      );
    }
    if (violations.length) {
      console.error(
        `\n[check-handler-size] ${violations.length} violation(s):`,
      );
      for (const v of violations) console.error(`  ${v}`);
      if (SOFT) {
        console.warn(
          "\n[check-handler-size] --soft mode: returning 0 despite violations.",
        );
      }
    }
  }

  if (violations.length && !SOFT) process.exit(1);
}

main();
