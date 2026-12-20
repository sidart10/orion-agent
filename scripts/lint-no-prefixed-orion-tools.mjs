#!/usr/bin/env node
/**
 * lint-no-prefixed-orion-tools.mjs
 *
 * VAL-E1 regression guard: prevents reintroduction of prefixed internal MCP
 * tool names. The hardcoded-Pi/MCP collision set is derived by
 * scripts/lib/tool-collision-policy.mjs during tools-catalog generation.
 *
 * Why this exists: The Pi engine dedup loop (`existingNames` in src-tauri/sidecar/engine/pi-tools.mjs)
 * keeps a Set of registered tool names and SKIPS any bridged MCP tool whose
 * base name (the segment after the last `__`) is already taken by a direct Pi
 * ToolDefinition. The dedup keeps the bare-name variant and DROPS the prefixed
 * one. Prompt authors should declare bare internal names everywhere; generated
 * collision metadata keeps the current known collision set honest.
 *
 * VAL-A1 cleaned up the 8 existing prompt-side references. This lint prevents regression.
 *
 * Scope (SCAN_DIRS, LINT_EXTENSIONS, EXCLUDE_FRAGMENTS and ALLOWLIST below):
 *   Scans: prompts/agents/, prompts/commands/, prompts/skills/, prompts/system/,
 *          prompts/system-reminders/ (a scan directory that does not exist is skipped)
 *   Skips: any path containing .legacy; per-file pattern exemptions in ALLOWLIST
 *   File types: .md, .yaml, .yml, .json
 *
 * Usage:
 *   node scripts/lint-no-prefixed-orion-tools.mjs           # scan current tree; exit 0/1
 *   node scripts/lint-no-prefixed-orion-tools.mjs --self-test  # write banned string to a temp file,
 *                                                           #   confirm lint catches it, exit 0/1
 *   node scripts/lint-no-prefixed-orion-tools.mjs --check FILE # scan a single file (debug helper)
 *
 * Exit codes:
 *   0 — clean (no banned patterns found)
 *   1 — one or more violations OR self-test failure
 *
 * Related: docs/architecture/cron-engine-routing.md → "Known Constraints" #2
 */

import { readFileSync, readdirSync, statSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  BANNED_PATTERNS,
  validateToolRefs,
} from './lib/tool-name-validation.mjs';

const REPO_ROOT = join(fileURLToPath(import.meta.url), '..', '..');
const CROSS_ENGINE_MANIFEST = JSON.parse(
  readFileSync(join(REPO_ROOT, 'src', 'lib', 'generated', 'cross-engine-tools.json'), 'utf8'),
);

// ── Configuration ────────────────────────────────────────────────────────────
// Directories to scan (relative to repo root).
// F-006b (IMPL-004): added prompts/system + prompts/system-reminders (previously-blind spots).
// Explicit SKIP: the auto-generated TS agent registry under src/lib/agents/ is built from
// prompts/agents/*/config.yaml (npm run generate:agents). Source-of-truth is covered by
// prompts/agents scan; do NOT add it to SCAN_DIRS or drift would be double-counted.
const SCAN_DIRS = [
  'prompts/agents',
  'prompts/commands',
  'prompts/skills',
  'prompts/system',
  'prompts/system-reminders',
];

// File extensions to lint.
// F-006b: .json is linted so a prefixed ref added in any .json under the scan
// directories fails (only the per-file ALLOWLIST patterns are exempt).
const LINT_EXTENSIONS = new Set(['.md', '.yaml', '.yml', '.json']);

// Path fragments that exclude a file from linting.
const EXCLUDE_FRAGMENTS = ['/.legacy/'];

