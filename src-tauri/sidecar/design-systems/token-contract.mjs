/**
 * Design-token contract — the deterministic brand→Orion-tokens mapper.
 *
 * Ported from Open Design's `design-token-contract.ts` (apps/daemon/src), but
 * self-contained: instead of OD's external `@open-design/contracts` TOKEN_SCHEMA
 * this module defines Orion's canonical `:root` vocabulary inline (the exact
 * names the bundled `prompts/design-systems/<slug>/tokens.css` use and the Rust
 * preview parser reads — `--bg --surface --fg --muted --border --accent
 * --font-display --font-body`).
 *
 * The job: given an arbitrary brand's CSS custom properties (names like
 * `--background`, `--primary`, `--brand-foreground`), map them DETERMINISTICALLY
 * onto Orion's fixed token set so the same `var(--accent)` references resolve in
 * every generated artifact. This is the part an LLM does unreliably and code
 * does perfectly — that is why Wave C ports it as a module rather than letting
 * the agent eyeball the mapping.
 *
 * Pipeline (`bindTokens`):
 *   1. exact name match (source `--accent` → canonical `--accent`)   → high
 *   2. role/needle heuristic (`--primary` → `--accent`) + validator  → medium
 *   3. canonical default (neutral fallback)                          → low | fallback
 *
 * Pure module: no fs, no network. `extract-css.mjs` feeds it source tokens;
 * `import.mjs` renders + writes the folder.
 */

const DEFAULT_BODY_FONT =
  'Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const DEFAULT_MONO_FONT =
  'ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Monaco, Consolas, monospace';

/**
 * Orion's canonical token vocabulary, in render order, grouped for a readable
 * `:root {}` block. `core: true` marks the brand-defining colour/type tokens
 * the user actually cares about — when one of those falls back we report it at
 * 'low' (a visible "we couldn't find your brand's X") rather than the quiet
 * 'fallback' used for structural A2 tokens (scale/spacing/radius/motion).
 */
export const CANONICAL_TOKENS = [
  // ── Surface ────────────────────────────────────────────────────────────
  { name: "--bg", group: "Surface", core: true, fallback: "#f8fafc" },
  { name: "--surface", group: "Surface", core: true, fallback: "#ffffff" },
  { name: "--surface-warm", group: "Surface", fallback: "#f1f5f9" },
  // ── Foreground ─────────────────────────────────────────────────────────
  { name: "--fg", group: "Foreground", core: true, fallback: "#111827" },
  { name: "--fg-2", group: "Foreground", fallback: "#374151" },
  { name: "--muted", group: "Foreground", core: true, fallback: "#6b7280" },
  { name: "--meta", group: "Foreground", fallback: "#9ca3af" },
  // ── Border ─────────────────────────────────────────────────────────────
  { name: "--border", group: "Border", core: true, fallback: "#d1d5db" },
  { name: "--border-soft", group: "Border", fallback: "#e5e7eb" },
  // ── Accent ─────────────────────────────────────────────────────────────
  { name: "--accent", group: "Accent", core: true, fallback: "#2563eb" },
  { name: "--accent-on", group: "Accent", fallback: "#ffffff" },
  { name: "--accent-hover", group: "Accent", fallback: "color-mix(in oklab, var(--accent), black 8%)" },
  { name: "--accent-active", group: "Accent", fallback: "color-mix(in oklab, var(--accent), black 14%)" },
  // ── Semantic ───────────────────────────────────────────────────────────
  { name: "--success", group: "Semantic", fallback: "#17a34a" },
  { name: "--warn", group: "Semantic", fallback: "#eab308" },
  { name: "--danger", group: "Semantic", fallback: "#dc2626" },
  // ── Typography ─────────────────────────────────────────────────────────
  { name: "--font-display", group: "Typography", core: true, fallback: DEFAULT_BODY_FONT },
  { name: "--font-body", group: "Typography", core: true, fallback: DEFAULT_BODY_FONT },
  { name: "--font-mono", group: "Typography", fallback: DEFAULT_MONO_FONT },
  // ── Type scale ─────────────────────────────────────────────────────────
  { name: "--text-xs", group: "Type scale", fallback: "0.75rem" },
  { name: "--text-sm", group: "Type scale", fallback: "0.875rem" },
  { name: "--text-base", group: "Type scale", fallback: "1rem" },
  { name: "--text-lg", group: "Type scale", fallback: "1.125rem" },
  { name: "--text-xl", group: "Type scale", fallback: "1.375rem" },
  { name: "--text-2xl", group: "Type scale", fallback: "1.75rem" },
  { name: "--text-3xl", group: "Type scale", fallback: "2.25rem" },
  { name: "--text-4xl", group: "Type scale", fallback: "3rem" },
  // ── Leading & tracking ─────────────────────────────────────────────────
  { name: "--leading-body", group: "Leading & tracking", fallback: "1.55" },
  { name: "--leading-tight", group: "Leading & tracking", fallback: "1.15" },
  { name: "--tracking-display", group: "Leading & tracking", fallback: "0" },
  // ── Radius ─────────────────────────────────────────────────────────────
  { name: "--radius-sm", group: "Radius", fallback: "6px" },
  { name: "--radius-md", group: "Radius", fallback: "10px" },
  { name: "--radius-lg", group: "Radius", fallback: "16px" },
  { name: "--radius-pill", group: "Radius", fallback: "9999px" },
  // ── Elevation ──────────────────────────────────────────────────────────
  { name: "--elev-flat", group: "Elevation", fallback: "none" },
  { name: "--elev-ring", group: "Elevation", fallback: "0 0 0 1px var(--border)" },
  { name: "--elev-raised", group: "Elevation", fallback: "0 1px 2px rgb(0 0 0 / 0.06), 0 8px 24px rgb(0 0 0 / 0.08)" },
  { name: "--focus-ring", group: "Elevation", fallback: "0 0 0 3px color-mix(in oklab, var(--accent), transparent 70%)" },
  // ── Motion ─────────────────────────────────────────────────────────────
  { name: "--motion-fast", group: "Motion", fallback: "120ms" },
  { name: "--motion-base", group: "Motion", fallback: "200ms" },
  { name: "--ease-standard", group: "Motion", fallback: "cubic-bezier(0.4, 0, 0.2, 1)" },
  // ── Layout ─────────────────────────────────────────────────────────────
  { name: "--section-y-desktop", group: "Layout", fallback: "96px" },
  { name: "--section-y-tablet", group: "Layout", fallback: "68px" },
  { name: "--section-y-phone", group: "Layout", fallback: "48px" },
  { name: "--container-max", group: "Layout", fallback: "1120px" },
  { name: "--container-gutter-desktop", group: "Layout", fallback: "32px" },
  { name: "--container-gutter-tablet", group: "Layout", fallback: "24px" },
  { name: "--container-gutter-phone", group: "Layout", fallback: "16px" },
];

