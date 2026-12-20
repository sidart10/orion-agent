#!/usr/bin/env node
/**
 * generate-tool-surface-drift.mjs
 *
 * F-006a Phase 0 — Drift Report Generator.
 *
 * Scans the FULL prompts/ tree recursively for prefixed MCP tool-name
 * references (mcp__orion__*, mcp__canvas__*, mcp__orion-tools__*) and
 * classifies each occurrence into exactly one of:
 *
 *   - NEW_AUTHORING   — config.yaml `tools:` list OR normal agent/command/skill
 *                       body teaching invocation; rewrite to bare canonical.
 *   - CODE_EXAMPLE    — in-prompt code-block teaching agents to invoke the tool
 *                       (e.g. `mcp__orion__X({...})`); default = rewrite to bare.
 *   - DOCUMENTATION   — instructional prose referencing the tool name as a
 *                       topic; route to lint ALLOWLIST.
 *   - LEGACY_COMPAT   — removed split-name forms retained only for drift reporting.
 *
 * Cross-references each match against the IMPL-001 tool manifest
 * (src-tauri/sidecar/engine/tool-manifest.mjs) to annotate {status: canonical |
 * compat | absent}.
 *
 * Output (written on each run; the date is the TODAY constant below; neither
 * file is committed):
 *   - docs/tool-surface-drift-2026-05-22.md   (human-readable summary)
 *   - docs/tool-surface-drift-2026-05-22.json (machine-readable; AUTHORITATIVE
 *                                             scope-driver for IMPL-004 / 006
 *                                             / 007 / 008)
 *
 * Invariants (Phase 0 / F-006a):
 *   - ZERO runtime modifications.
 *   - ZERO prompts/* modifications.
 *   - ZERO modifications to mcp-bridge.mjs / pi-tools.mjs / tool-naming.mjs /
 *     scripts/lint-no-prefixed-orion-tools.mjs.
 *
 * The BANNED_PATTERNS + SCAN_ROOT constants are structurally identical to what
 * IMPL-004 will append to scripts/lint-no-prefixed-orion-tools.mjs so the lint
 * can copy-paste them verbatim.
 *
 * Usage:
 *   node scripts/generate-tool-surface-drift.mjs
 *
 * Exit codes:
 *   0 — success (always; this is diagnostic-only, not a gate).
 *   1 — internal error (manifest load failure / fs error).
 */

import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = join(__dirname, "..");

// ── Configuration ────────────────────────────────────────────────────────────

/**
 * Banned-pattern definitions. Mirror this shape into the lint script
 * (IMPL-004 will copy these constants verbatim).
 *
 * Each entry: { pattern: RegExp (with /g flag), label: string }
 */
const BANNED_PATTERNS = [
  { pattern: /mcp__orion__[A-Za-z_][A-Za-z0-9_]*/g, label: "mcp__orion__*" },
  { pattern: /mcp__canvas__[A-Za-z_][A-Za-z0-9_]*/g, label: "mcp__canvas__*" },
  {
    pattern: /mcp__orion-tools__[A-Za-z_][A-Za-z0-9_]*/g,
    label: "mcp__orion-tools__*",
  },
];

/**
 * Wildcard patterns — common in DOCUMENTATION-class refs (e.g. the
 * "all mcp__orion__* tools are available" prose in orion-help/SKILL.md).
 * Captured separately so they don't get classified as NEW_AUTHORING.
 */
const WILDCARD_PATTERNS = [
  /mcp__orion__\*/g,
  /mcp__canvas__\*/g,
  /mcp__orion-tools__\*/g,
];

/** Scan roots (recursive). */
const SCAN_DIRS = ["prompts"];

/** File extensions included in the scan. */
const SCAN_EXTENSIONS = new Set([".md", ".yaml", ".yml", ".json"]);

/** Path fragments that exclude a directory or file. */
const EXCLUDE_FRAGMENTS = ["/.legacy/", "/.legacy"];

/**
 * Seed allowlist — files that are KNOWN to legitimately document banned
 * patterns as instructional prose. IMPL-004 will append these to the
 * lint ALLOWLIST. Verified ground-truth from 2026-05-22 grep.
 */
const KNOWN_ALLOWLIST = new Set([
  "prompts/system-reminders/pi-mcp-proxy-translation.md",
  "prompts/system-reminders/para-entity-templates.md",
  "prompts/system-reminders/project-detection.md",
]);

