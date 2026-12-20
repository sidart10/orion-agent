#!/usr/bin/env node
/**
 * design-primitives-lint.mjs
 *
 * Token-cleanliness gate for the React primitives: every *.tsx file under
 * src/components/ui, subdirectories included.
 *
 * Why this exists: `npm run design:lint` checks only docs/design/orion.design.md,
 * so it proves nothing about the React primitives. This script is the step of
 * `npm run design:check` that does: it walks the primitives, flags violations,
 * and exits non-zero when it finds one that BASELINE does not list.
 *
 * Three rule families (mirrors docs/design/reference/orion-design-tokens.md):
 *   1. RAW Tailwind colors — text-/bg-/border-/ring-/from-/to-/via-/outline-/divide-
 *      followed by a banned palette family (gray/red/blue/green/amber/zinc/emerald/
 *      yellow/slate/neutral/...) OR bare text-white / bg-white.
 *   2. `dark:` variants — Orion tokens auto-adapt; dark: fights the token system.
 *   3. Undefined orion-* token usage — an orion-* utility whose token name is not
 *      registered in src/app/globals.css @theme (--color-orion-* / --text-orion-* / ...).
 *
 * Arbitrary values such as text-[#1A1A1A] (the text-on-gold colour in DESIGN.md)
 * match none of the three rules and are not flagged.
 *
 * Usage:  node scripts/design-primitives-lint.mjs
 *         npm run design:primitives-lint
 * Exit:   0 = clean, 1 = violations found (this non-zero exit is the gate).
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const UI_DIR = `${REPO_ROOT}/src/components/ui`;
const APP_GLOBALS = `${REPO_ROOT}/src/app/globals.css`;
const REPORT_JSON = '/tmp/primitives-lint-report.json';
const REPORT_MD = '/tmp/primitives-lint-report.md';

// ── Rule 1: banned raw Tailwind color families ──────────────────────────────
// Matches a Tailwind color utility prefix + a banned family + numeric shade.
// e.g. text-gray-500, bg-red-100, border-blue-600, ring-emerald-500.
const COLOR_PREFIX = '(?:text|bg|border|ring|from|to|via|outline|divide|fill|stroke|placeholder|caret|accent|shadow)';
const BANNED_FAMILY = '(?:gray|red|blue|green|amber|zinc|emerald|yellow|slate|neutral|stone|orange|lime|teal|cyan|sky|indigo|violet|purple|fuchsia|pink|rose)';
const RAW_COLOR_RE = new RegExp(
  `\\b${COLOR_PREFIX}-${BANNED_FAMILY}-[0-9]{1,3}\\b`,
  'g',
);
// bare white/black as a color value (text-white, bg-white, border-black, ...)
const BARE_WHITE_BLACK_RE = new RegExp(
  `\\b${COLOR_PREFIX}-(?:white|black)\\b`,
  'g',
);

// ── Rule 2: dark: variant ───────────────────────────────────────────────────
// Only match `dark:` used as a Tailwind variant prefix (followed by a utility
// token like dark:bg-... / dark:hover:...). A JS object key `dark: ".dark"`
// (e.g. chart.tsx THEMES map) is NOT a Tailwind variant and is excluded by
// requiring a non-space utility char immediately after the colon.
const DARK_VARIANT_RE = /\bdark:(?=[a-z[])/g;

// ── Rule 3: orion-* utility usage (to validate against the @theme allowlist) ─
// Captures the token name after the utility prefix, e.g. text-orion-fg-muted -> fg-muted.
const ORION_UTIL_RE = new RegExp(
  `\\b${COLOR_PREFIX}-orion-([a-z0-9-]+?)(?:\\/[0-9.]+)?(?=[\\s'"\`\\]})]|$)`,
  'g',
);

// Arbitrary values named as allowed. No rule below reads this set.
const ALLOWED_ARBITRARY = new Set(['#1A1A1A', '#1a1a1a']);

// ── Baseline: known violations that do not fail the gate ────────────────────
// Each entry is keyed by `relPath::type::value` and suppresses every match of
// that type and value in that file. Any violation without an entry still fails.
// To pay down the debt, fix the file then delete its entry.
const BASELINE = new Set([
  // calendar.tsx — shadcn day-cell hover variant (dark:hover:text-accent-foreground)
  'src/components/ui/calendar.tsx::dark-variant::dark:',
  // dialog.tsx — shadcn overlay scrim (bg-black/80)
  'src/components/ui/dialog.tsx::bare-white-black::bg-black',
  // toggle-switch.tsx — knob fill (bg-white)
  'src/components/ui/toggle-switch.tsx::bare-white-black::bg-white',
]);

/** Build the orion token allowlist from src/app/globals.css @theme. */
function buildAllowlist() {
  const css = readFileSync(APP_GLOBALS, 'utf8');
  const allow = new Set();
  // --color-orion-NAME / --text-orion-NAME / --spacing-orion-NAME /
  // --radius-orion-NAME / --font-orion-NAME
  const RE = /--(?:color|text|spacing|radius|font)-orion-([a-z0-9-]+)\s*:/g;
  let m;
  while ((m = RE.exec(css)) !== null) {
    allow.add(m[1]);
  }
  return allow;
}

