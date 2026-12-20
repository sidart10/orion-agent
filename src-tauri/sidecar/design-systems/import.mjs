/**
 * Brand importer orchestrator — assembles a complete Orion design-system folder
 * (`DESIGN.md` + `tokens.css` + `manifest.json` + `USAGE.md`) from a brand's
 * extracted source tokens, and writes it to the vault.
 *
 * Flow: source CSS → extract-css.mjs → bindTokens (token-contract.mjs) →
 * render the four files here → write to `<vault>/.orion/design-systems/<slug>/`.
 * The folder is then live (vault-over-bundle) — it appears in the Settings
 * picker and `inject.mjs` injects its tokens into every generated artifact.
 *
 * The render* generators are PURE (no fs) and exported so the bundled
 * "directions" generator (scripts/generate-bundled-directions.mjs) reuses the
 * exact same output shape — an imported brand and a built-in direction are
 * byte-structurally identical, only their provenance differs.
 */
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { userDesignSystemsDirFor } from "../lib/paths.mjs";
import { bindTokens, renderTokensCss } from "./token-contract.mjs";

const SCHEMA_VERSION = "od-design-system-project/v1";

/** kebab-case slug from a free-text name (ascii-alnum + dashes). */
export function slugify(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "imported-brand";
}

/** The `tokensCss` value for a single canonical token (for prose tables). */
function val(bindings, name) {
  return bindings.find((b) => b.name === name)?.value || "";
}

/**
 * DESIGN.md — the authoritative prose `inject.mjs` treats as the brand
 * contract. Honest about provenance (which tokens were extracted vs defaulted)
 * so the user can see + refine — the AI-WITH-YOU seam.
 */
export function renderDesignMd({ name, bindings, report, sourceLabel } = {}) {
  const title = name || "Imported Brand";
  const colorRows = bindings
    .filter((b) => b.group === "Surface" || b.group === "Foreground" || b.group === "Border" || b.group === "Accent" || b.group === "Semantic")
    .map((b) => `| \`${b.name}\` | \`${b.value}\` | ${b.confidence === "high" || b.confidence === "medium" ? `extracted (${b.sourceName || "source"})` : "default"} |`)
    .join("\n");
  const display = val(bindings, "--font-display");
  const body = val(bindings, "--font-body");
  const mono = val(bindings, "--font-mono");
  const defaultedCore = bindings.filter((b) => b.core && (b.confidence === "low" || b.confidence === "fallback")).map((b) => b.name);

  return `# ${title}

> Imported design system${sourceLabel ? ` — derived from \`${sourceLabel}\`` : ""}.
> Token capture: **${report.grade}** (${report.coreSourceBacked}/${report.coreTokens} brand-defining tokens extracted, score ${report.score}).

Treat this file as authoritative for colour, typography, and component rules.
Do not invent tokens outside the palette below — \`tokens.css\` is the binding
contract; paste its \`:root\` block into every artifact before writing layout.

## 1. Visual identity

- **Canvas** \`var(--bg)\` (\`${val(bindings, "--bg")}\`) — never pure white unless the brand says so.
- **Surface** \`var(--surface)\` (\`${val(bindings, "--surface")}\`) for cards / elevated panels.
- **Ink** \`var(--fg)\` (\`${val(bindings, "--fg")}\`); secondary \`var(--muted)\` (\`${val(bindings, "--muted")}\`).
- **Accent** \`var(--accent)\` (\`${val(bindings, "--accent")}\`) — the single high-signal brand colour. Use it sparingly: primary actions, links, one focal element. Never flood a layout with it.

## 2. Colour tokens

| Token | Value | Provenance |
|---|---|---|
${colorRows}

## 3. Typography

- **Display / headings:** \`${display}\`
- **Body / UI:** \`${body}\`
- **Mono / code:** \`${mono}\`

Headings use the display stack; body copy uses the body stack. Keep numerals
tabular where data density matters (\`font-variant-numeric: tabular-nums\`).

## 4. Rules

- Use \`var(--*)\` references everywhere; never write raw hex outside the copied \`:root\` block.
- Borders + whitespace carry structure before shadows do; reach for \`var(--elev-*)\` only for genuinely floating surfaces.
- Respect the type scale (\`--text-xs\`…\`--text-4xl\`) and spacing rhythm (\`--section-y-*\`, \`--container-*\`).
${defaultedCore.length ? `\n## 5. Refine me\n\nThese brand-defining tokens fell back to neutral defaults (no source match) — set them by hand if you know the brand's real values: ${defaultedCore.map((n) => `\`${n}\``).join(", ")}.\n` : ""}`;
}

