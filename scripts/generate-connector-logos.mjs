#!/usr/bin/env node
/**
 * generate-connector-logos.mjs — vendor full-color brand marks for the MCP
 * connector gallery into src/lib/generated/connector-logos.json (offline-bundled,
 * like models-catalog.json). Marks come from gilbarbara/logos (CC0-1.0); they are
 * trademarks of their owners, used nominatively (identify the service, unmodified).
 *
 * Each entry: { viewBox, body, dark? }. `dark:true` marks are effectively
 * monochrome-black (no fill / all-dark fills) — their fills are rewritten to
 * `currentColor` so ConnectorLogo can draw them near-white instead of letting a
 * black logo vanish on the dark tile. This dark-detection is LUMINANCE-BASED, not
 * a hand-maintained allow-list, so a new black-mark connector can't silently
 * regress to invisible (the failure the redesign fixed for Notion/GitHub).
 *
 * Run: node scripts/generate-connector-logos.mjs   (hits the network — the only
 * thing here that does; the bundled JSON is consumed offline at runtime).
 */

import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "src/lib/generated/connector-logos.json");
const REF = "main";

/** connector slug → ordered gilbarbara filename candidates (prefer square -icon). */
const CANDIDATES = {
  slack: ["slack-icon", "slack"],
  gmail: ["google-gmail", "gmail"],
  "google-calendar": ["google-calendar"],
  "google-drive": ["google-drive"],
  linear: ["linear-icon", "linear"],
  asana: ["asana-icon", "asana"],
  todoist: ["todoist-icon", "todoist"],
  airtable: ["airtable"],
  hubspot: ["hubspot", "hubspot-1"],
  stripe: ["stripe"],
  zapier: ["zapier-icon", "zapier"],
  atlassian: ["atlassian", "atlassian-icon"],
  ifttt: ["ifttt", "ifttt-icon"],
  figma: ["figma"],
  salesforce: ["salesforce"],
  shopify: ["shopify"],
  supabase: ["supabase", "supabase-icon"],
  "microsoft-365": ["microsoft-365", "office-365", "microsoft-office", "microsoft"],
  box: ["box"],
  egnyte: ["egnyte"],
  docusign: ["docusign-icon", "docusign"],
  intercom: ["intercom-icon", "intercom"],
  paypal: ["paypal", "paypal-icon"],
  square: ["square"],
  quickbooks: ["intuit-quickbooks", "quickbooks"],
  gitlab: ["gitlab", "gitlab-icon"],
  sentry: ["sentry", "sentry-icon"],
  cloudflare: ["cloudflare", "cloudflare-icon"],
  vercel: ["vercel-icon", "vercel"],
  netlify: ["netlify", "netlify-icon"],
  canva: ["canva", "canva-icon"],
  twilio: ["twilio-icon", "twilio"],
  "zoom-for-claude": ["zoom-icon", "zoom"],
  obsidian: ["obsidian", "obsidian-icon"],
  clickup: ["clickup", "clickup-icon"],
  reddit: ["reddit-icon", "reddit"],
  "youtube-transcript": ["youtube-icon", "youtube"],
  playwright: ["playwright"],
  github: ["github-icon", "github"],
  notion: ["notion-icon", "notion"],
  monday: ["monday-icon", "monday", "mondaydotcom"],
  calendly: ["calendly", "calendly-icon"],
  pipedream: ["pipedream"],
  n8n: ["n8n", "n8n-color", "n8n-icon"],
  perplexity: ["perplexity", "perplexity-icon"],
  elevenlabs: ["elevenlabs", "eleven-labs"],
  plaid: ["plaid"],
};

const DARK_LUMINANCE_THRESHOLD = 0.3;

const get = (url) =>
  new Promise((resolve, reject) => {
    https
      .get(url, { headers: { "User-Agent": "orion-logo-gen" } }, (r) => {
        if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location) {
          return get(r.headers.location).then(resolve, reject);
        }
        let d = "";
        r.on("data", (c) => (d += c));
        r.on("end", () => resolve({ code: r.statusCode, body: d }));
      })
      .on("error", reject);
  });

function hexLum(h) {
  h = h.replace("#", "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  if (h.length !== 6) return null;
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

/** Brightest fill/stop colour in the mark; 0 when none (default-black paths). */
function maxLum(body) {
  const cols = [...body.matchAll(/(?:fill|stop-color)[:=]\s*["']?(#[0-9a-fA-F]{3,6})/g)].map(
    (m) => m[1],
  );
  const lums = cols.map(hexLum).filter((x) => x != null);
  return lums.length ? Math.max(...lums) : 0;
}

function parse(svg) {
  const viewBox = (svg.match(/viewBox="([^"]+)"/) || [])[1] || "0 0 24 24";
  const inner = svg
    .replace(/^[\s\S]*?<svg[^>]*>/i, "")
    .replace(/<\/svg>\s*$/i, "")
    .trim();
  const mark = { viewBox, body: inner };
  if (maxLum(inner) < DARK_LUMINANCE_THRESHOLD) {
    mark.body = inner
      .replace(/fill\s*=\s*"(?!none")[^"]*"/g, 'fill="currentColor"')
      .replace(/(fill|stop-color)\s*:\s*#[0-9a-fA-F]{3,6}/g, "$1:currentColor")
      .replace(/stop-color\s*=\s*"#[0-9a-fA-F]{3,6}"/g, 'stop-color="currentColor"');
    mark.dark = true;
  }
  return mark;
}

async function main() {
  const listing = await get(
    `https://data.jsdelivr.com/v1/packages/gh/gilbarbara/logos@${REF}?structure=flat`,
  );
  const available = new Set(
    JSON.parse(listing.body)
      .files.map((f) => f.name)
      .filter((n) => n.startsWith("/logos/") && n.endsWith(".svg"))
      .map((n) => n.replace("/logos/", "").replace(".svg", "")),
  );

  const out = {};
  const got = [];
  const miss = [];
  const dark = [];
  for (const [slug, names] of Object.entries(CANDIDATES)) {
    const hit = names.find((n) => available.has(n));
    if (!hit) {
      miss.push(slug);
      continue;
    }
    const r = await get(`https://cdn.jsdelivr.net/gh/gilbarbara/logos@${REF}/logos/${hit}.svg`);
    if (r.code !== 200 || !/<svg/i.test(r.body)) {
      miss.push(slug);
      continue;
    }
    out[slug] = parse(r.body);
    got.push(slug);
    if (out[slug].dark) dark.push(slug);
  }

  fs.writeFileSync(OUT, JSON.stringify(out));
  console.log(`wrote ${OUT} — ${got.length} marks (${(JSON.stringify(out).length / 1024) | 0}KB)`);
  console.log(`dark→near-white (${dark.length}): ${dark.join(", ")}`);
  if (miss.length) console.log(`no gilbarbara mark (fallback to mono/monogram): ${miss.join(", ")}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