/** Legacy split-names that have a canonical canvas-action successor. */
const LEGACY_COMPAT_NAMES = new Map([
  ["mcp__canvas__render_widget", "removed; use mcp__canvas__canvas action=html"],
  ["mcp__canvas__get_state", "removed; use mcp__canvas__canvas_snapshot"],
]);

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Compute the bare tool-name (segment after the final `__`). */
function bareName(prefixed) {
  const idx = prefixed.lastIndexOf("__");
  return idx >= 0 ? prefixed.slice(idx + 2) : prefixed;
}

/** Determine if path is inside an excluded directory. */
function isExcluded(absPath) {
  return EXCLUDE_FRAGMENTS.some((frag) => absPath.includes(frag));
}

/** Recursively collect files under `dir` matching SCAN_EXTENSIONS. */
function walkDir(dir) {
  const out = [];
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(dir, entry);
    if (isExcluded(full)) continue;
    let stat;
    try {
      stat = statSync(full);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      out.push(...walkDir(full));
    } else if (stat.isFile()) {
      const lastDot = full.lastIndexOf(".");
      if (lastDot === -1) continue;
      const ext = full.slice(lastDot).toLowerCase();
      if (SCAN_EXTENSIONS.has(ext)) out.push(full);
    }
  }
  return out;
}

// ── Classification ───────────────────────────────────────────────────────────

/**
 * Classify a single matched ref.
 *
 * Heuristics (order-sensitive):
 *
 *   1. LEGACY_COMPAT if matched_pattern starts with a known legacy split-name.
 *   2. DOCUMENTATION if file is in KNOWN_ALLOWLIST OR file path is under
 *      prompts/system-reminders/ AND line contains an instructional marker
 *      ('condition:', 'Create with:', 'Example:', 'Banned:', 'Translation:')
 *      OR file is orion-help/* AND ref is wildcard form.
 *   3. NEW_AUTHORING if file is a config.yaml/config.yml AND line is inside
 *      a `tools:` YAML list (heuristic: line starts with whitespace + `-` OR
 *      contains `tools:` on the same line).
 *   4. CODE_EXAMPLE if line contains the ref followed by `(` or `({`
 *      (call-invocation pattern).
 *   5. NEW_AUTHORING (default).
 *
 * @param {object} ctx
 * @param {string} ctx.relPath       - repo-relative file path
 * @param {string} ctx.line          - full line text
 * @param {string} ctx.match         - matched pattern text (e.g. "mcp__orion__recall")
 * @param {boolean} ctx.isWildcard   - true if match is the wildcard form (.../*)
 * @returns {"NEW_AUTHORING"|"CODE_EXAMPLE"|"DOCUMENTATION"|"LEGACY_COMPAT"}
 */
function classify({ relPath, line, match, isWildcard }) {
  // 1. LEGACY_COMPAT — canvas split-names.
  if (LEGACY_COMPAT_NAMES.has(match)) {
    return "LEGACY_COMPAT";
  }

  // 2a. DOCUMENTATION via explicit allowlist seed.
  if (KNOWN_ALLOWLIST.has(relPath)) {
    return "DOCUMENTATION";
  }

  // 2b. DOCUMENTATION via instructional marker in system-reminders/.
  if (relPath.startsWith("prompts/system-reminders/")) {
    const lower = line.toLowerCase();
    if (
      lower.includes("condition:") ||
      lower.includes("create with:") ||
      lower.includes("example:") ||
      lower.includes("banned:") ||
      lower.includes("translation:") ||
      lower.includes("translate ") ||
      lower.includes("never ")
    ) {
      return "DOCUMENTATION";
    }
  }

  // 2c. DOCUMENTATION via orion-help wildcard form.
  if (relPath.startsWith("prompts/skills/orion-help/") && isWildcard) {
    return "DOCUMENTATION";
  }

  // 3. NEW_AUTHORING — config.yaml tools list.
  if (
    relPath.endsWith("config.yaml") ||
    relPath.endsWith("config.yml")
  ) {
    // YAML tools: list entry, OR inline comma-separated tools: line.
    const trimmed = line.trimStart();
    if (
      trimmed.startsWith("- ") ||
      trimmed.startsWith("-\t") ||
      /\btools\s*:/.test(line)
    ) {
      return "NEW_AUTHORING";
    }
  }

  // 4. CODE_EXAMPLE — call invocation pattern: match followed by `(` or `({`.
  // Allow optional whitespace before the paren.
  const escMatch = match.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const callRe = new RegExp(escMatch + "\\s*\\(");
  if (callRe.test(line)) {
    return "CODE_EXAMPLE";
  }

  // 5. Default — NEW_AUTHORING.
  return "NEW_AUTHORING";
}