// ── ALLOWLIST ────────────────────────────────────────────────────────────────
// F-006b (IMPL-004): files that INTENTIONALLY contain banned patterns because they
// document the banned forms as anti-examples, namespace references, or alias-mapping
// tables. Each entry exempts ONLY the patterns listed in `banned_patterns_exempted` —
// any OTHER banned pattern appearing in the same file is still a violation.
//
// Match keys are file paths relative to repo root.
const ALLOWLIST = [
  {
    file: 'prompts/system-reminders/pi-mcp-proxy-translation.md',
    reason: 'IMPL-002 drift report classification: DOCUMENTATION — this reminder TEACHES the Pi translation rule by inlining the banned prefixed forms (mcp__orion__*, mcp__canvas__*, mcp__orion-tools__*) and the specific mcp__orion__knowledge_search collision case as anti-examples that Pi sessions must rewrite. Rewriting the file would defeat its purpose. (6 refs)',
    banned_patterns_exempted: [
      'mcp__orion__knowledge_search',
      'mcp__orion__*',
      'mcp__canvas__*',
      'mcp__orion-tools__*',
    ],
  },
  {
    file: 'prompts/system-reminders/para-entity-templates.md',
    reason: 'IMPL-002 drift report classification: DOCUMENTATION — system reminder cites mcp__orion__manage_entity in its trigger-condition declaration (machine-readable condition line, not authoring guidance). (1 ref)',
    banned_patterns_exempted: [
      'mcp__orion__*',
    ],
  },
  {
    file: 'prompts/system-reminders/project-detection.md',
    reason: 'IMPL-002 drift report classification: DOCUMENTATION — system reminder cites mcp__orion__manage_entity inside backticks as the create-path syntax it teaches the agent to invoke. (1 ref)',
    banned_patterns_exempted: [
      'mcp__orion__*',
    ],
  },
  // F-006b IMPL-008 (2026-05-22) — English-language uses of "recall" that the
  // legacy-alias regex catches as false positives.
  // The `recall` regex (BANNED_PATTERNS in ./lib/tool-name-validation.mjs) anchors
  // on backtick/comma/paren/bullet boundaries to
  // reduce false positives but cannot distinguish "image-first recall artifacts"
  // (prose) from a code-fence tool reference. Allowlist as DOCUMENTATION.
  {
    file: 'prompts/system/05-memory-and-recall.md',
    reason: 'IMPL-008 drift-sweep: file TITLE is "System Prompt: Memory and Recall"; body uses "recall" 3x as an English noun/verb (line 3: "How Orion recognizes recall cues"; line 21: "explicit recall typically uses"; line 104: "are all recall cues"). The file teaches the recall *concept* — it never references "recall" as a tool name. The canonical tool used in this file is `orion knowledge search` (CLI) / `knowledge_search` (MCP). (3 refs)',
    banned_patterns_exempted: [
      'recall',
    ],
  },
  {
    file: 'prompts/skills/canvas-bridge/SKILL.md',
    reason: 'DOCUMENTATION — canvas-bridge teaches the OrionBridge `window.orion.tools.invoke({ name, args })` API using the canonical action-dispatched `mcp__canvas__canvas` name. Exempt only the canvas namespace; removed split-name patterns remain enforced.',
    banned_patterns_exempted: [
      'mcp__canvas__*',
    ],
  },
  {
    file: 'prompts/skills/skill-creator/references/orion-tool-surface.md',
    reason: 'DOCUMENTATION — skill-creator (the canonical skill-authoring reference, added 2026-06-19) TEACHES the bare-tool-name rule by showing the prefixed forms as anti-examples: the `mcp__orion__knowledge_search` collision case (the one tool the Pi dedup loop actually drops) and a generic `mcp__orion__*` "WRONG" allowed-tools block. Rewriting the file to omit the literal banned tokens would gut the lesson — same role as the orion-help namespace docs and the pi-mcp-proxy-translation reminder. Exempt ONLY the two prefixed-orion patterns it cites; mcp__canvas__*, mcp__orion-tools__*, recall, remember_memory stay enforced for this file.',
    banned_patterns_exempted: [
      'mcp__orion__knowledge_search',
      'mcp__orion__*',
    ],
  },
];

// Build a fast lookup map: relative-path → Set<banned_pattern_id>.
const ALLOWLIST_BY_FILE = new Map(
  ALLOWLIST.map(entry => [entry.file, new Set(entry.banned_patterns_exempted)]),
);

// ── CLI args ─────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const SELF_TEST = args.includes('--self-test');
const CHECK_INDEX = args.indexOf('--check');
const CHECK_FILE = CHECK_INDEX !== -1 ? args[CHECK_INDEX + 1] : null;

// ── Core lint logic ──────────────────────────────────────────────────────────
function shouldLintFile(absPath) {
  if (EXCLUDE_FRAGMENTS.some(frag => absPath.includes(frag))) return false;
  const lastDot = absPath.lastIndexOf('.');
  if (lastDot === -1) return false;
  const ext = absPath.slice(lastDot).toLowerCase();
  return LINT_EXTENSIONS.has(ext);
}

function lintFileDetailed(absPath) {
  const violations = [];
  const warnings = [];
  let content;
  try {
    content = readFileSync(absPath, 'utf8');
  } catch (err) {
    // Unreadable files are not violations; surface as stderr warning instead.
    process.stderr.write(`WARN: could not read ${absPath}: ${err.message}\n`);
    return { violations, warnings };
  }

  // ALLOWLIST consultation: look up by repo-relative path so the keys in ALLOWLIST
  // entries stay portable across machines (REPO_ROOT differs per checkout).
  // For ad-hoc `--check FILE` runs the path may not be under REPO_ROOT; in that
  // case `relative()` returns a value that simply won't match any ALLOWLIST key,
  // so the file is treated as non-exempt (strictest behaviour).
  const relPath = relative(REPO_ROOT, absPath);
  const exemptIds = ALLOWLIST_BY_FILE.get(relPath); // Set<string> | undefined

  const lines = content.split('\n');
  for (const { id, pattern, reason } of BANNED_PATTERNS) {
    // Skip ONLY the patterns explicitly listed for this file in the ALLOWLIST.
    // Other banned patterns in the same file still fail — IMPL-004 acceptance criterion:
    // "Allowlist enforcement: file must skip ONLY explicit banned_patterns_exempted matches —
    //  fresh violations in that file (banned patterns NOT in the exempt list) MUST still fail".
    if (exemptIds && exemptIds.has(id)) continue;

    // Reset regex state for global flag.
    pattern.lastIndex = 0;
    for (let i = 0; i < lines.length; i++) {
      if (pattern.test(lines[i])) {
        violations.push({ file: absPath, line: i + 1, reason });
      }
      pattern.lastIndex = 0;
    }
  }

  const validation = validateToolRefs(content, CROSS_ENGINE_MANIFEST, {
    filePath: absPath,
  });
  for (const error of validation.errors) {
    violations.push({
      file: absPath,
      line: error.line,
      reason: error.reason,
    });
  }
  for (const warning of validation.warnings) {
    warnings.push({
      file: absPath,
      line: warning.line,
      reason: warning.reason,
    });
  }
  return { violations, warnings };
}