/** USAGE.md — the short read-order / do-avoid contract. */
export function renderUsageMd({ name } = {}) {
  const title = name || "Imported Brand";
  return `# ${title} Usage

Design-system package guide.

## Read order

1. Read this file for the package contract.
2. Read \`DESIGN.md\` for visual intent and constraints.
3. Paste \`tokens.css\` into the first artifact \`<style>\` block before writing component CSS.

## Do

- Preserve the canonical token names exactly so cross-brand switching stays reliable.
- Use \`var(--accent)\` for primary actions, links, and one clear focal element.
- Keep raw colour values out of component CSS — reference tokens only.

## Avoid

- Raw hex outside the copied \`:root\` block.
- Redefining or overriding token values independently of \`tokens.css\`.
- Over-using the accent — at most one or two visible uses per view.
`;
}

/** manifest.json — id/name/category + provenance the loader & picker read. */
export function buildManifest({ slug, name, category, description, source, importedAt } = {}) {
  return {
    schemaVersion: SCHEMA_VERSION,
    id: slug,
    name: name || slug,
    category: category || "Imported",
    description: description || `Imported design system${source?.origin ? ` from ${source.origin}` : ""}.`,
    source: source || { type: "imported" },
    files: { design: "DESIGN.md", tokens: "tokens.css" },
    usage: "USAGE.md",
    importMode: "imported",
    importedAt: importedAt || null,
    craft: { applies: [], suggested: ["color", "anti-ai-slop"], exemptions: [] },
  };
}

/**
 * Build the four design-system files from already-extracted source tokens.
 * PURE — returns the file contents; does not write. Used by both the importer
 * and the bundled-directions generator.
 * @returns {{ files: Record<string,string>, bindings: Array, report: object, manifest: object }}
 */
export function buildDesignSystemFiles({ slug, name, category, sourceTokens, source, importedAt } = {}) {
  const { bindings, report } = bindTokens(sourceTokens || []);
  const sourceLabel = source?.origin || source?.path || source?.url || null;
  const tokensCss = renderTokensCss(bindings, { name, sourceLabel });
  const designMd = renderDesignMd({ name, bindings, report, sourceLabel });
  const usageMd = renderUsageMd({ name });
  const manifest = buildManifest({ slug, name, category, source, importedAt, description:
    `Imported design system${sourceLabel ? ` derived from ${sourceLabel}` : ""}.` });
  return {
    files: {
      "DESIGN.md": designMd,
      "tokens.css": tokensCss,
      "USAGE.md": usageMd,
      "manifest.json": JSON.stringify(manifest, null, 2) + "\n",
    },
    bindings,
    report,
    manifest,
  };
}

/** Write a {filename: content} map into `dir` (creates dir). */
export function writeDesignSystemFolder(dir, files) {
  mkdirSync(dir, { recursive: true });
  const written = [];
  for (const [filename, content] of Object.entries(files)) {
    writeFileSync(join(dir, filename), content, "utf8");
    written.push(filename);
  }
  return written;
}

/**
 * Import a brand into the vault as a live design system.
 * @param {{ slug?:string, name?:string, category?:string,
 *           sourceTokens:Array, source?:object, vaultRoot:string,
 *           outDir?:string, importedAt?:string }} opts
 * @returns {{ dir, slug, written:string[], report, bindings }}
 */
export function importDesignSystem(opts = {}) {
  const name = opts.name || "Imported Brand";
  const slug = opts.slug ? slugify(opts.slug) : slugify(name);
  const importedAt = opts.importedAt || new Date().toISOString();
  const built = buildDesignSystemFiles({
    slug,
    name,
    category: opts.category,
    sourceTokens: opts.sourceTokens,
    source: opts.source,
    importedAt,
  });
  const dir = opts.outDir
    ? opts.outDir
    : join(userDesignSystemsDirFor(requireVault(opts.vaultRoot)), slug);
  const written = writeDesignSystemFolder(dir, built.files);
  return { dir, slug, written, report: built.report, bindings: built.bindings };
}

function requireVault(vaultRoot) {
  if (!vaultRoot || typeof vaultRoot !== "string") {
    throw new Error("importDesignSystem: vaultRoot is required (no active vault). Pass outDir to override.");
  }
  return vaultRoot;
}