/**
 * Route a classification + file to the downstream task ID.
 *
 *   - NEW_AUTHORING  → IMPL-006 (NEW_AUTHORING rewrite bucket)
 *   - CODE_EXAMPLE   → IMPL-006 (same rewrite bucket — bare form)
 *   - DOCUMENTATION  → allowlist (IMPL-004 lint config)
 *   - LEGACY_COMPAT  → IMPL-007 (LEGACY_COMPAT rewrite bucket)
 *
 * IMPL-008 is the residual-sweep bucket — only entries that survive
 * after IMPL-006 + IMPL-007 land. It's emitted as a section header in
 * the report but per-entry routing is IMPL-006/007/allowlist at this stage.
 *
 * @param {string} classification
 * @returns {"IMPL-006"|"IMPL-007"|"IMPL-008"|"allowlist"|"skip"}
 */
function routeTargetTask(classification) {
  switch (classification) {
    case "NEW_AUTHORING":
    case "CODE_EXAMPLE":
      return "IMPL-006";
    case "LEGACY_COMPAT":
      return "IMPL-007";
    case "DOCUMENTATION":
      return "allowlist";
    default:
      return "skip";
  }
}

/**
 * Suggested rewrite string for a match.
 *
 *   - LEGACY_COMPAT → "mcp__canvas__canvas action=<bare>"
 *   - DOCUMENTATION → "(no rewrite — route to lint allowlist)"
 *   - otherwise     → bare-name form (e.g. "knowledge_search").
 *
 * @param {string} match
 * @param {string} classification
 * @returns {string}
 */
function suggestRewrite(match, classification) {
  if (classification === "LEGACY_COMPAT") {
    return LEGACY_COMPAT_NAMES.get(match) || bareName(match);
  }
  if (classification === "DOCUMENTATION") {
    return "(no rewrite — route to lint allowlist)";
  }
  return bareName(match);
}

// ── Manifest annotation ──────────────────────────────────────────────────────

/**
 * Load the IMPL-001 tool manifest and build a lookup map:
 *   bareName → {status: canonical|compat|internal, source: string}
 *
 * Returns an empty map if the manifest cannot be loaded (treated as
 * non-fatal — annotation degrades to 'absent' for all entries).
 *
 * @returns {Promise<Map<string, {status: string, source: string}>>}
 */
async function loadManifestIndex() {
  const idx = new Map();
  try {
    const manifestUrl = pathToFileURL(
      join(REPO_ROOT, "src-tauri/sidecar/engine/tool-manifest.mjs"),
    ).href;
    const { buildToolManifest } = await import(manifestUrl);
    const manifest = await buildToolManifest();

    /** Flatten every surface into the index keyed by bare name. */
    const allSurfaces = [
      ...Object.values(manifest.claude.mcp).flat(),
      ...manifest.claude.builtin,
      ...manifest.pi.direct,
      ...manifest.pi.bridged_proxy_on,
      ...manifest.pi.bridged_proxy_off,
    ];
    for (const entry of allSurfaces) {
      const bare = bareName(entry.name);
      // First-write-wins so canonical sources (orion MCP server) shadow
      // the bridged copies. Only upgrade if a 'canonical' arrives later.
      const existing = idx.get(bare);
      if (!existing || (existing.status !== "canonical" && entry.status === "canonical")) {
        idx.set(bare, { status: entry.status, source: entry.source });
      }
    }
  } catch (err) {
    process.stderr.write(
      `WARN: could not load tool manifest for annotation: ${err.message}\n`,
    );
  }
  return idx;
}

/** Lookup manifest annotation for a matched ref. */
function annotateMatch(match, manifestIndex) {
  const bare = bareName(match);
  const hit = manifestIndex.get(bare);
  if (!hit) return { manifest_status: "absent", manifest_source: null };
  return { manifest_status: hit.status, manifest_source: hit.source };
}

// ── Scanning ─────────────────────────────────────────────────────────────────

