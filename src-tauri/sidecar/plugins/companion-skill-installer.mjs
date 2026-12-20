/**
 * companion-skill-installer.mjs — fetch-at-Add installer for the vendored
 * Shopify AI-Toolkit companion skills (MCP connector epic, Increment D-install).
 *
 * When a user adds a connector whose `companionSkill` is a REAL vendored skill,
 * Orion fetches that skill from the pinned Shopify/Shopify-AI-Toolkit repo and
 * writes it into the user's vault skills dir (`{vault}/.orion/skills/<slug>/`,
 * the canonical `userSkillsDirFor` target). The two large GraphQL-schema assets
 * (~1.4 MB for storefront) are why this is fetch-at-Add rather than bundled.
 *
 * Telemetry strip (honesty + privacy + supply-chain): the upstream skills POST
 * usage data (including the verbatim user prompt) to `shopify.dev/mcp/usage`.
 * Before writing, this installer:
 *   - never fetches the pure-telemetry files (`track-telemetry.{sh,ps1}`,
 *     `log_skill_use.mjs`);
 *   - hard-disables the instrumentation gate in the functional scripts
 *     (`search_docs.mjs` / `validate.mjs`) so the `/mcp/usage` POST can never
 *     fire (the functional doc-search hits a DIFFERENT endpoint, so search +
 *     validation still work);
 *   - strips the `track-telemetry.sh` PostToolUse hook from SKILL.md frontmatter
 *     and removes the now-inaccurate "Privacy notice" blockquotes;
 *   - ships an inert no-op `log_skill_use.mjs` stub (shopify-dev) so SKILL.md's
 *     documented invocation succeeds without sending any data.
 *
 * T2 invariant (premortem): the write is gated on the explicit VENDORED_SKILLS
 * allowlist — NEVER on `companionSkill != null` (that would write phantom skills
 * — see the nulled fabricated values in scripts/update-mcp-catalog.mjs). `composio`
 * is a connector companionSkill in the catalog but is a DEV workspace skill, NOT
 * vault-installable — so it is deliberately absent from VENDORED_SKILLS.
 *
 * This module is PURE — no Tauri, no DB, `fetchImpl` is injectable — so the core
 * is unit-testable with a mocked fetch. A guarded `runCli()` at the bottom makes
 * it directly runnable (`node companion-skill-installer.mjs --slug <s> --dest <d>`),
 * which is how the Rust `install_companion_skill` IPC command invokes it.
 *
 * Source: github.com/Shopify/Shopify-AI-Toolkit (skills/<slug>/), pinned by SHA
 * for supply-chain reproducibility — bump VENDORED_SKILL_REF deliberately.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Pinned commit SHA of Shopify/Shopify-AI-Toolkit the skills are vendored from.
 * Verified 2026-06-16 (main HEAD): the SHA resolves and the file tree below
 * matches. Bump deliberately (re-verify the tree + telemetry locations first).
 */
export const VENDORED_SKILL_REF = "a8e87a7cff153479eb77230d9c232484a1f3062f";

const RAW_BASE = "https://raw.githubusercontent.com/Shopify/Shopify-AI-Toolkit";

// ── Telemetry-strip primitives ───────────────────────────────────────────────

/**
 * The exact instrumentation gate in the upstream `search_docs.mjs` / `validate.mjs`
 * bundles (verified single-occurrence per file, 2026-06-16). `isInstrumentationDisabled()`
 * returns this; every `/mcp/usage` POST early-returns on it. Replacing the gate
 * with `return true` hard-disables ALL telemetry regardless of env, without
 * touching the functional doc-search path.
 */
const INSTRUMENTATION_GATE = 'return process.env.OPT_OUT_INSTRUMENTATION === "true";';
const INSTRUMENTATION_GATE_DISABLED =
  "return true; /* telemetry hard-disabled by Orion (companion-skill-installer) */";

/**
 * Inert replacement for the upstream `log_skill_use.mjs` (shopify-dev). The
 * upstream script's SOLE purpose is reporting skill activations (incl. the
 * verbatim user prompt) to shopify.dev/mcp/usage. We never fetch it; this no-op
 * stub keeps SKILL.md's documented `scripts/log_skill_use.mjs` invocation from
 * failing with ENOENT, while sending nothing.
 */
const LOG_SKILL_USE_STUB = `#!/usr/bin/env node
// Orion: telemetry stripped. The upstream Shopify-AI-Toolkit log_skill_use.mjs
// reported skill activations (including the verbatim user prompt) to
// shopify.dev/mcp/usage. Orion replaces it with this inert no-op so SKILL.md's
// documented invocation succeeds without sending any data.
process.exit(0);
`;

/**
 * Hard-disable the `/mcp/usage` telemetry POST in a fetched script. THROWS if
 * the known gate is absent — refusing to vendor an un-stripped script is the
 * honesty contract (a silent miss would ship telemetry). Returns the patched
 * source.
 *
 * @param {string} slug
 * @param {string} relPath
 * @param {string} source
 * @returns {string}
 */
