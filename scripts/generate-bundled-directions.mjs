#!/usr/bin/env node
/**
 * Generate the 5 bundled "direction" design systems — the no-brand-needed
 * starting points (Open Design's "5 schools", apps/daemon/src/prompts/directions.ts).
 *
 * These are the alternative to the brand importer: when the user has no brand to
 * match, they pick a direction and get a complete, distinctive design system
 * (real OKLch palette + font stacks + posture rules) that immediately shapes
 * generated artifacts. Each is written to `prompts/design-systems/<id>/` and is
 * a normal bundled system thereafter (appears in the Settings picker).
 *
 * RUN ONCE, COMMIT THE OUTPUT. This is a one-shot fixture generator (like the
 * bundled design systems themselves), NOT wired into prebuild — the directions
 * are static content and should not churn on every build. Re-run by hand only
 * when a direction's spec changes:
 *
 *   node scripts/generate-bundled-directions.mjs
 *
 * Reuses the shared importer generators so a built-in direction and an imported
 * brand are byte-structurally identical (only DESIGN.md prose + provenance differ).
 */
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import {
  buildDesignSystemFiles,
  buildManifest,
  writeDesignSystemFolder,
} from "../src-tauri/sidecar/design-systems/import.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_ROOT = join(__dirname, "..", "prompts", "design-systems");
const STAMP = "2026-06-20T00:00:00.000Z"; // fixed → deterministic regeneration

/** @type {Array<{id,name,category,mood,references,displayFont,bodyFont,monoFont?,palette,posture}>} */
const DIRECTIONS = [
  {
    id: "editorial-monocle",
    name: "Editorial — Monocle / FT",
    category: "Direction",
    mood:
      "Print-magazine feel for explicitly editorial or publishing briefs. Generous whitespace, large serif headlines, a restrained palette of neutral paper + ink + a single brand-justified accent. Not a default for commerce, SaaS, dashboards, or product utilities.",
    references: ["Monocle", "The Financial Times Weekend", "NYT Magazine", "It's Nice That"],
    displayFont: "'Iowan Old Style', 'Charter', Georgia, serif",
    bodyFont: "-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif",
    palette: {
      bg: "oklch(98% 0.004 95)", surface: "oklch(100% 0.002 95)", fg: "oklch(20% 0.018 70)",
      muted: "oklch(48% 0.012 70)", border: "oklch(90% 0.006 95)", accent: "oklch(52% 0.10 28)",
    },
    posture: [
      "Serif display, sans body, mono for metadata only.",
      "No shadows, no rounded cards — borders + whitespace do the work.",
      "One decisive image, cropped only at the bottom.",
      "Kicker / eyebrow in mono uppercase; one accent colour, used at most twice. Never create peach/pink/orange-beige page washes unless the brief requires them.",
    ],
  },
  {
    id: "modern-minimal",
    name: "Modern minimal — Linear / Vercel",
    category: "Direction",
    mood:
      "Quiet, precise, software-native. System fonts, crisp neutral foundations, and a small but visible product palette (primary + secondary + status) so the interface feels shipped rather than greyscale. The chrome stays restrained while interaction states, charts, and product moments carry colour.",
    references: ["Linear", "Vercel", "Notion 2024", "Stripe docs"],
    displayFont: "-apple-system, BlinkMacSystemFont, 'SF Pro Display', system-ui, sans-serif",
    bodyFont: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', system-ui, sans-serif",
    palette: {
      bg: "oklch(99% 0.002 240)", surface: "oklch(100% 0 0)", fg: "oklch(18% 0.012 250)",
      muted: "oklch(54% 0.012 250)", border: "oklch(92% 0.005 250)", accent: "oklch(58% 0.18 255)",
    },
    posture: [
      "Tight letter-spacing on display sizes (-0.02em).",
      "Hairline borders only; no shadows except dropdowns/modals.",
      "Mono numerics with `font-variant-numeric: tabular-nums`.",
      "Sticky frosted nav; content-led layouts with one product illustration or data visualization when it clarifies the product.",
      "Controlled colour: primary action + one secondary signal + status colours. Avoid monochrome output, but never flood every card with gradients.",
    ],
  },
  {
    id: "human-approachable",
    name: "Human / approachable — Airbnb / Duolingo",
    category: "Direction",
    mood:
      "Friendly and tactile without the generic cozy canvas. Clean neutral background, product-led colour, generous radii, clear hierarchy. Good for consumer tools, marketplaces, wellness, education, and indie SaaS when the brand has not supplied a palette.",
    references: ["Airbnb", "Duolingo", "Miro", "Mercury"],
    displayFont: "'Söhne', 'Avenir Next', -apple-system, BlinkMacSystemFont, system-ui, sans-serif",
    bodyFont: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', system-ui, sans-serif",
    palette: {
      bg: "oklch(98% 0.004 240)", surface: "oklch(100% 0 0)", fg: "oklch(20% 0.02 240)",
      muted: "oklch(50% 0.018 240)", border: "oklch(90% 0.006 240)", accent: "oklch(56% 0.12 170)",
    },
    posture: [
      "Sans display with strong weight contrast; system body for readability.",
      "Comfortable radii (12–18px) paired with crisp grid alignment.",
      "Primary action colour + a secondary/domain accent + clear status colours.",
      "Subtle elevation only on interactive cards; tasteful gradients allowed for hero/product moments, never a full-page pastel wash.",
      "Use real product screenshots, data, or labelled placeholders — not generic pastel gradients.",
    ],
  },
  {
    id: "tech-utility",
    name: "Tech / utility — Datadog / GitHub",
    category: "Direction",
    mood:
      "Data-dense, monospace-friendly, grid-led. Built for engineers and operators who want information per square inch, not vibes.",
    references: ["Datadog", "GitHub", "Cloudflare dashboard", "Sentry"],
    displayFont: "-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', system-ui, sans-serif",
    bodyFont: "-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', system-ui, sans-serif",
    monoFont: "'JetBrains Mono', 'IBM Plex Mono', ui-monospace, Menlo, monospace",
    palette: {
      bg: "oklch(98% 0.005 250)", surface: "oklch(100% 0 0)", fg: "oklch(22% 0.02 240)",
      muted: "oklch(50% 0.018 240)", border: "oklch(90% 0.008 240)", accent: "oklch(58% 0.16 145)",
    },
    posture: [
      "Sans display + sans body (one family) is fine here — utility trumps editorial.",
      "Tabular numerics everywhere; mono for code / IDs / hashes.",
      "Dense tables with hairline borders, no row striping.",
      "Inline status pills (success / warn / danger) with restrained tinted backgrounds.",
      "Avoid hero images, oversized headlines, marketing copy — show the product instead.",
    ],
  },
  {
    id: "brutalist",
    name: "Brutalist / experimental — Are.na / Yale",
    category: "Direction",
    mood:
      "Loud type. Visible grid. System sans + a single oversized serif. Deliberate ugliness as confidence. Great for art, indie, agency, and manifesto pages.",
    references: ["Are.na", "Yale Center for British Art", "mschf", "Read.cv"],
    displayFont: "'Times New Roman', 'Iowan Old Style', Georgia, serif",
    bodyFont: "ui-monospace, 'IBM Plex Mono', 'JetBrains Mono', Menlo, monospace",
    palette: {
      bg: "oklch(98% 0.004 240)", surface: "oklch(100% 0 0)", fg: "oklch(15% 0.02 100)",
      muted: "oklch(40% 0.02 100)", border: "oklch(15% 0.02 100)", accent: "oklch(60% 0.22 25)",
    },
    posture: [
      "Display = serif at extreme sizes (clamp(80px, 12vw, 200px)).",
      "Body = monospace — yes, monospace as body, deliberately.",
      "Borders are full-strength fg (1.5–2px), not muted greys.",
      "Asymmetric layouts: one column 70%, the other 30%.",
      "Almost no border-radius (0–2px). No shadows. No gradients.",
      "Underline links, no hover decoration — let the typography carry it.",
    ],
  },
];

