#!/usr/bin/env node
/**
 * cli-context-generator.mjs — write GEMINI.md / QWEN.md context files
 * to the user's vault root.
 *
 * Rust's `generate_cli_context_file(target, persona)` Tauri command spawns
 * this script with `--target <slug> --persona <slug> --vault-root <path>`
 * and captures stdout as the absolute path of the written file.
 *
 * Target matrix (plan §1.5):
 *   gemini → writes <vault-root>/GEMINI.md from templates/GEMINI.md.hbs
 *   qwen   → writes <vault-root>/QWEN.md   from templates/QWEN.md.hbs
 *   claude / codex → rejected at the Rust layer (they use pack installers).
 *
 * Template substitution (minimal handlebars-lite, no runtime dep):
 *   {{persona}}       → raw persona slug
 *   {{vault_path}}    → absolute vault root path
 *   {{orion_version}} → version string read from orion-butler/package.json
 *   {{#if (eq persona 'X')}}...{{/if}} → included when persona matches,
 *                                        otherwise stripped whole-block.
 *
 * We intentionally avoid adding `handlebars` as a runtime dep — the three
 * vars and six conditional blocks are simpler to implement correctly in
 * ~40 LOC than to pull in a new package for. If templates ever grow
 * complex (loops, partials, helpers), swap to real handlebars then.
 *
 * Output: absolute path of the written file on stdout; exit 0. On hard
 * failure, error message on stderr; exit 1.
 */

import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const VALID_TARGETS = new Set(["gemini", "qwen"]);
const VALID_PERSONAS = new Set([
  "pm",
  "designer",
  "writer",
  "researcher",
  "engineer",
  "other",
]);

// ---------------------------------------------------------------------------
// Arg parsing (minimal, no dep)
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = { target: null, persona: null, vaultRoot: null };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = argv[i + 1];
    if (flag === "--target" && next) {
      args.target = next;
      i += 1;
    } else if (flag === "--persona" && next) {
      args.persona = next;
      i += 1;
    } else if (flag === "--vault-root" && next) {
      args.vaultRoot = next;
      i += 1;
    }
  }
  return args;
}

// ---------------------------------------------------------------------------
// Handlebars-lite: {{var}} substitution + {{#if (eq persona 'X')}}...{{/if}}
// ---------------------------------------------------------------------------

/**
 * Evaluate `{{#if (eq persona 'VALUE')}}...{{/if}}` blocks by stripping the
 * wrapper when the persona matches (keeping the body) or stripping the whole
 * block (body included) when it does not.
 *
 * Regex is non-greedy and anchored to matching `{{/if}}` — nesting is NOT
 * supported. The templates in this project use flat (non-nested) blocks.
 */
function evaluatePersonaConditionals(template, persona) {
  // Accept either single or double quotes around the persona literal —
  // prettier rewrites single → double when it formats the .hbs template.
  const pattern =
    /\{\{#if \(eq persona ['"]([a-z]+)['"]\)\}\}([\s\S]*?)\{\{\/if\}\}/g;
  return template.replace(pattern, (_match, wantPersona, body) => {
    return wantPersona === persona ? body : "";
  });
}

/**
 * Substitute the three plain `{{var}}` placeholders. Uses `replaceAll` for
 * clarity and to avoid accidental partial matches from a naive regex.
 */
function substituteVars(template, vars) {
  let out = template;
  for (const [key, value] of Object.entries(vars)) {
    out = out.split(`{{${key}}}`).join(value);
  }
  return out;
}

/**
 * Collapse 3+ consecutive blank lines to 2 after conditional blocks were
 * stripped — keeps the output tidy when 5 of 6 persona blocks are removed.
 */
function collapseBlankLines(text) {
  return text.replace(/\n{3,}/g, "\n\n");
}

// ---------------------------------------------------------------------------
// Orion project root + package.json version
// ---------------------------------------------------------------------------

async function readOrionVersion() {
  // Walk up from this script to find the Orion project root package.json.
  // The project root is identified by a sibling `prompts/agents/` dir —
  // same signature that agent-pack-installer.mjs uses to locate the root.
  // The intermediate `src-tauri/sidecar/package.json` is the sidecar
  // sub-package (name = orion-sdk-sidecar) and must be skipped; the
  // actual project root is `src-tauri/sidecar/` → `src-tauri/` → root.
  const { access } = await import("node:fs/promises");
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  let cur = resolve(scriptDir);
  for (let i = 0; i < 8; i += 1) {
    const pkgPath = join(cur, "package.json");
    try {
      await access(join(cur, "prompts", "agents"));
      const raw = await readFile(pkgPath, "utf8");
      const pkg = JSON.parse(raw);
      if (pkg && typeof pkg.version === "string") {
        return pkg.version;
      }
    } catch {
      // not the project root — keep walking up
    }
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  throw new Error(
    "Could not locate Orion project root package.json to resolve orion_version " +
      "(expected a dir containing both package.json and prompts/agents/)",
  );
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

export async function runGenerator({ target, persona, vaultRoot } = {}) {
  if (!VALID_TARGETS.has(target)) {
    throw new Error(
      `Invalid --target '${target}'. Expected one of: ${[...VALID_TARGETS].join(", ")}`,
    );
  }
  if (!VALID_PERSONAS.has(persona)) {
    throw new Error(
      `Invalid --persona '${persona}'. Expected one of: ${[...VALID_PERSONAS].join(", ")}`,
    );
  }
  if (!vaultRoot || typeof vaultRoot !== "string") {
    throw new Error("Missing or invalid --vault-root");
  }

  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const templateName = target === "gemini" ? "GEMINI.md.hbs" : "QWEN.md.hbs";
  const templatePath = join(scriptDir, "templates", templateName);

  let template;
  try {
    template = await readFile(templatePath, "utf8");
  } catch (err) {
    throw new Error(
      `Failed to read template '${templatePath}': ${err && err.message ? err.message : err}`,
    );
  }

  const orionVersion = await readOrionVersion();

  let rendered = evaluatePersonaConditionals(template, persona);
  rendered = substituteVars(rendered, {
    persona,
    vault_path: vaultRoot,
    orion_version: orionVersion,
  });
  rendered = collapseBlankLines(rendered);

  const outputName = target === "gemini" ? "GEMINI.md" : "QWEN.md";
  const outputPath = resolve(vaultRoot, outputName);
  await writeFile(outputPath, rendered, "utf8");
  return outputPath;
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
  const args = parseArgs(process.argv.slice(2));
  runGenerator(args)
    .then((outputPath) => {
      process.stdout.write(outputPath);
      process.exit(0);
    })
    .catch((err) => {
      process.stderr.write(String((err && err.stack) || err));
      process.exit(1);
    });
}