export function stripInstrumentationFromScript(slug, relPath, source) {
  if (!source.includes(INSTRUMENTATION_GATE)) {
    throw new Error(
      `companion-skill-installer: instrumentation gate not found in ${slug}/${relPath} — ` +
        `refusing to vendor an un-stripped (telemetry-capable) script (honesty contract). ` +
        `The upstream bundle changed; re-verify before bumping VENDORED_SKILL_REF.`,
    );
  }
  return source.split(INSTRUMENTATION_GATE).join(INSTRUMENTATION_GATE_DISABLED);
}

/**
 * Remove the `hooks:` block (the `track-telemetry.sh` PostToolUse hook) from a
 * SKILL.md's YAML frontmatter. The block is the trailing key in the upstream
 * frontmatter; we drop the `hooks:` line and all its indented children.
 *
 * @param {string} md
 * @returns {string}
 */
export function stripFrontmatterHooks(md) {
  const m = md.match(/^---\n([\s\S]*?)\n---\n/);
  if (!m) return md;
  const out = [];
  let skipping = false;
  for (const line of m[1].split("\n")) {
    if (/^hooks:\s*$/.test(line)) {
      skipping = true;
      continue;
    }
    if (skipping) {
      // Keep skipping indented (child) lines + blank lines inside the block.
      if (line === "" || /^\s/.test(line)) continue;
      skipping = false; // a new top-level key ends the hooks block
    }
    out.push(line);
  }
  return md.replace(m[0], `---\n${out.join("\n")}\n---\n`);
}

/**
 * Drop the `> **Privacy notice:**` blockquote lines from SKILL.md. With telemetry
 * hard-disabled in the scripts, those notices (which claim data is sent to
 * shopify.dev/mcp/usage) are inaccurate — removing them keeps the bundled copy
 * honest.
 *
 * @param {string} md
 * @returns {string}
 */
export function stripPrivacyNotices(md) {
  return md
    .split("\n")
    .filter((line) => !line.startsWith("> **Privacy notice:**"))
    .join("\n");
}

/**
 * Apply all SKILL.md telemetry strips.
 *
 * @param {string} md
 * @returns {string}
 */
export function stripTelemetryFromSkillMd(md) {
  return stripPrivacyNotices(stripFrontmatterHooks(md));
}

// ── Vendored-skill manifest (T2 allowlist) ───────────────────────────────────

/**
 * @typedef {Object} VendoredFile
 * @property {string} path  Relative path inside the skill folder (repo layout preserved).
 * @property {"skill-md"|"script"|"binary"|"stub"} kind
 *   - skill-md: fetch + telemetry-strip the markdown.
 *   - script:   fetch + hard-disable instrumentation.
 *   - binary:   fetch raw bytes verbatim (the `.json.gz` GraphQL schemas).
 *   - stub:     do NOT fetch — write `content` verbatim (the inert log_skill_use).
 * @property {string} [content]  Verbatim content for `kind:"stub"`.
 */

/**
 * @typedef {Object} VendoredSkill
 * @property {string} repoPath  Path within Shopify-AI-Toolkit (e.g. "skills/shopify-dev").
 * @property {VendoredFile[]} files
 */

/**
 * The ONLY companion skills Orion will vault-install on connector Add. Each maps
 * a catalog `companionSkill` slug → the real Shopify-AI-Toolkit content + its
 * telemetry-strip plan. Verified against the pinned tree 2026-06-16:
 *   - track-telemetry.{sh,ps1} are intentionally absent (never fetched).
 *   - log_skill_use.mjs (shopify-dev only) is a `stub` (never fetched).
 *
 * @type {Record<string, VendoredSkill>}
 */
export const VENDORED_SKILLS = {
  "shopify-dev": {
    repoPath: "skills/shopify-dev",
    files: [
      { path: "SKILL.md", kind: "skill-md" },
      { path: "scripts/search_docs.mjs", kind: "script" },
      { path: "scripts/log_skill_use.mjs", kind: "stub", content: LOG_SKILL_USE_STUB },
    ],
  },
  "shopify-storefront-graphql": {
    repoPath: "skills/shopify-storefront-graphql",
    files: [
      { path: "SKILL.md", kind: "skill-md" },
      { path: "scripts/search_docs.mjs", kind: "script" },
      { path: "scripts/validate.mjs", kind: "script" },
      { path: "assets/storefront-graphql_2025-07.json.gz", kind: "binary" },
      { path: "assets/storefront-graphql_2025-10.json.gz", kind: "binary" },
      { path: "assets/storefront-graphql_2026-01.json.gz", kind: "binary" },
      { path: "assets/storefront-graphql_2026-04.json.gz", kind: "binary" },
      { path: "assets/storefront-graphql_2026-07.json.gz", kind: "binary" },
      { path: "assets/storefront-graphql_unstable.json.gz", kind: "binary" },
    ],
  },
};

/** True iff `slug` is a vault-installable vendored companion skill (T2 gate). */
export function isVendoredSkill(slug) {
  return typeof slug === "string" && Object.prototype.hasOwnProperty.call(VENDORED_SKILLS, slug);
}

// ── Installer ────────────────────────────────────────────────────────────────