/** Recursively collect every *.tsx file under dir, *.stories.tsx files included. */
function collectTsx(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectTsx(full));
    else if (entry.name.endsWith('.tsx')) out.push(full);
  }
  return out;
}

const allowlist = buildAllowlist();
const files = collectTsx(UI_DIR);

let totalErrors = 0;
const fileReports = [];

for (const file of files) {
  const content = readFileSync(file, 'utf8');
  const lines = content.split('\n');
  const relPath = file.replace(REPO_ROOT + '/', '');
  const fileErrors = [];

  // Records a violation unless BASELINE lists it.
  const record = (lineNo, type, value) => {
    const key = `${relPath}::${type}::${value}`;
    if (BASELINE.has(key)) return; // baselined, not counted
    fileErrors.push({ line: lineNo, type, value });
    totalErrors++;
  };

  lines.forEach((line, idx) => {
    const lineNo = idx + 1;

    // Rule 1a: raw Tailwind color families
    for (const match of line.match(RAW_COLOR_RE) || []) {
      record(lineNo, 'raw-tailwind-color', match);
    }
    // Rule 1b: bare white/black color utilities
    for (const match of line.match(BARE_WHITE_BLACK_RE) || []) {
      record(lineNo, 'bare-white-black', match);
    }
    // Rule 2: dark: variants
    for (const match of line.match(DARK_VARIANT_RE) || []) {
      record(lineNo, 'dark-variant', match);
    }
    // Rule 3: undefined orion-* token usage
    let m;
    ORION_UTIL_RE.lastIndex = 0;
    while ((m = ORION_UTIL_RE.exec(line)) !== null) {
      const token = m[1];
      if (!allowlist.has(token)) {
        record(lineNo, 'undefined-orion-token', m[0].trim());
      }
    }
  });

  if (fileErrors.length > 0) {
    fileReports.push({ file: relPath, errors: fileErrors });
  }
}

// ── Report ──────────────────────────────────────────────────────────────────
console.log('\n=== Primitives Token Lint (src/components/ui) ===\n');
console.log(`Allowlist tokens: ${allowlist.size}  |  Files scanned: ${files.length}\n`);

if (fileReports.length === 0) {
  console.log('✓ All primitives are token-clean (0 violations).');
} else {
  for (const report of fileReports) {
    console.log(`\n${report.file}`);
    for (const err of report.errors) {
      console.log(`  L${err.line}: ${err.type} → ${err.value}`);
    }
  }
}
console.log(`\nTotal: ${totalErrors} violation(s)\n`);

// Persist machine + human reports.
try {
  const json = {
    scanned: files.length,
    allowlistSize: allowlist.size,
    totalErrors,
    files: fileReports,
  };
  const { writeFileSync } = await import('node:fs');
  writeFileSync(REPORT_JSON, JSON.stringify(json, null, 2));
  const md = [
    '# Primitives Token Lint Report',
    '',
    `- Files scanned: ${files.length}`,
    `- Allowlist tokens: ${allowlist.size}`,
    `- Total violations: ${totalErrors}`,
    '',
    ...(fileReports.length === 0
      ? ['All primitives token-clean.']
      : fileReports.flatMap((r) => [
          `## ${r.file}`,
          ...r.errors.map((e) => `- L${e.line}: \`${e.type}\` → \`${e.value}\``),
          '',
        ])),
  ].join('\n');
  writeFileSync(REPORT_MD, md);
} catch {
  // Report-writing is best-effort; the exit code below is the real gate.
}

// The non-zero exit is what makes the gate REAL.
process.exit(totalErrors > 0 ? 1 : 0);
