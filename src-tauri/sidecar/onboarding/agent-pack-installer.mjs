#!/usr/bin/env node
/**
 * agent-pack-installer.mjs — per-CLI agent-pack installer for Orion's
 * `prompts/agents/*.md` bundle.
 *
 * Rust's `install_agent_pack(target)` Tauri command spawns this script
 * with `--target <slug>` and captures stdout as JSON.
 *
 * Target matrix (plan §1.4):
 *   claude → copy prompts/agents (recursive, .md files) → ~/.claude/agents/orion/<rel>
 *            (namespaced so Orion's pack doesn't clobber user-authored
 *             agents at `~/.claude/agents/<name>.md`)
 *   codex  → STUB — Task 6.2 (md→toml converter) blocks this target.
 *            Returns an ERROR sentinel in `report.errors` rather than
 *            throwing, so the UI can show a clean "Codex agent install
 *            requires a pending Orion update" message without crashing.
 *   gemini → no-op. Gemini consumes `GEMINI.md` at vault root (IMPL-009).
 *   qwen   → no-op. Qwen consumes `QWEN.md` at vault root (IMPL-009).
 *
 * mtime-skip: every per-file copy goes through `copyWithSkip` which
 * preserves user edits (see mtime-skip.mjs).
 *
 * Orion root resolution:
 *   1. `CLAUDE_PROJECT_DIR` env var (set by `src-tauri/src/sidecar/config.rs`)
 *   2. `ORION_PROJECT_DIR` env var (test harness override)
 *   3. walk up from this script's dir until a dir contains `prompts/agents/`
 *
 * Output: `JSON.stringify(InstallReport)` to stdout, exit 0 unless hard
 * failure (in which case exit 1 and stderr carries the error).
 */

import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join, relative, resolve } from "node:path";

import { copyWithSkip } from "./mtime-skip.mjs";

const VALID_TARGETS = new Set(["claude", "codex", "gemini", "qwen"]);

// ---------------------------------------------------------------------------
// Arg parsing (minimal, no dep)
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = { target: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--target" && i + 1 < argv.length) {
      args.target = argv[i + 1];
      i += 1;
    }
  }
  return args;
}

// ---------------------------------------------------------------------------
// Orion root resolution
// ---------------------------------------------------------------------------

async function dirHasAgentsPrompts(dir) {
  try {
    const s = await stat(join(dir, "prompts", "agents"));
    return s.isDirectory();
  } catch {
    return false;
  }
}

/**
 * Find the Orion project root. Checks env vars first, then walks up from
 * this script's directory. Throws if not found.
 */