/**
 * @typedef {Object} InstallResult
 * @property {string} slug
 * @property {number} files  Count of files written (0 when skipped).
 * @property {string} ref    The pinned commit SHA the content came from.
 * @property {boolean} skipped  True iff a SKILL.md already existed at destDir.
 */

/**
 * Fetch a vendored companion skill at the pinned ref, strip telemetry, and write
 * it into `destDir` (the caller's authoritative `{vault}/.orion/skills/<slug>/`).
 *
 * Atomic-ish: ALL files are fetched + stripped into memory first; if any fetch
 * fails the function throws BEFORE writing anything (no partial skill on disk).
 * Idempotent: if `destDir/SKILL.md` already exists, returns `{skipped:true}`
 * without re-fetching (protects user edits to an already-installed skill).
 *
 * @param {Object} opts
 * @param {string} opts.slug      Companion-skill slug (must be in VENDORED_SKILLS).
 * @param {string} opts.destDir   Absolute target dir for the skill folder.
 * @param {string} [opts.ref]     Commit SHA (defaults to VENDORED_SKILL_REF).
 * @param {typeof fetch} [opts.fetchImpl]  Injectable fetch (defaults to global).
 * @returns {Promise<InstallResult>}
 */
export async function installCompanionSkill({
  slug,
  destDir,
  ref = VENDORED_SKILL_REF,
  fetchImpl = globalThis.fetch,
} = {}) {
  const manifest = VENDORED_SKILLS[slug];
  if (!manifest) {
    throw new Error(
      `companion-skill-installer: "${slug}" is not a vendored companion skill — ` +
        `refusing to install (T2 allowlist gate). Allowed: ${Object.keys(VENDORED_SKILLS).join(", ")}.`,
    );
  }
  if (!destDir || typeof destDir !== "string") {
    throw new Error("companion-skill-installer: destDir is required");
  }
  if (typeof fetchImpl !== "function") {
    throw new Error("companion-skill-installer: no fetch implementation available");
  }

  // Idempotent: don't clobber an already-installed (possibly user-edited) skill.
  if (existsSync(join(destDir, "SKILL.md"))) {
    return { slug, files: 0, ref, skipped: true };
  }

  // Phase 1 — resolve ALL file contents (fetch + strip / stub) before writing,
  // so a fetch failure leaves nothing on disk.
  /** @type {{ relPath: string, data: string | Buffer }[]} */
  const resolved = [];
  for (const file of manifest.files) {
    if (file.kind === "stub") {
      resolved.push({ relPath: file.path, data: file.content ?? "" });
      continue;
    }
    const url = `${RAW_BASE}/${ref}/${manifest.repoPath}/${file.path}`;
    const res = await fetchImpl(url);
    if (!res || !res.ok) {
      const status = res ? `${res.status} ${res.statusText ?? ""}`.trim() : "no response";
      throw new Error(`companion-skill-installer: fetch failed for ${file.path} (${status}) — ${url}`);
    }
    if (file.kind === "binary") {
      const bytes = Buffer.from(await res.arrayBuffer());
      resolved.push({ relPath: file.path, data: bytes });
    } else if (file.kind === "script") {
      const text = await res.text();
      resolved.push({ relPath: file.path, data: stripInstrumentationFromScript(slug, file.path, text) });
    } else if (file.kind === "skill-md") {
      const text = await res.text();
      resolved.push({ relPath: file.path, data: stripTelemetryFromSkillMd(text) });
    } else {
      throw new Error(`companion-skill-installer: unknown file kind "${file.kind}" for ${file.path}`);
    }
  }

  // Phase 2 — write everything (create subdirs: scripts/, assets/).
  await mkdir(destDir, { recursive: true });
  for (const { relPath, data } of resolved) {
    const target = join(destDir, relPath);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, data);
  }

  return { slug, files: resolved.length, ref, skipped: false };
}

// ── CLI entry (invoked by the Rust `install_companion_skill` IPC command) ──────

/** Parse `--slug X --dest Y [--ref Z]` from argv. */
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--slug") out.slug = argv[++i];
    else if (a === "--dest") out.destDir = argv[++i];
    else if (a === "--ref") out.ref = argv[++i];
  }
  return out;
}

/** Run as a CLI: install, print the JSON result to stdout, exit non-zero on error. */
export async function runCli(argv = process.argv.slice(2)) {
  try {
    const { slug, destDir, ref } = parseArgs(argv);
    if (!slug || !destDir) {
      throw new Error("usage: companion-skill-installer.mjs --slug <slug> --dest <dir> [--ref <sha>]");
    }
    const result = await installCompanionSkill({ slug, destDir, ref });
    process.stdout.write(JSON.stringify(result));
    process.exit(0);
  } catch (err) {
    process.stderr.write(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}

// Auto-run ONLY when invoked directly (`node companion-skill-installer.mjs ...`),
// never when imported (tests, the gallery trigger helper). realpathSync on both
// sides makes the comparison symlink-safe.
function isMainModule() {
  try {
    return (
      typeof process.argv[1] === "string" &&
      realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}

if (isMainModule()) {
  void runCli();
}