/** name → spec, for O(1) lookup + in-schema reference checks. */
const TOKEN_BY_NAME = new Map(CANONICAL_TOKENS.map((t) => [t.name, t]));
const SCHEMA_NAMES = new Set(CANONICAL_TOKENS.map((t) => t.name));

/** name → fallback value (the neutral default applied when no source matches). */
export const DEFAULT_TOKENS = Object.fromEntries(CANONICAL_TOKENS.map((t) => [t.name, t.fallback]));

/**
 * Role hints — the deterministic heuristic that maps a brand's own token names
 * onto the canonical set. Each canonical token lists the source-name `needles`
 * to look for (e.g. `--accent` matches `primary` / `brand`) plus a value
 * `validator` so a colour role never binds to a font value. Ported verbatim
 * from OD's ROLE_HINTS.
 */
const ROLE_HINTS = {
  "--bg": { needles: ["background", "bg"], validator: isColorValue },
  "--surface": { needles: ["surface", "card", "popover", "panel"], validator: isColorValue },
  "--surface-warm": { needles: ["surface-warm", "secondary", "subtle"], validator: isColorValue },
  "--fg": { needles: ["foreground", "text", "fg"], validator: isColorValue },
  "--fg-2": { needles: ["text-secondary", "secondary-foreground", "secondary-fg", "fg-2"], validator: isColorValue },
  "--muted": { needles: ["muted", "placeholder", "subtext"], validator: isColorValue },
  "--meta": { needles: ["meta", "caption", "tertiary"], validator: isColorValue },
  "--border": { needles: ["border"], validator: isColorValue },
  "--border-soft": { needles: ["border-soft", "border-subtle", "separator"], validator: isColorValue },
  "--accent": { needles: ["accent", "primary", "brand"], validator: isColorValue },
  "--accent-on": { needles: ["accent-on", "primary-foreground", "accent-foreground", "on-primary"], validator: isColorValue },
  "--success": { needles: ["success", "positive"], validator: isColorValue },
  "--warn": { needles: ["warning", "warn"], validator: isColorValue },
  "--danger": { needles: ["danger", "error", "destructive"], validator: isColorValue },
  "--font-display": { needles: ["font-display", "font-heading", "font-title", "font-sans", "font-family"], validator: isFontValue },
  "--font-body": { needles: ["font-body", "font-sans", "font-family", "font"], validator: isFontValue },
  "--font-mono": { needles: ["font-mono", "font-code", "font-monospace"], validator: isFontValue },
  "--radius-sm": { needles: ["radius-sm", "radius-small"], validator: isLengthLike },
  "--radius-md": { needles: ["radius-md", "radius-card", "radius"], validator: isLengthLike },
  "--radius-lg": { needles: ["radius-lg", "radius-xl", "radius-panel"], validator: isLengthLike },
  "--radius-pill": { needles: ["radius-pill", "radius-full"], validator: isLengthLike },
  "--elev-flat": { needles: ["elev-flat", "shadow-none"], validator: isShadowValue },
  "--elev-ring": { needles: ["elev-ring", "ring"], validator: isShadowValue },
  "--elev-raised": { needles: ["elev-raised", "shadow", "elevation"], validator: isShadowValue },
  "--focus-ring": { needles: ["focus-ring", "focus"], validator: isShadowValue },
  "--motion-fast": { needles: ["motion-fast", "duration-fast"], validator: isDurationValue },
  "--motion-base": { needles: ["motion-base", "duration-base", "duration"], validator: isDurationValue },
  "--ease-standard": { needles: ["ease-standard", "ease", "easing"], validator: isEasingValue },
  "--container-max": { needles: ["container-max", "container"], validator: isLengthLike },
  "--container-gutter-desktop": { needles: ["container-gutter-desktop", "gutter-desktop"], validator: isLengthLike },
  "--container-gutter-tablet": { needles: ["container-gutter-tablet", "gutter-tablet"], validator: isLengthLike },
  "--container-gutter-phone": { needles: ["container-gutter-phone", "gutter-phone"], validator: isLengthLike },
};