function lintFile(absPath) {
  return lintFileDetailed(absPath).violations;
}

function walkDir(dir) {
  const files = [];
  let entries;
  try {
    entries = readdirSync(dir);
  } catch (err) {
    // Missing scan dir is not fatal — just skip it.
    return files;
  }
  for (const entry of entries) {
    const fullPath = join(dir, entry);
    let stat;
    try {
      stat = statSync(fullPath);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      if (EXCLUDE_FRAGMENTS.some(frag => fullPath.includes(frag.replace(/\//g, '')))) continue;
      files.push(...walkDir(fullPath));
    } else if (stat.isFile() && shouldLintFile(fullPath)) {
      files.push(fullPath);
    }
  }
  return files;
}

function runLint() {
  const allViolations = [];
  const allWarnings = [];
  let totalFiles = 0;

  for (const relDir of SCAN_DIRS) {
    const absDir = join(REPO_ROOT, relDir);
    const files = walkDir(absDir);
    totalFiles += files.length;
    for (const file of files) {
      const result = lintFileDetailed(file);
      allViolations.push(...result.violations);
      allWarnings.push(...result.warnings);
    }
  }

  for (const w of allWarnings) {
    const rel = relative(REPO_ROOT, w.file);
    process.stdout.write(`WARN ${rel}:${w.line}: ${w.reason}\n`);
  }

  if (allViolations.length > 0) {
    for (const v of allViolations) {
      const rel = relative(REPO_ROOT, v.file);
      process.stderr.write(`${rel}:${v.line}: ${v.reason}\n`);
    }
    process.stderr.write(`\nVAL-E1 lint FAILED: ${allViolations.length} violation(s) across ${totalFiles} scanned file(s).\n`);
    return 1;
  }

  const warningSuffix = allWarnings.length > 0
    ? `; ${allWarnings.length} proxy-only warning(s)`
    : '';
  process.stdout.write(`VAL-E1 lint OK: scanned ${totalFiles} file(s) in ${SCAN_DIRS.join(', ')}; no banned patterns or unresolved tool declarations found${warningSuffix}.\n`);
  return 0;
}

// ── Single-file check mode (debug helper) ────────────────────────────────────
function runCheck(filePath) {
  const abs = filePath.startsWith('/') ? filePath : join(process.cwd(), filePath);
  const { violations, warnings } = lintFileDetailed(abs);
  for (const w of warnings) {
    process.stdout.write(`WARN ${w.file}:${w.line}: ${w.reason}\n`);
  }
  if (violations.length > 0) {
    for (const v of violations) {
      process.stderr.write(`${v.file}:${v.line}: ${v.reason}\n`);
    }
    return 1;
  }
  process.stdout.write(`${abs}: clean\n`);
  return 0;
}

// ── Self-test mode ───────────────────────────────────────────────────────────
// Writes a temp .md file containing the banned string and confirms lintFile catches it.
// Returns 0 if the lint catches the planted violation, 1 otherwise.
function runSelfTest() {
  const tmp = mkdtempSync(join(tmpdir(), 'orion-val-e1-selftest-'));
  let exitCode = 1;
  try {
    const fixturePath = join(tmp, 'planted-violation.md');
    writeFileSync(
      fixturePath,
      [
        '---',
        'name: test-agent',
        'tools:',
        '  - mcp__orion__knowledge_search',
        '---',
        '',
        'This agent has a planted banned string.',
      ].join('\n'),
      'utf8',
    );

    const violations = lintFile(fixturePath);

    if (violations.length === 0) {
      process.stderr.write('SELF-TEST FAILED: lint did not catch planted "mcp__orion__knowledge_search" violation.\n');
      exitCode = 1;
    } else if (violations.length >= 1 && violations[0].line === 4) {
      process.stdout.write(`SELF-TEST OK: lint caught planted violation at line 4 (got ${violations.length} violation(s)).\n`);
      exitCode = 0;
    } else {
      process.stderr.write(
        `SELF-TEST FAILED: expected violation at line 4, got: ${JSON.stringify(violations)}\n`,
      );
      exitCode = 1;
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return exitCode;
}

// ── Entry point ──────────────────────────────────────────────────────────────
let exit = 0;
if (SELF_TEST) {
  exit = runSelfTest();
} else if (CHECK_FILE) {
  exit = runCheck(CHECK_FILE);
} else {
  exit = runLint();
}
process.exit(exit);