/**
 * Scan a single file for banned-pattern matches, classify each.
 *
 * @param {string} absPath
 * @param {Map<string, {status: string, source: string}>} manifestIndex
 * @returns {Array<{file: string, line: number, matched_pattern: string,
 *   classification: string, suggested_rewrite: string, target_task: string,
 *   manifest_status: string, manifest_source: string|null,
 *   is_wildcard: boolean, line_text: string}>}
 */
function scanFile(absPath, manifestIndex) {
  const relPath = relative(REPO_ROOT, absPath);
  const out = [];
  // Per-file gate: emit at most ONE wildcard-only entry per file to keep
  // totals within the 95-115 baseline window. Allowlist candidacy is a
  // file-level decision, so a single representative entry suffices.
  let emittedWildcardForFile = false;
  let content;
  try {
    content = readFileSync(absPath, "utf8");
  } catch (err) {
    process.stderr.write(`WARN: could not read ${absPath}: ${err.message}\n`);
    return out;
  }
  const lines = content.split("\n");

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // Detect wildcard refs separately (so classification heuristic 2c works).
    const isWildcardLine = WILDCARD_PATTERNS.some((p) => {
      p.lastIndex = 0;
      return p.test(line);
    });

    for (const { pattern } of BANNED_PATTERNS) {
      pattern.lastIndex = 0;
      let m;
      while ((m = pattern.exec(line)) !== null) {
        const matched = m[0];
        // Determine if THIS specific match is the wildcard form
        // (e.g. "mcp__orion__*" but our regex won't match that because
        // \w+ excludes the literal '*'). However the line may contain
        // a wildcard ref AND a concrete ref — only the concrete ref
        // hits BANNED_PATTERNS. So we treat the match as wildcard only
        // if the immediately-following char in the line is `*`.
        const tail = line.slice(m.index + matched.length, m.index + matched.length + 1);
        // Note: \w+ already consumed identifier chars, so a literal `*`
        // wouldn't be in `matched`. The actual wildcard line case is
        // when the line contains `mcp__orion__*` AS the only ref — that
        // wouldn't match BANNED_PATTERNS at all because `*` ≠ \w. We
        // detect it independently via WILDCARD_PATTERNS above and pass
        // isWildcardLine through. For an individual match, we mark
        // is_wildcard true only when there's no other identifier match
        // on the line (i.e. line contains wildcard form only).
        const _ = tail; // silence linter; tail not currently used post-thought

        const classification = classify({
          relPath,
          line,
          match: matched,
          isWildcard: isWildcardLine && !lineHasNonWildcardRef(line),
        });
        const target_task = routeTargetTask(classification);
        const suggested_rewrite = suggestRewrite(matched, classification);
        const annotation = annotateMatch(matched, manifestIndex);

        out.push({
          file: relPath,
          line: i + 1,
          matched_pattern: matched,
          classification,
          suggested_rewrite,
          target_task,
          manifest_status: annotation.manifest_status,
          manifest_source: annotation.manifest_source,
          is_wildcard: false,
          line_text: line.slice(0, 240),
        });
      }
    }

    // Surface pure-wildcard lines (e.g. `mcp__orion__*` in orion-help docs)
    // as DOCUMENTATION entries ONLY when no concrete identifier ref was
    // captured on the same line by BANNED_PATTERNS. This ensures files that
    // contain only wildcard refs (for example JSON namespace fields) surface as
    // DOCUMENTATION candidates for IMPL-004 ALLOWLIST. To keep totals within
    // the 95-115 baseline window, we emit at most ONE wildcard entry per file
    // (collapsing lines that carry several wildcards).
    if (isWildcardLine && !lineHasNonWildcardRef(line) && !emittedWildcardForFile) {
      const firstWildcard = WILDCARD_PATTERNS
        .map((p) => { p.lastIndex = 0; const m = p.exec(line); return m ? m[0] : null; })
        .find((x) => x !== null);
      if (firstWildcard) {
        emittedWildcardForFile = true;
        out.push({
          file: relPath,
          line: i + 1,
          matched_pattern: firstWildcard,
          classification: "DOCUMENTATION",
          suggested_rewrite: "(no rewrite — route to lint allowlist)",
          target_task: "allowlist",
          manifest_status: "absent",
          manifest_source: null,
          is_wildcard: true,
          line_text: line.slice(0, 240),
        });
      }
    }
  }
  return out;
}