/**
 * Bind a brand's source tokens onto the canonical contract.
 * @param {Array<{name:string,value:string,source?:string,line?:number}>} sourceTokens
 * @returns {{ bindings: Array<object>, tokens: Record<string,string>, report: object }}
 */
export function bindTokens(sourceTokens = []) {
  const cleaned = (Array.isArray(sourceTokens) ? sourceTokens : [])
    .filter((t) => t && typeof t.name === "string" && typeof t.value === "string")
    .map((t) => ({ ...t, name: t.name.trim(), value: t.value.trim() }))
    .filter((t) => t.name && t.value);

  const bindings = CANONICAL_TOKENS.map((spec) => bindOne(spec, cleaned));
  const tokens = Object.fromEntries(bindings.map((b) => [b.name, b.value]));
  return { bindings, tokens, report: buildReport(bindings) };
}

/** Bind a single canonical token: exact → heuristic → fallback. */
function bindOne(spec, sourceTokens) {
  const hint = ROLE_HINTS[spec.name];

  // 1. Exact source token of the same canonical name. When the canonical token
  //    has a role validator, the exact match must ALSO be the right TYPE — a
  //    source `--accent: 0.5rem` shares the name but is not a colour, so it must
  //    fall through to the heuristic/fallback rather than bind high-confidence
  //    wrong. Tokens with no hint (type scale, leading, …) keep loose matching.
  const exact = sourceTokens.find(
    (t) =>
      t.name === spec.name &&
      valueIsUsable(t.value) &&
      (hint?.validator ? hint.validator(t.value) : true),
  );
  if (exact) {
    return mk(spec, exact.value, "high", `Exact source token ${exact.name}.`, exact.name);
  }

  // 2. Role/needle heuristic.
  if (hint) {
    const candidate = bestCandidate(sourceTokens, hint);
    if (candidate) {
      return mk(spec, candidate.value, "medium", `Mapped ${candidate.name} by role heuristic.`, candidate.name);
    }
  }

  // 3. Canonical fallback. 'low' for the brand-defining (core) tokens so the
  //    report flags "we used a neutral default for your brand colour/type";
  //    'fallback' for structural tokens nobody hand-picks.
  const confidence = spec.core ? "low" : "fallback";
  const reason = spec.core
    ? "No source-backed value — neutral importer default."
    : "Structural token — schema default.";
  return mk(spec, spec.fallback, confidence, reason, undefined);
}

/** Highest-scoring source token whose value passes the role validator. */
function bestCandidate(tokens, hint) {
  const validator = hint.validator || (() => true);
  return tokens
    .map((token) => ({ token, score: scoreTokenName(token.name, hint.needles) }))
    .filter(({ token, score }) => score > 0 && validator(token.value) && valueIsUsable(token.value))
    .sort((a, b) => b.score - a.score || a.token.name.localeCompare(b.token.name))[0]?.token;
}

