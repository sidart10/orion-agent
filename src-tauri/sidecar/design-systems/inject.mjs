/**
 * Design-system prompt injection — the SHARED, engine-agnostic builder.
 *
 * Both engines call `resolveDesignSystemSectionForQuery(...)` and pass the
 * returned string into their own prompt builder:
 *   - Pi:     engine/pi-system-prompt.mjs (sections.push)
 * One implementation here ⇒ dual-engine parity by construction (the block is
 * byte-identical on both engines for the same active design system).
 *
 * Block order mirrors Open Design's composeSystemPrompt (verified against
 * apps/daemon/src/prompts/system.ts): USAGE → DESIGN.md (authoritative) →
 * tokens.css (the binding contract) → component manifest. Every part is gated;
 * when no design system is active the resolver returns '' and NOTHING is
 * injected (zero behavior change for sessions without a design system).
 *
 * Storage (filesystem, no DB — keeps the hot prompt path decoupled):
 *   - user default  : {vaultRoot}/.orion/design-system.json  -> { "default": "<slug>" }
 *   - project active : {projectPath}/index.md frontmatter      -> design_system: <slug>
 * Resolution precedence: project-active → user-default → none.
 */
import { readFileSync, readdirSync } from "fs";
import { join } from "path";
import { bundledPromptsDir, userSkillsDirFor } from "../lib/paths.mjs";
import { resolveActiveDesignSystem } from "./loader.mjs";
import { parseSkillFrontmatter, readSkillOdMeta } from "./skill-od-meta.mjs";

/**
 * Craft = universal "taste" rules injected alongside the active design system,
 * regardless of brand, ONLY when a design system is active (plain sessions are
 * untouched). Open Design binds ONE skill per run and injects that skill's
 * `od.craft.requires`. Orion skills are MODEL-INVOKED (no single bound skill at
 * prompt-assembly time), so rather than one skill's list we inject:
 *
 *   CORE_CRAFT floor (5 universal docs, always on when a DS is active)
 *     ∪ the UNION of every loaded design-skill's `od.craft.requires`
 *
 * `collectCraftNames()` computes that union via the `skill-od-meta` parser
 * (which parses `craft.requires`), so a vendored skill's declared docs
 * auto-promote into the prompt. Docs that NO loaded skill declares (e.g.
 * accessibility-baseline, animation-discipline, form-validation) stay a PULL
 * LAYER on disk at prompts/craft/<name>.md until a skill needs them — keeping
 * prompt mass bounded to floor + what skills actually use, rather than always
 * injecting all 11 (~102KB). Files: prompts/craft/<name>.md.
 */
const CORE_CRAFT = [
  "anti-ai-slop",
  "typography",
  "typography-hierarchy",
  "color",
  "state-coverage",
];

// vaultRoot -> resolved craft-name list. Process-lifetime cache: the loaded
// skill set is stable within a sidecar process; a newly-vendored skill's craft
// needs appear on next restart (same reconcile model as the skill loader).
const _craftNamesCache = new Map();