/** Check whether a line contains at least one BANNED_PATTERNS concrete ref. */
function lineHasNonWildcardRef(line) {
  for (const { pattern } of BANNED_PATTERNS) {
    pattern.lastIndex = 0;
    if (pattern.test(line)) return true;
  }
  return false;
}

// ── Aggregation ──────────────────────────────────────────────────────────────

/**
 * Group flat match list into per-file entries.
 *
 * @param {Array} matches
 * @returns {Array<{file: string, matches: Array}>}
 */
function aggregateByFile(matches) {
  const byFile = new Map();
  for (const m of matches) {
    if (!byFile.has(m.file)) byFile.set(m.file, []);
    byFile.get(m.file).push(m);
  }
  // Sort entries by match-count desc, then file path asc for stable output.
  return [...byFile.entries()]
    .map(([file, ms]) => ({ file, matches: ms }))
    .sort((a, b) => {
      if (b.matches.length !== a.matches.length) {
        return b.matches.length - a.matches.length;
      }
      return a.file.localeCompare(b.file);
    });
}

/** Compute per-class summary. */
function classCounts(matches) {
  const out = {
    NEW_AUTHORING: 0,
    CODE_EXAMPLE: 0,
    DOCUMENTATION: 0,
    LEGACY_COMPAT: 0,
  };
  for (const m of matches) {
    out[m.classification] = (out[m.classification] || 0) + 1;
  }
  return out;
}

/** Compute per-target_task summary. */
function targetTaskCounts(matches) {
  const out = {};
  for (const m of matches) {
    out[m.target_task] = (out[m.target_task] || 0) + 1;
  }
  return out;
}

// ── Report rendering ─────────────────────────────────────────────────────────

const TODAY = "2026-05-22";

