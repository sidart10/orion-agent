#!/usr/bin/env node
/**
 * lint-manifest-readers.mjs — ENFORCING CI gate for PARA manifest readers
 * that the `_meta.yaml` -> `index.md` (Phase-1) migration fixed.
 *
 * ──────────────────────────────────────────────────────────────────────────
 * STATUS: ENFORCING. Exits 1 on any violation, 0 when the tree is clean.
 *
 * Phase-1 re-routed all 30 in-scope PARA manifest readers (Rust + frontend TS +
 * sidecar .mjs) through the block-aware both-format readers — JS
 * `src/lib/para/manifest-frontmatter.ts::readManifest` /
 * `src-tauri/sidecar/para/manifest-frontmatter.mjs`, and Rust
 * `src-tauri/src/para/frontmatter.rs::{split_frontmatter,read_manifest}` — so a
 * markdown body line in an `index.md` is never mis-parsed as an entity field and
 * the body never hard-fails the YAML parser. The tree now reports ZERO
 * violations, so this is a real gate: it is wired into package.json
 * (`npm run lint:manifest-readers`, also part of `npm run lint:prompts`) and any
 * NEW naive manifest reader fails the build.
 *
 * Two failure classes:
 *   Class A — naive `^id:` / `^name:` / `^tags:` line-scans over the WHOLE file
 *             (JS regex `/^id:/m`; Rust `line.strip_prefix("id:")` over .lines()).
 *             BUG: a markdown BODY line in an index.md is mis-parsed as the id.
 *   Class B — whole-file `parseYaml(...)` / `serde_yaml::from_str(...)` over a
 *             manifest path. BUG: HARD-FAIL (YAML_PARSE_ERROR) on the md body.
 *
 * Only MANIFEST readers count — files near a `_meta.yaml` / `index.md` /
 * PARA-entity read. Unrelated YAML (agent config.yaml, skill SKILL.md, plugin
 * registry, templates, pins, archive `_index.yaml`, system `config.yaml`) is
 * EXCLUDED via the allow/deny heuristics below.
 *
 * Usage:  node scripts/lint-manifest-readers.mjs
 * ──────────────────────────────────────────────────────────────────────────
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, extname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");

// Directories to scan for reader source.
const SCAN_DIRS = ["src", "src-tauri/sidecar", "src-tauri/src"];

// Skip these path fragments entirely (tests, deps, build output).
const SKIP_FRAGMENTS = [
  "node_modules",
  "/.next/",
  "/dist/",
  "/target/",
  ".spec.",
  ".test.",
  "/tests/",
  "__tests__",
];

// Files that read NON-PARA YAML — never a PARA `_meta.yaml`/`index.md` manifest.
// Matched as path substrings (relative to repo root).
const OUT_OF_SCOPE_FILES = [
  // agent config.yaml / agent loaders
  "sidecar/agents/loader.mjs",
  "sidecar/agents/runtime-migration.mjs",
  "src/commands/agents.rs",
  "src/lib/studio/agentEdit.ts",
  // skill SKILL.md frontmatter
  "src/lib/studio/skillEdit.ts",
  // plugin registry yaml
  "sidecar/plugins/tool-loader.mjs",
  // templates / pins
  "src/lib/templates/loader.ts",
  "src/commands/library.rs",
  // CCW doc-index artifacts
  "sidecar/ccw/",
  // Canonical both-format fix targets — these CORRECTLY split the `---` fence
  // before YAML-parsing, so their `serde_yaml::from_str` / `parseYaml` calls are
  // the FIX, not a violation. Readers should route THROUGH these.
  "src/para/frontmatter.rs", // Rust both-format reader (split_frontmatter/read_manifest)
  "src/lib/para/manifest-frontmatter.ts", // JS readManifest
  "src/components/markdown/frontmatter.ts", // block-aware splitFrontmatter
  "sidecar/para/manifest-frontmatter.mjs", // sidecar JS both-format reader (splits fence before parse — the FIX)
];

// Class-A regexes (line-scan over whole file).
const CLASS_A_PATTERNS = [
  // JS: /^id:\s*.../m  /^name:.../m  /^tags:.../m  /^title:.../m
  /\/\^(?:id|name|tags|title|status|type|description|slug|priority|deadline|area_id)\s*:/,
  /match\(\s*new RegExp\(\s*[`'"]\^\$?\{?(?:id|name|tags|title)/,
  // Rust: line.strip_prefix("id:") / strip_prefix("name:")
  /strip_prefix\(\s*"(?:id|name|tags|title|status|type):/,
];

// Class-B patterns (whole-file YAML parse).
const CLASS_B_PATTERNS = [
  // JS: parseYaml(readFileSync(...))  /  parse(content)  /  parseYAML(content)
  /parseYaml\s*\(\s*readFileSync/,
  /parseYAML?\s*\(\s*(?:content|raw|text|meta\w*Content|fmBlock\b)/,
  // bare yaml `parse(content)` — but NOT a member call like `JSON.parse(raw)`
  // (the `(?<![.\w])` negative-lookbehind rejects `JSON.parse` / `obj.parse`).
  /(?<![.\w])parse\s*\(\s*(?:content|raw|text|configContent)\s*\)/,
  // Rust: serde_yaml::from_str(&content) / from_reader / from_slice
  /serde_yaml::from_(?:str|reader|slice)/,
];

// Per-LINE negative context — when a CLASS_B match's own line ALSO carries one
// of these tokens, it is NOT a per-entity PARA manifest read, so the per-file
// MANIFEST_SIGNAL gate must be overridden DOWN to "not a violation". This makes
// the gate operate per-region/per-line instead of per-file, eliminating the
// false positives where a file legitimately reads BOTH a manifest (via the
// re-routed readManifest/split_frontmatter path) AND unrelated YAML (contacts,
// preferences) in the same module.
const NON_MANIFEST_LINE_CONTEXT = [
  // Non-manifest YAML paths/vars: contacts cards + user preferences + the
  // generic build-contact helper's existingPath.
  /prefsPath|preferences\.yaml|existingPath|contact/i,
  // Parse runs over output that was ALREADY fence-split (the FIX, not a bug):
  // the Rust rename helper splits via split_frontmatter then parses `yaml_src`.
  /yaml_src|fenceBlock|split\.frontmatter/,
  // The documented both-format LEGACY FALLBACK inside an already-readManifest-
  // routed reader (read.ts): bare `parse(content)` only runs after readManifest
  // returned null, to distinguish an empty doc from a hard syntax error.
  /null for empty\/whitespace/,
];

// A line/file only counts as a MANIFEST reader if there's a `_meta.yaml` or
// `index.md` signal nearby (same file). This is the manifest-vs-unrelated gate.
const MANIFEST_SIGNAL = /_meta\.yaml|index\.md|ParaYamlEntity|META_YAML|getEntityTypeFromPath|findEntityBySlug|extract_entity_id|infer_entity_ids|parseMeta|inferEntityIds/;

// Surgically-justified false-positive allow-list. Each entry pins a SPECIFIC
// {file, lineSubstring} — it suppresses exactly that one line, never a whole
// file (the file's real manifest readers stay covered). These are residual
// coarse-grep false positives that cannot be excluded by line-context alone
// because they read a non-manifest YAML via a GENERIC `filePath`/`content`
// variable (no contacts/prefs token on the line itself) yet are provably NOT
// per-entity PARA manifests. Verified against the live tree 2026-06-17.
const JUSTIFIED_ALLOW = [
  {
    file: "src-tauri/sidecar/cli/lib/para-capture.mjs",
    match: "const existing = parseYaml(readFileSync(filePath",
    reason:
      "contact card read — filePath = Resources/contacts/<slug>.yaml (assigned from contactsDir ~line 74), not a PARA entity manifest",
  },
  {
    file: "src-tauri/sidecar/para/operations.mjs",
    match: "const existing = parseYaml(readFileSync(filePath",
    reason:
      "contact card read in captureContact — filePath = Resources/contacts/<slug>.yaml (assigned from contactsDir ~line 362), not a PARA entity manifest",
  },
  {
    file: "src-tauri/src/commands/para.rs",
    match: "let yaml_val: serde_yaml::Value = serde_yaml::from_str(&content)",
    reason:
      "read_yaml_file is a generic .yaml/.yml-EXT-GATED command (rejects index.md by extension); its sole caller useContactDetail.ts reads contact .yaml, never a PARA manifest",
  },
];

function isJustifiedAllow(relPath, line) {
  return JUSTIFIED_ALLOW.some(
    (a) => relPath.includes(a.file) && line.includes(a.match),
  );
}

function shouldSkip(path) {
  return SKIP_FRAGMENTS.some((f) => path.includes(f));
}

function isOutOfScope(relPath) {
  return OUT_OF_SCOPE_FILES.some((f) => relPath.includes(f));
}

function walk(dir, acc) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (shouldSkip(full)) continue;
    if (e.isDirectory()) {
      walk(full, acc);
    } else if (e.isFile()) {
      const ext = extname(e.name);
      if ([".mjs", ".js", ".ts", ".tsx", ".rs"].includes(ext)) acc.push(full);
    }
  }
  return acc;
}

function classify(line) {
  // Per-line negative context overrides the per-file MANIFEST_SIGNAL gate: a
  // non-manifest YAML/JSON read (contacts, preferences) or an already-fence-
  // split parse (the FIX) on this line is never a violation, even in a file
  // that ALSO contains a real manifest signal elsewhere.
  if (NON_MANIFEST_LINE_CONTEXT.some((re) => re.test(line))) return null;
  for (const re of CLASS_A_PATTERNS) if (re.test(line)) return "A";
  for (const re of CLASS_B_PATTERNS) if (re.test(line)) return "B";
  return null;
}

function main() {
  const files = [];
  for (const d of SCAN_DIRS) walk(join(REPO_ROOT, d), files);

  const violations = [];
  for (const file of files) {
    const rel = relative(REPO_ROOT, file);
    if (isOutOfScope(rel)) continue;

    let content;
    try {
      content = readFileSync(file, "utf-8");
    } catch {
      continue;
    }

    // Manifest gate: the file must reference a PARA manifest somewhere.
    if (!MANIFEST_SIGNAL.test(content)) continue;

    const lines = content.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      // ignore comments-only lines for the bare-parse pattern noise
      const cls = classify(line);
      if (cls) {
        // Surgically-justified, per-line false positives (see JUSTIFIED_ALLOW).
        if (isJustifiedAllow(rel, line)) continue;
        violations.push({
          file: rel,
          line: i + 1,
          class: cls,
          text: line.trim().slice(0, 120),
        });
      }
    }
  }

  // Report
  const a = violations.filter((v) => v.class === "A");
  const b = violations.filter((v) => v.class === "B");

  console.log("─".repeat(78));
  console.log("PARA manifest-reader lint (ENFORCING — exits 1 on any violation)");
  console.log("_meta.yaml -> index.md migration: readers that need re-routing");
  console.log("─".repeat(78));
  if (violations.length === 0) {
    console.log("No manifest-reader violations detected. (Phase-1 re-routing complete?)");
  } else {
    console.log(`\nClass A (line-scan; body line mis-parsed as id/name):`);
    for (const v of a) console.log(`  ${v.file}:${v.line}  ${v.text}`);
    console.log(`\nClass B (whole-file YAML parse; hard-fails on md body):`);
    for (const v of b) console.log(`  ${v.file}:${v.line}  ${v.text}`);
    console.log(
      `\nTotal: ${violations.length}  (Class A: ${a.length}, Class B: ${b.length})`,
    );
    console.log(
      "\nFix: route JS readers through src/lib/para/manifest-frontmatter.ts::readManifest;",
    );
    console.log("     route Rust readers through the src-tauri/src/para fence-split equivalent.");
  }
  console.log("─".repeat(78));

  // ENFORCING: Phase-1 reader re-routing has landed and the tree reports zero
  // violations, so this is now a real CI gate. Any new manifest reader that
  // does a naive line-scan (Class A) or whole-file YAML parse (Class B) over a
  // PARA `_meta.yaml`/`index.md` manifest — instead of routing through the
  // block-aware readManifest/split_frontmatter readers — fails the build.
  process.exit(violations.length ? 1 : 0);
}

main();