/** Name-match score: exact 100, `-needle` suffix 80, substring 40. */
function scoreTokenName(name, needles) {
  const normalized = String(name).toLowerCase().replace(/^--/, "");
  let best = 0;
  for (const needle of needles) {
    const n = needle.toLowerCase().replace(/^--/, "");
    if (normalized === n) best = Math.max(best, 100);
    else if (normalized.endsWith(`-${n}`)) best = Math.max(best, 80);
    else if (normalized.includes(n)) best = Math.max(best, 40);
  }
  return best;
}

function mk(spec, value, confidence, reason, sourceName) {
  return { name: spec.name, group: spec.group, core: !!spec.core, value, confidence, reason, sourceName };
}

/** A value is usable if every `var(--x)` it references is itself in-schema. */
function valueIsUsable(value) {
  return extractVarReferences(value).every((ref) => SCHEMA_NAMES.has(ref));
}

function extractVarReferences(value) {
  return [...String(value).matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)].map((m) => m[1]).filter(Boolean);
}

/** Lightweight evidence summary (how much of the brand we actually captured). */
function buildReport(bindings) {
  const sourceBacked = bindings.filter((b) => b.confidence === "high" || b.confidence === "medium").length;
  const coreBindings = bindings.filter((b) => b.core);
  const coreSourceBacked = coreBindings.filter((b) => b.confidence === "high" || b.confidence === "medium").length;
  const fallback = bindings.filter((b) => b.confidence === "low" || b.confidence === "fallback").length;
  // Weighted toward the brand-defining core tokens (colours + fonts).
  const coreCoverage = coreBindings.length === 0 ? 1 : coreSourceBacked / coreBindings.length;
  const overall = bindings.length === 0 ? 1 : sourceBacked / bindings.length;
  const score = Math.round((coreCoverage * 0.75 + overall * 0.25) * 100);
  const grade = score >= 80 ? "excellent" : score >= 55 ? "usable" : score >= 30 ? "needs-review" : "thin";
  return {
    totalTokens: bindings.length,
    sourceBackedTokens: sourceBacked,
    coreTokens: coreBindings.length,
    coreSourceBacked,
    fallbackTokens: fallback,
    score,
    grade,
  };
}

/**
 * Render the bound tokens as a grouped, commented `:root {}` block — the format
 * the existing bundled tokens.css use and that `inject.mjs` pastes verbatim into
 * artifacts. The header note carries provenance.
 * @param {Array<object>} bindings  output of bindTokens().bindings
 * @param {{ name?: string, sourceLabel?: string }} [opts]
 */
export function renderTokensCss(bindings, { name, sourceLabel } = {}) {
  const title = name ? `tokens.css — ${name}` : "tokens.css";
  const lines = [
    "/* ───────────────────────────────────────────────────────────────────",
    ` * ${title}`,
    " *",
    " * Binding token contract (the canonical Orion :root vocabulary).",
    sourceLabel ? ` * Imported from: ${sourceLabel}` : " * Generated by the Orion brand importer.",
    " * Paste this :root block verbatim into the artifact's first <style>.",
    " * ─────────────────────────────────────────────────────────────────── */",
    "",
    ":root {",
  ];
  let currentGroup = null;
  for (const b of bindings) {
    if (b.group !== currentGroup) {
      if (currentGroup !== null) lines.push("");
      lines.push(`  /* ${b.group} */`);
      currentGroup = b.group;
    }
    lines.push(`  ${b.name}: ${b.value};`);
  }
  lines.push("}", "");
  return lines.join("\n");
}

// ── Value validators (ported verbatim from OD) ──────────────────────────────