/** Absolute SKILL.md paths for every skill folder directly under baseDir. */
function skillMdPathsIn(baseDir) {
  let entries;
  try {
    entries = readdirSync(baseDir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isDirectory() && !e.name.startsWith("."))
    .map((e) => join(baseDir, e.name, "SKILL.md"));
}

/**
 * Craft docs to inject = CORE_CRAFT floor ∪ every loaded design recipe's
 * `od.craft.requires` (bundled prompts/skills + prompts/design-templates +
 * vault .orion/skills), resolved via the skill-od-meta parser. CORE stays
 * first (insertion-ordered). design-templates carries the renderable recipes
 * that used to live as deliverable skills — their craft declarations moved
 * with them.
 */
function collectCraftNames(vaultRoot) {
  const key = vaultRoot || "__no_vault__";
  const cached = _craftNamesCache.get(key);
  if (cached) return cached;
  const names = new Set(CORE_CRAFT);
  const paths = [
    ...skillMdPathsIn(join(bundledPromptsDir(), "skills")),
    ...skillMdPathsIn(join(bundledPromptsDir(), "design-templates")),
  ];
  if (vaultRoot) paths.push(...skillMdPathsIn(userSkillsDirFor(vaultRoot)));
  for (const p of paths) {
    const meta = readSkillOdMeta(p);
    if (meta && Array.isArray(meta.craft.requires)) {
      for (const c of meta.craft.requires) {
        if (typeof c === "string" && c.trim()) names.add(c.trim());
      }
    }
  }
  const arr = [...names];
  _craftNamesCache.set(key, arr);
  return arr;
}

function buildCraftSection(names) {
  const dir = join(bundledPromptsDir(), "craft");
  const used = [];
  const bodies = [];
  for (const name of names) {
    try {
      const body = readFileSync(join(dir, `${name}.md`), "utf8").trim();
      if (body) {
        bodies.push(body);
        used.push(name);
      }
    } catch {
      /* a requested craft name with no vendored file — skip it */
    }
  }
  if (bodies.length === 0) return "";
  return (
    `## Active craft references — ${used.join(", ")}\n\n` +
    `These craft rules are universal — they apply on top of the active design system ` +
    `regardless of brand. The DESIGN.md decides *which* tokens to use; craft rules decide ` +
    `*how* to use them. On any conflict, the brand wins for token values; craft rules still ` +
    `apply to anything the brand does not override (letter-spacing, accent-overuse caps, ` +
    `anti-AI-slop patterns).\n\n` +
    bodies.join("\n\n---\n\n")
  );
}

/** Read the per-vault user-default design-system slug, or null. */
export function readUserDefaultDesignSystemId(vaultRoot) {
  if (!vaultRoot) return null;
  try {
    const raw = readFileSync(join(vaultRoot, ".orion", "design-system.json"), "utf8");
    const json = JSON.parse(raw);
    const id = json && typeof json.default === "string" ? json.default.trim() : "";
    return id || null;
  } catch {
    return null;
  }
}

/**
 * Read the per-project active design-system slug, or null.
 * Primary source: `<projectPath>/.orion/design-system.json` (written by the
 * per-project picker — same shape as the vault default file). Fallback:
 * `index.md` frontmatter `design_system:` (portable / hand-set).
 */
export function readProjectActiveDesignSystemId(projectPath) {
  if (!projectPath) return null;
  // 1. The per-project picker file.
  try {
    const raw = readFileSync(join(projectPath, ".orion", "design-system.json"), "utf8");
    const json = JSON.parse(raw);
    const id = json && typeof json.default === "string" ? json.default.trim() : "";
    if (id) return id;
  } catch {
    /* no per-project file — fall through to index.md frontmatter */
  }
  // 2. index.md frontmatter fallback.
  let text;
  try {
    text = readFileSync(join(projectPath, "index.md"), "utf8");
  } catch {
    return null;
  }
  const fm = parseSkillFrontmatter(text); // generic frontmatter parse
  const id = fm && typeof fm.design_system === "string" ? fm.design_system.trim() : "";
  return id || null;
}

/**
 * Build the design-system prompt section from a loaded system object
 * (the shape returned by loader.mjs::getDesignSystem). Returns '' if the
 * system has no DESIGN.md body.
 * @param {ReturnType<import('./loader.mjs').getDesignSystem>} system
 * @returns {string}
 */
export function buildDesignSystemSection(system) {
  if (!system || !system.design || !system.design.trim()) return "";
  const title = system.name || system.slug;
  const parts = [];

  if (system.usage && system.usage.trim()) {
    parts.push(`## How to use this design system — ${title}\n\n${system.usage.trim()}`);
  }

  parts.push(
    `## Active design system — ${title}\n\n` +
      `Treat the following DESIGN.md as authoritative for color, typography, spacing, and ` +
      `component rules. Do not invent tokens outside this palette. When you generate any ` +
      `artifact (HTML page, deck, etc.) for this session, bind these tokens before writing layout.\n\n` +
      system.design.trim(),
  );

  if (system.tokensCss && system.tokensCss.trim()) {
    parts.push(
      `## Active design system tokens — ${title}\n\n` +
        `The block below is this brand's tokens.css contract. **Paste the unscoped ` +
        `\`:root { ... }\` block verbatim into the artifact's first \`<style>\`** for both ` +
        `fragment HTML and full \`<!doctype html>\` documents so every \`var(--*)\` reference ` +
        `resolves from the saved source. Orion preview also injects the active token block into ` +
        `full documents as a safety net, but that is preview-only; the generated artifact must ` +
        `still carry this token contract itself. Do not invent new tokens. Do not redefine these ` +
        `values. Do not write raw hex outside this \`:root\` block. The DESIGN.md above is prose; ` +
        `this is the binding contract.\n\n` +
        "```css\n" +
        system.tokensCss.trim() +
        "\n```",
    );
  }

  if (system.componentsManifest && system.componentsManifest.trim()) {
    parts.push(
      `## Reference component manifest — ${title}\n\n` +
        `A compact inventory of this brand's components. Match the listed selectors, class ` +
        `names, token references, and spacing cadence; prefer these over inventing new ` +
        `component shapes.\n\n` +
        "```json\n" +
        system.componentsManifest.trim() +
        "\n```",
    );
  }

  return parts.join("\n\n");
}

/**
 * Resolve the active design system for a query and return its prompt section.
 * Returns '' when no design system is active (the gate).
 * @param {{ vaultRoot?: string|null, projectPath?: string|null }} opts
 * @returns {string}
 */
export function resolveDesignSystemSectionForQuery({ vaultRoot, projectPath } = {}) {
  const userDefaultId = readUserDefaultDesignSystemId(vaultRoot);
  const projectActiveId = readProjectActiveDesignSystemId(projectPath);
  if (!userDefaultId && !projectActiveId) return "";
  const system = resolveActiveDesignSystem({ projectActiveId, userDefaultId, vaultRoot });
  if (!system) return "";
  const dsSection = buildDesignSystemSection(system);
  if (!dsSection) return "";
  // Append craft (CORE floor ∪ loaded skills' od.craft.requires) — only ever
  // when a design system is active, so plain sessions are untouched.
  const craft = buildCraftSection(collectCraftNames(vaultRoot));
  return craft ? `${dsSection}\n\n${craft}` : dsSection;
}
