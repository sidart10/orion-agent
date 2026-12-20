#!/usr/bin/env node
/**
 * skill-pack-installer.mjs — per-CLI skill-pack installer for Orion's
 * `prompts/skills/*\/` bundle.
 *
 * Rust's `install_skill_pack(target)` Tauri command spawns this script
 * with `--target <slug>` and captures stdout as JSON.
 *
 * Target matrix (plan §1.4, IMPL-002 Codex spike §5):
 *   claude → copy each `prompts/skills/<slug>/` → `~/.claude/skills/orion/<slug>/`
 *   codex  → copy each `prompts/skills/<slug>/` → `~/.codex/skills/<slug>/`
 *            (Codex skill format IS Claude skill format — verbatim copy.
 *             IMPL-002 collapsed the planned MD→TOML skill translator.)
 *   gemini → no-op. Gemini consumes GEMINI.md, not skills.
 *   qwen   → no-op. Qwen consumes QWEN.md, not skills.
 *
 * mtime-skip applies PER-FILE (not per-directory). That way if a user
 * edits just one file inside a skill dir (e.g., tweaks SKILL.md), their
 * edit is preserved while newer siblings (e.g., added scripts) still
 * install cleanly.
 */

import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join, relative, resolve } from "node:path";

import { copyWithSkip } from "./mtime-skip.mjs";

const VALID_TARGETS = new Set(["claude", "codex", "gemini", "qwen"]);

// ---------------------------------------------------------------------------
// Arg parsing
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
// Orion root resolution (mirrors agent-pack-installer)
// ---------------------------------------------------------------------------

async function dirHasSkillsPrompts(dir) {
  try {
    const s = await stat(join(dir, "prompts", "skills"));
    return s.isDirectory();
  } catch {
    return false;
  }
}

export async function resolveOrionRoot() {
  const fromEnv =
    process.env.CLAUDE_PROJECT_DIR || process.env.ORION_PROJECT_DIR;
  if (fromEnv) {
    if (await dirHasSkillsPrompts(fromEnv)) return resolve(fromEnv);
    // Env var is explicit — treat it as authoritative. Don't silently
    // fall back to walking up from the script dir (which would bypass
    // the caller's intent and hide configuration bugs).
    throw new Error(
      `CLAUDE_PROJECT_DIR / ORION_PROJECT_DIR is set to '${fromEnv}' but ` +
        `no prompts/skills/ dir found there. Could not locate Orion project root.`,
    );
  }
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  let cur = resolve(scriptDir);
  for (let i = 0; i < 8; i += 1) {
    if (await dirHasSkillsPrompts(cur)) return cur;
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  throw new Error(
    "Could not locate Orion project root (expected prompts/skills/ dir). " +
      "Set CLAUDE_PROJECT_DIR or ORION_PROJECT_DIR env var.",
  );
}

// ---------------------------------------------------------------------------
// Recursive file walker (all files, not just .md — skills ship scripts/assets)
// ---------------------------------------------------------------------------

async function walkAllFiles(dir) {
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
      } else if (entry.isFile()) {
        out.push(full);
      }
    }
  }
  await recur(dir);
  return out;
}

/**
 * List immediate subdirectories of `dir` (one per skill bundle). Returns
 * empty array if `dir` doesn't exist (treated as "no skills to install").
 */
async function listSkillDirs(skillsRoot) {
  let entries;
  try {
    entries = await readdir(skillsRoot, { withFileTypes: true });
  } catch (err) {
    if (err && err.code === "ENOENT") return [];
    throw err;
  }
  return (
    entries
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      // Skip hidden / shared dirs (e.g., `_shared`, `.gitignore` would be a
      // file anyway). The convention in prompts/skills/ is that underscore-
      // prefixed dirs are internal shared helpers.
      .filter((name) => !name.startsWith(".") && !name.startsWith("_"))
  );
}

// ---------------------------------------------------------------------------
// Target handlers
// ---------------------------------------------------------------------------

function emptyReport(target, destination) {
  return { target, count: 0, skipped: 0, destination, errors: [] };
}

/**
 * Copy every file inside each skill directory to `<destRoot>/<slug>/`,
 * applying mtime-skip per-file. Shared between claude + codex targets
 * because Codex skill format IS Claude skill format.
 */
async function copySkillsTo(orionRoot, destRoot, target) {
  const srcRoot = join(orionRoot, "prompts", "skills");
  const report = emptyReport(target, destRoot);
  const skillNames = await listSkillDirs(srcRoot);

  for (const skillName of skillNames) {
    const srcSkillDir = join(srcRoot, skillName);
    const destSkillDir = join(destRoot, skillName);
    const files = await walkAllFiles(srcSkillDir);
    for (const src of files) {
      const rel = relative(srcSkillDir, src);
      const dest = join(destSkillDir, rel);
      try {
        await copyWithSkip(src, dest, report);
      } catch (err) {
        report.errors.push(
          `ERROR:${dest}: ${err && err.message ? err.message : String(err)}`,
        );
      }
    }
  }
  return report;
}

async function installForClaude(orionRoot, home) {
  const destRoot = join(home, ".claude", "skills", "orion");
  return copySkillsTo(orionRoot, destRoot, "claude");
}

async function installForCodex(orionRoot, home) {
  // Codex skills dir (no orion/ namespace — skills are flat subdirs under
  // ~/.codex/skills/ per IMPL-002 spike §2). If this collides with a
  // user-authored skill of the same name, mtime-skip will preserve the
  // user's edits on re-install.
  const destRoot = join(home, ".codex", "skills");
  return copySkillsTo(orionRoot, destRoot, "codex");
}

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
      throw new Error(`unreachable: target=${target}`);
  }
}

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