export function isColorValue(value) {
  return /^(#(?:[0-9a-f]{3,8})|rgb[a]?\(|hsl[a]?\(|oklch\(|oklab\(|color-mix\(|var\()/i.test(String(value).trim());
}

export function isFontValue(value) {
  const v = String(value).trim();
  return /[A-Za-z]/.test(v) && v.length <= 180;
}

export function isLengthLike(value) {
  return /^(?:\d+(?:\.\d+)?(?:px|rem|em|ch|vw|vh|%)|clamp\(|calc\(|var\()/i.test(String(value).trim());
}

export function isDurationValue(value) {
  return /^(?:\d+(?:\.\d+)?m?s|var\()/i.test(String(value).trim());
}

export function isEasingValue(value) {
  return /^(?:cubic-bezier\(|linear|ease(?:-in|-out|-in-out)?|var\()/i.test(String(value).trim());
}

export function isShadowValue(value) {
  const trimmed = String(value).trim();
  return trimmed === "none" || /^(?:\d|0\s|var\(|color-mix\()/i.test(trimmed) || trimmed.includes(" ");
}

// ── Structural self-check (token-contract validator) ────────────────────────

/** canonical token name → its role validator (only names that have a hint). */
const ROLE_VALIDATOR_BY_NAME = Object.fromEntries(
  Object.entries(ROLE_HINTS).map(([name, hint]) => [name, hint.validator]),
);

/** Human label for the kind a role validator enforces (for messages). */
function roleKind(name) {
  const v = ROLE_VALIDATOR_BY_NAME[name];
  if (v === isColorValue) return "color";
  if (v === isFontValue) return "font";
  if (v === isLengthLike) return "length";
  if (v === isDurationValue) return "duration";
  if (v === isEasingValue) return "easing";
  if (v === isShadowValue) return "shadow";
  return "valid";
}

/**
 * Structural self-check on a bound or hand-authored token set. Catches the
 * problems that make a tokens.css render wrong in artifacts — a token typed
 * incorrectly (e.g. `--accent: 0.5rem`, which the exact-match binding path does
 * NOT type-check), a `var()` reference to an undeclared token, a missing core
 * token, or an unrecognized extra that artifacts will silently ignore.
 *
 * AI-WITH-YOU: this only reports. Callers surface the issues; they never block
 * the import or rewrite the user's tokens.
 *
 * @param {Record<string,string>} tokens  name → value
 * @returns {{ ok:boolean, errorCount:number, warnCount:number,
 *   issues:Array<{severity:'error'|'warn', token:string, message:string, fix:string}> }}
 */
export function validateTokens(tokens) {
  const rec = tokens && typeof tokens === "object" ? tokens : {};
  const names = Object.keys(rec);
  const issues = [];

  // 1. Type validation for every token that has a known role validator.
  for (const [name, validator] of Object.entries(ROLE_VALIDATOR_BY_NAME)) {
    const raw = rec[name];
    if (raw == null || String(raw).trim() === "") continue;
    // A var() indirection is resolved at render — accept it here.
    if (/^var\(/i.test(String(raw).trim())) continue;
    if (!validator(raw)) {
      const kind = roleKind(name);
      issues.push({
        severity: "error",
        token: name,
        message: `${name} = "${String(raw).slice(0, 40)}" is not a valid ${kind} value.`,
        fix: `Set ${name} to a ${kind} value (it shapes every artifact).`,
      });
    }
  }

  // 2. var() references to tokens that aren't declared (schema or local).
  for (const name of names) {
    for (const ref of extractVarReferences(rec[name])) {
      if (!SCHEMA_NAMES.has(ref) && !(ref in rec)) {
        issues.push({
          severity: "error",
          token: name,
          message: `${name} references ${ref}, which is not a declared token.`,
          fix: `Declare ${ref}, or point ${name} at a schema token.`,
        });
      }
    }
  }

  // 3. Missing schema tokens (core = error, structural = warn).
  for (const spec of CANONICAL_TOKENS) {
    if (!(spec.name in rec)) {
      issues.push({
        severity: spec.core ? "error" : "warn",
        token: spec.name,
        message: `${spec.name} is not declared — artifacts fall back to a neutral default.`,
        fix: `Add ${spec.name} to :root.`,
      });
    }
  }

  // 4. Unrecognized extras (artifacts won't use them).
  for (const name of names) {
    if (!SCHEMA_NAMES.has(name)) {
      issues.push({
        severity: "warn",
        token: name,
        message: `${name} is not a recognized Orion token; generated artifacts won't use it.`,
        fix: `Rename it to a schema token or drop it.`,
      });
    }
  }

  const errorCount = issues.filter((i) => i.severity === "error").length;
  return { ok: errorCount === 0, errorCount, warnCount: issues.length - errorCount, issues };
}

/**
 * Parse a `:root`-style tokens.css blob into a name→value record (first
 * occurrence wins, mirroring the CSS extractor) and self-check it. Use when
 * validating a hand-authored / edited tokens.css file.
 * @param {string} cssText
 */
export function validateTokensCss(cssText) {
  const rec = {};
  for (const m of String(cssText || "").matchAll(/(--[A-Za-z0-9_-]+)\s*:\s*([^;}]+)\s*[;}]/g)) {
    const name = m[1].trim();
    if (!(name in rec)) rec[name] = m[2].trim();
  }
  return validateTokens(rec);
}
