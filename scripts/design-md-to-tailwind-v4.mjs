#!/usr/bin/env node
/**
 * design-md-to-tailwind-v4.mjs
 *
 * Reads docs/design/orion.design.md → emits a Tailwind v4 @theme {} CSS block.
 *
 * Why this exists: @google/design.md exports Tailwind v3 JS theme.extend, but Orion uses
 * Tailwind v4 which expects @theme {} declarations in CSS. This adapter bridges the gap.
 *
 * The output is a comparison artifact. Nothing imports it: the shipped @theme block in
 * src/app/globals.css is maintained by hand, and the token contract mirrors that CSS.
 *
 * Usage:
 *   node scripts/design-md-to-tailwind-v4.mjs              # → /tmp/orion-theme-v4.css
 *   node scripts/design-md-to-tailwind-v4.mjs <output>     # → <output>
 *
 * Naming it emits:
 *   colors        → --color-orion-{name}    (same prefix as the src/app/globals.css @theme block)
 *   font sizes    → --text-orion-{name}     (same prefix as the @theme block)
 *   spacing       → --spacing-orion-{name}  (the @theme block uses --spacing-{name}, no orion- prefix)
 *   radii         → --radius-orion-{name}   (the @theme block sets --radius-none..-3xl to 0;
 *                                            rounding comes from carve-out classes in
 *                                            design-system/styles/globals.css)
 *   font family   → --font-{name}           → no orion- prefix (Tailwind base utility)
 */

import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const SOURCE = `${REPO_ROOT}/docs/design/orion.design.md`;
const OUTPUT = process.argv[2] || '/tmp/orion-theme-v4.css';
const DESIGN_MD_VERSION = '0.1.1';

// ── Get v3 theme extend from design.md CLI ────────────────────────
let v3;
try {
  const stdout = execSync(
    `npx -y @google/design.md@${DESIGN_MD_VERSION} export --format tailwind ${SOURCE}`,
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }
  );
  v3 = JSON.parse(stdout);
} catch (err) {
  console.error('Failed to invoke @google/design.md export:', err.message);
  process.exit(1);
}

const ext = v3.theme?.extend;
if (!ext) {
  console.error('Unexpected output from design.md export:', JSON.stringify(v3, null, 2).slice(0, 200));
  process.exit(1);
}

// ── Patch: design.md's tailwind exporter drops unitless lineHeights ──
// We extract them directly from the source YAML to fill the gap.
// State-machine parser: tracks current role context within typography section.
// The role regex below only matches names that start with a letter, so a role such as
// `2xs-lg` gets no fallback and its unitless lineHeight is not emitted.
const sourceText = readFileSync(SOURCE, 'utf8');
const lineHeightByRole = {};
{
  const fmMatch = sourceText.match(/^---\n([\s\S]*?)\n---/);
  if (fmMatch) {
    const lines = fmMatch[1].split('\n');
    let inTypography = false;
    let currentRole = null;
    for (const line of lines) {
      // Top-level key resets context
      if (/^[a-z][a-z0-9-]*:\s*$/.test(line)) {
        inTypography = line.startsWith('typography:');
        currentRole = null;
        continue;
      }
      if (!inTypography) continue;
      // Skip comments and blank lines
      if (/^\s*(#.*)?$/.test(line)) continue;
      // 2-space indent role start: "  display:"
      const roleMatch = line.match(/^  ([a-z][a-z0-9-]+):\s*$/);
      if (roleMatch) {
        currentRole = roleMatch[1];
        continue;
      }
      // 4-space indent property line
      if (currentRole) {
        const lhMatch = line.match(/^    lineHeight:\s*(\S+)/);
        if (lhMatch) lineHeightByRole[currentRole] = lhMatch[1];
      }
    }
  }
}

// ── Transform v3 → v4 @theme {} ───────────────────────────────────
const out = [];

out.push('/* AUTO-GENERATED — do not edit by hand. */');
out.push('/* Source: docs/design/orion.design.md */');
out.push(`/* Generated: ${new Date().toISOString()} */`);
out.push('/* Regenerate: npm run design:export:v4 */');
out.push('@theme {');

// Colors
if (ext.colors) {
  out.push('  /* Colors */');
  for (const [name, value] of Object.entries(ext.colors)) {
    out.push(`  --color-orion-${name}: ${value};`);
  }
  out.push('');
}

// Font families (Tailwind v4 expects --font-X without prefix)
if (ext.fontFamily) {
  const families = new Set();
  for (const fams of Object.values(ext.fontFamily)) {
    if (Array.isArray(fams)) fams.forEach((f) => families.add(f));
  }
  if (families.size > 0) {
    out.push('  /* Font families */');
    for (const fam of families) {
      const slug = fam.toLowerCase().replace(/\s+/g, '-');
      // The contract lists only Inter, so the 'Cardo' branch never runs.
      const fallback =
        fam === 'Cardo'
          ? '"Cardo", Georgia, serif'
          : fam === 'Inter'
          ? '"Inter", system-ui, -apple-system, sans-serif'
          : `"${fam}"`;
      out.push(`  --font-${slug}: ${fallback};`);
    }
    out.push('');
  }
}

// Font sizes (with paired line-height, letter-spacing, font-weight)
if (ext.fontSize) {
  out.push('  /* Typography scales (paired with line-height, letter-spacing, weight) */');
  for (const [name, val] of Object.entries(ext.fontSize)) {
    // val is [size, { lineHeight?, letterSpacing?, fontWeight? }]
    if (Array.isArray(val)) {
      const [size, meta = {}] = val;
      out.push(`  --text-orion-${name}: ${size};`);
      // line-height: prefer meta (dimensional), fallback to source-side YAML extraction (unitless)
      const lh = meta.lineHeight || lineHeightByRole[name];
      if (lh) out.push(`  --text-orion-${name}--line-height: ${lh};`);
      if (meta.letterSpacing) out.push(`  --text-orion-${name}--letter-spacing: ${meta.letterSpacing};`);
      if (meta.fontWeight) out.push(`  --text-orion-${name}--font-weight: ${meta.fontWeight};`);
    } else {
      out.push(`  --text-orion-${name}: ${val};`);
    }
  }
  out.push('');
}

// Border radius
if (ext.borderRadius) {
  out.push('  /* Border radii (asymmetry rule: 0 / 6-12 / 100 / 50%) */');
  for (const [name, value] of Object.entries(ext.borderRadius)) {
    out.push(`  --radius-orion-${name}: ${value};`);
  }
  out.push('');
}

// Spacing
if (ext.spacing) {
  out.push('  /* Spacing scale (S2 — data-aligned) + semantic tokens */');
  for (const [name, value] of Object.entries(ext.spacing)) {
    out.push(`  --spacing-orion-${name}: ${value};`);
  }
}

out.push('}');
out.push('');

const cssContent = out.join('\n');
writeFileSync(OUTPUT, cssContent);

console.log(`Written: ${OUTPUT}`);
console.log(`Lines:   ${cssContent.split('\n').length}`);
console.log(`Size:    ${(cssContent.length / 1024).toFixed(1)} KB`);