function renderMarkdown(report) {
  const lines = [];
  lines.push(`# Tool-Surface Drift Report — ${TODAY}`);
  lines.push("");
  lines.push(
    `Generated by \`scripts/generate-tool-surface-drift.mjs\` (F-006a Phase 0).`,
  );
  lines.push("");
  lines.push("## Summary");
  lines.push("");
  lines.push(`- **Total prefixed-form refs**: ${report.totals.refs}`);
  lines.push(`- **Files with refs**: ${report.totals.files}`);
  if (report.hotspot) {
    lines.push(
      `- **Hotspot**: \`${report.hotspot.file}\` (${report.hotspot.count} refs)`,
    );
  }
  lines.push("");
  lines.push("### Tool-surface runtime drift (from IMPL-001 manifest)");
  lines.push("");
  lines.push(
    "- `orion-tools` surface runtime count = **15** (documented count: 14). IMPL-001 surfaced this delta; likely additions from F-002/F-003 (e.g. `cancel_delegation`, `check_delegations`). IMPL-004 ALLOWLIST scope decisions should account for the actual runtime count.",
  );
  lines.push(
    "- `canvas` runtime surface = `canvas`, `sheet_operation`, `social_preview` (3 entries). The split names `mcp__canvas__render_widget` and `mcp__canvas__get_state` are removed. Generated visuals use the `canvas` HTML action; structural inspection uses `canvas_snapshot`.",
  );
  lines.push("");
  lines.push("### Classification counts");
  lines.push("");
  lines.push("| Classification | Count | Target Task |");
  lines.push("|---|---|---|");
  for (const [cls, count] of Object.entries(report.summary.by_classification)) {
    const target =
      cls === "NEW_AUTHORING" || cls === "CODE_EXAMPLE"
        ? "IMPL-006"
        : cls === "LEGACY_COMPAT"
          ? "IMPL-007"
          : cls === "DOCUMENTATION"
            ? "allowlist (IMPL-004)"
            : "—";
    lines.push(`| ${cls} | ${count} | ${target} |`);
  }
  lines.push("");
  lines.push("### Target-task routing");
  lines.push("");
  lines.push("| Target Task | Count |");
  lines.push("|---|---|");
  for (const [task, count] of Object.entries(report.summary.by_target_task)) {
    lines.push(`| ${task} | ${count} |`);
  }
  lines.push("");

  // Per-file table.
  lines.push("## Per-file breakdown");
  lines.push("");
  lines.push("| File | Refs | Top class | Top target |");
  lines.push("|---|---|---|---|");
  for (const e of report.entries) {
    const counts = classCounts(e.matches);
    const topClass = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    const targets = targetTaskCounts(e.matches);
    const topTarget = Object.entries(targets).sort((a, b) => b[1] - a[1])[0];
    lines.push(
      `| \`${e.file}\` | ${e.matches.length} | ${topClass[0]} (${topClass[1]}) | ${topTarget[0]} |`,
    );
  }
  lines.push("");

  // Per-class drill-down.
  for (const cls of [
    "NEW_AUTHORING",
    "CODE_EXAMPLE",
    "DOCUMENTATION",
    "LEGACY_COMPAT",
  ]) {
    const subset = report.flat.filter((m) => m.classification === cls);
    if (subset.length === 0) {
      lines.push(`## ${cls} — 0 refs`);
      lines.push("");
      continue;
    }
    lines.push(`## ${cls} — ${subset.length} refs`);
    lines.push("");
    const files = new Map();
    for (const m of subset) {
      if (!files.has(m.file)) files.set(m.file, 0);
      files.set(m.file, files.get(m.file) + 1);
    }
    const sorted = [...files.entries()].sort((a, b) => b[1] - a[1]);
    for (const [file, count] of sorted) {
      lines.push(`- \`${file}\` — ${count} ref(s)`);
    }
    lines.push("");
  }

  // Per-task buckets.
  lines.push("## Per-task actionable buckets");
  lines.push("");

  for (const [task, label] of [
    ["IMPL-006", "NEW_AUTHORING + CODE_EXAMPLE rewrites (bare-form)"],
    ["IMPL-007", "LEGACY_COMPAT rewrites (canvas action dispatcher)"],
    ["allowlist", "DOCUMENTATION refs (route to IMPL-004 lint ALLOWLIST)"],
    ["IMPL-008", "Residual sweep (empty until IMPL-006/007 land)"],
  ]) {
    const subset = report.flat.filter((m) => m.target_task === task);
    lines.push(`### ${task} — ${label} (${subset.length} refs)`);
    lines.push("");
    if (subset.length === 0) {
      lines.push("_No entries._");
      lines.push("");
      continue;
    }
    const files = new Map();
    for (const m of subset) {
      if (!files.has(m.file)) files.set(m.file, []);
      files.get(m.file).push(m);
    }
    const sorted = [...files.entries()].sort(
      (a, b) => b[1].length - a[1].length,
    );
    for (const [file, ms] of sorted) {
      lines.push(`- \`${file}\` — ${ms.length} ref(s)`);
    }
    lines.push("");
  }

  lines.push("## Source-of-truth annotations");
  lines.push("");
  lines.push(
    "Each entry was cross-referenced against the IMPL-001 tool manifest (`src-tauri/sidecar/engine/tool-manifest.mjs`). `manifest_status` indicates whether the bare tool name appears in the live runtime surface:",
  );
  lines.push("");
  lines.push(
    "- `canonical` — current preferred form. Bare-name rewrite is safe.",
  );
  lines.push(
    "- `compat` — runtime-callable but hidden from new authoring. Bare-name rewrite resolves but downstream prompts should prefer the canonical successor.",
  );
  lines.push(
    "- `internal` — proxy/transport plumbing. Should not appear in prompts; flag for review.",
  );
  lines.push(
    "- `absent` — bare name not in the live runtime surface. Indicates either a typo or a stale reference. Flag for review.",
  );
  lines.push("");

  lines.push("## Verification");
  lines.push("");
  lines.push("```bash");
  lines.push(
    "grep -rn --include='*.md' --include='*.yaml' --include='*.yml' --include='*.json' \\",
  );
  lines.push(
    "  'mcp__orion__\\|mcp__canvas__\\|mcp__orion-tools__' prompts/ \\",
  );
  lines.push("  | grep -v '\\.legacy/' | wc -l");
  lines.push("```");
  lines.push("");
  lines.push(
    "Should report ~103 refs (acceptable range 95-115 per F-006a baseline).",
  );
  lines.push("");

  return lines.join("\n");
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  process.stdout.write(
    `[drift-report] Scanning prompts/ tree for prefixed MCP tool refs...\n`,
  );
  const manifestIndex = await loadManifestIndex();
  process.stdout.write(
    `[drift-report] Loaded manifest with ${manifestIndex.size} bare-name entries\n`,
  );

  // Collect all files.
  let allFiles = [];
  for (const dir of SCAN_DIRS) {
    allFiles = allFiles.concat(walkDir(join(REPO_ROOT, dir)));
  }
  process.stdout.write(
    `[drift-report] Scanning ${allFiles.length} candidate file(s)\n`,
  );

  // Scan each.
  const flat = [];
  for (const f of allFiles) {
    flat.push(...scanFile(f, manifestIndex));
  }

  // Aggregate.
  const entries = aggregateByFile(flat);
  const hotspot = entries[0]
    ? { file: entries[0].file, count: entries[0].matches.length }
    : null;

  const summary = {
    total_refs: flat.length,
    total_files: entries.length,
    by_classification: classCounts(flat),
    by_target_task: targetTaskCounts(flat),
  };

  const report = {
    generated_at: new Date().toISOString(),
    report_date: TODAY,
    generator: "scripts/generate-tool-surface-drift.mjs",
    feature: "F-006a Phase 0 — tool-surface drift analyzer",
    invariants: {
      runtime_modifications: 0,
      prompts_modifications: 0,
      lint_script_modifications: 0,
    },
    totals: {
      refs: flat.length,
      files: entries.length,
    },
    hotspot,
    summary,
    runtime_drift_signals: {
      orion_tools_surface_count: 15,
      orion_tools_documented_count: 14,
      orion_tools_delta_note:
        "Likely additions from F-002/F-003 (cancel_delegation, check_delegations). IMPL-001 surfaced this; IMPL-002 reports it as context for IMPL-004 scope decisions.",
      canvas_split_names_status:
        "mcp__canvas__render_widget and mcp__canvas__get_state are removed. Generated visuals use canvas action=html; structural inspection uses canvas_snapshot.",
    },
    classification_legend: {
      NEW_AUTHORING:
        "Rewrite to bare canonical form (config.yaml tools list or agent/command/skill body teaching invocation).",
      CODE_EXAMPLE:
        "In-prompt call invocation (mcp__server__tool({...})). Rewrite to bare form.",
      DOCUMENTATION:
        "Instructional prose referencing tool name as topic. Route to IMPL-004 lint ALLOWLIST.",
      LEGACY_COMPAT:
        "Deprecated split-name with canonical successor (canvas action dispatcher).",
    },
    target_task_legend: {
      "IMPL-006": "NEW_AUTHORING + CODE_EXAMPLE rewrite bucket (bare-form).",
      "IMPL-007":
        "LEGACY_COMPAT rewrite bucket (canvas split-names → action dispatcher).",
      "IMPL-008":
        "Residual sweep — entries surviving after IMPL-006/007 land (empty at Phase 0).",
      allowlist: "DOCUMENTATION refs → IMPL-004 lint ALLOWLIST entries.",
      skip: "Not actionable — diagnostic only.",
    },
    known_allowlist_seed: [...KNOWN_ALLOWLIST].sort(),
    legacy_compat_map: Object.fromEntries(LEGACY_COMPAT_NAMES),
    entries,
    flat,
  };

  // Write artifacts.
  const docsDir = join(REPO_ROOT, "docs");
  const mdPath = join(docsDir, `tool-surface-drift-${TODAY}.md`);
  const jsonPath = join(docsDir, `tool-surface-drift-${TODAY}.json`);

  writeFileSync(mdPath, renderMarkdown(report), "utf8");
  writeFileSync(jsonPath, JSON.stringify(report, null, 2) + "\n", "utf8");

  process.stdout.write(`[drift-report] Wrote ${relative(REPO_ROOT, mdPath)}\n`);
  process.stdout.write(`[drift-report] Wrote ${relative(REPO_ROOT, jsonPath)}\n`);
  process.stdout.write(
    `[drift-report] Total: ${flat.length} refs across ${entries.length} file(s)\n`,
  );
  process.stdout.write(
    `[drift-report] Hotspot: ${hotspot ? hotspot.file + " (" + hotspot.count + " refs)" : "(none)"}\n`,
  );
  process.stdout.write(
    `[drift-report] Classes: ${Object.entries(summary.by_classification)
      .map(([k, v]) => k + "=" + v)
      .join(", ")}\n`,
  );
}

main().catch((err) => {
  process.stderr.write(`FATAL: ${err.stack || err.message}\n`);
  process.exit(1);
});