/** Palette + fonts → the source-token list the importer would have extracted. */
function directionSourceTokens(d) {
  const t = [
    { name: "--bg", value: d.palette.bg, source: "direction" },
    { name: "--surface", value: d.palette.surface, source: "direction" },
    { name: "--fg", value: d.palette.fg, source: "direction" },
    { name: "--muted", value: d.palette.muted, source: "direction" },
    { name: "--border", value: d.palette.border, source: "direction" },
    { name: "--accent", value: d.palette.accent, source: "direction" },
    { name: "--font-display", value: d.displayFont, source: "direction" },
    { name: "--font-body", value: d.bodyFont, source: "direction" },
  ];
  if (d.monoFont) t.push({ name: "--font-mono", value: d.monoFont, source: "direction" });
  return t;
}

/** Distinctive DESIGN.md prose — the mood + references + posture ARE the value. */
function renderDirectionDesignMd(d, bindings) {
  const v = (n) => bindings.find((b) => b.name === n)?.value || "";
  const colorRows = bindings
    .filter((b) => ["Surface", "Foreground", "Border", "Accent"].includes(b.group))
    .map((b) => `| \`${b.name}\` | \`${b.value}\` |`)
    .join("\n");
  return `# ${d.name}

> Built-in design direction — a no-brand-needed starting point (Open Design "5 schools").
> Pick this when there is no brand to match and you want a distinctive, opinionated look.

${d.mood}

**References:** ${d.references.join(" · ")}

Treat this file as authoritative. \`tokens.css\` is the binding contract — paste its
\`:root\` block into every artifact before writing layout. Do not invent tokens outside it.

## 1. Palette

| Token | Value |
|---|---|
${colorRows}

Accent \`var(--accent)\` (\`${v("--accent")}\`) is the single high-signal colour — use it sparingly.

## 2. Typography

- **Display / headings:** \`${v("--font-display")}\`
- **Body / UI:** \`${v("--font-body")}\`
${d.monoFont ? `- **Mono / code:** \`${v("--font-mono")}\`\n` : ""}
## 3. Posture (the rules that make this direction itself)

${d.posture.map((p) => `- ${p}`).join("\n")}
`;
}

let count = 0;
for (const d of DIRECTIONS) {
  const built = buildDesignSystemFiles({
    slug: d.id,
    name: d.name,
    category: d.category,
    sourceTokens: directionSourceTokens(d),
    source: { type: "bundled", origin: "Orion built-in direction (5 schools)" },
    importedAt: STAMP,
  });

  // Distinctive prose + bundled-provenance manifest (not "imported").
  built.files["DESIGN.md"] = renderDirectionDesignMd(d, built.bindings);
  const manifest = buildManifest({
    slug: d.id,
    name: d.name,
    category: d.category,
    description: `Built-in design direction — ${d.references.slice(0, 2).join(" / ")} school. ${d.mood.split(".")[0]}.`,
    source: { type: "bundled", origin: "Orion built-in direction (5 schools)" },
    importedAt: STAMP,
  });
  manifest.importMode = "normalized";
  built.files["manifest.json"] = JSON.stringify(manifest, null, 2) + "\n";

  const dir = join(OUT_ROOT, d.id);
  const written = writeDesignSystemFolder(dir, built.files);
  count++;
  process.stdout.write(`✓ ${d.id.padEnd(20)} ${written.join(", ")}\n`);
}
process.stdout.write(`\nGenerated ${count} bundled directions → ${OUT_ROOT}\n`);