export async function resolveOrionRoot() {
  const fromEnv =
    process.env.CLAUDE_PROJECT_DIR || process.env.ORION_PROJECT_DIR;
  if (fromEnv) {
    if (await dirHasAgentsPrompts(fromEnv)) return resolve(fromEnv);
    // Env var is explicit — treat it as authoritative. Don't silently
    // fall back to walking up from the script dir (which would bypass
    // the caller's intent and hide configuration bugs).
    throw new Error(
      `CLAUDE_PROJECT_DIR / ORION_PROJECT_DIR is set to '${fromEnv}' but ` +
        `no prompts/agents/ dir found there. Could not locate Orion project root.`,
    );
  }
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  let cur = resolve(scriptDir);
  // Walk up at most 8 levels — script lives at src-tauri/sidecar/onboarding/,
  // project root is 3 levels up. Extra headroom for prod-bundle layouts.
  for (let i = 0; i < 8; i += 1) {
    if (await dirHasAgentsPrompts(cur)) return cur;
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  throw new Error(
    "Could not locate Orion project root (expected prompts/agents/ dir). " +
      "Set CLAUDE_PROJECT_DIR or ORION_PROJECT_DIR env var.",
  );
}

// ---------------------------------------------------------------------------
// File walker: collect all *.md files under a directory (recursive)
// ---------------------------------------------------------------------------

async function walkMarkdown(dir) {
  const out = [];
  async function recur(cur) {
    let entries;
    try {
      entries = await readdir(cur, { withFileTypes: true });
    } catch (err) {
      if (err && err.code === "ENOENT") return;
      throw err;
    }
    for (const entry of entries) {
      const full = join(cur, entry.name);
      if (entry.isDirectory()) {
        await recur(full);
      } else if (entry.isFile() && entry.name.endsWith(".md")) {
        out.push(full);
      }
    }
  }
  await recur(dir);
  return out;
}

// ---------------------------------------------------------------------------
// Target handlers
// ---------------------------------------------------------------------------

/**
 * Build an empty InstallReport for a given target. `destination` is the
 * human-readable path where the installed files live.
 */
function emptyReport(target, destination) {
  return { target, count: 0, skipped: 0, destination, errors: [] };
}

/**
 * Claude: copy every `prompts/agents/**\/*.md` → `~/.claude/agents/orion/<rel>`.
 *
 * The `orion/` namespace keeps Orion's pack isolated from user-authored
 * agents. Users can uninstall the pack by `rm -rf ~/.claude/agents/orion/`
 * without touching their own files.
 */
async function installForClaude(orionRoot, home) {
  const srcDir = join(orionRoot, "prompts", "agents");
  const destDir = join(home, ".claude", "agents", "orion");
  const report = emptyReport("claude", destDir);

  const files = await walkMarkdown(srcDir);
  for (const src of files) {
    const rel = relative(srcDir, src);
    const dest = join(destDir, rel);
    try {
      await copyWithSkip(src, dest, report);
    } catch (err) {
      report.errors.push(
        `ERROR:${dest}: ${err && err.message ? err.message : String(err)}`,
      );
    }
  }
  return report;
}

/**
 * Codex: STUB — Task 6.2 (md→toml converter) blocks this target. We
 * emit a single ERROR sentinel in `report.errors` rather than throwing
 * so the Rust wrapper can still parse a valid InstallReport and the UI
 * can surface a graceful "pending" state.
 *
 * When Task 6.2 lands, replace this body with:
 *   1. glob prompts/agents/**\/*.md
 *   2. for each: convert via md-to-toml.mjs
 *   3. write to ~/.codex/agents/orion-<name>.toml with mtime-skip
 */
async function installForCodex(_orionRoot, home) {
  const destDir = join(home, ".codex", "agents");
  const report = emptyReport("codex", destDir);
  report.errors.push(
    "ERROR:md-to-toml not yet implemented; Task 6.2 blocks Codex agent install",
  );
  return report;
}

/**
 * Gemini / Qwen: no-op. They consume the context file generated by
 * IMPL-009 (`GEMINI.md` / `QWEN.md` at vault root), not pack files.
 */
function installNoop(target) {
  return emptyReport(target, "(not applicable — uses context file)");
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

export async function runInstaller({ target, home = homedir() } = {}) {
  if (!VALID_TARGETS.has(target)) {
    throw new Error(
      `Invalid --target '${target}'. Expected one of: ${[...VALID_TARGETS].join(", ")}`,
    );
  }
  const orionRoot = await resolveOrionRoot();

  switch (target) {
    case "claude":
      return installForClaude(orionRoot, home);
    case "codex":
      return installForCodex(orionRoot, home);
    case "gemini":
    case "qwen":
      return installNoop(target);
    default:
      // Unreachable — guarded above — but keeps the switch exhaustive.
      throw new Error(`unreachable: target=${target}`);
  }
}

// Only run when invoked as a script (not when imported by tests).
const invokedAsScript = (() => {
  try {
    return (
      process.argv[1] &&
      resolve(process.argv[1]) === fileURLToPath(import.meta.url)
    );
  } catch {
    return false;
  }
})();

if (invokedAsScript) {
  const { target } = parseArgs(process.argv.slice(2));
  runInstaller({ target })
    .then((report) => {
      process.stdout.write(JSON.stringify(report));
      process.exit(0);
    })
    .catch((err) => {
      process.stderr.write(String((err && err.stack) || err));
      process.exit(1);
    });
}
