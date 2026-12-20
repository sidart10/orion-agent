#!/usr/bin/env node
/**
 * update-mcp-catalog.mjs — maintain src/lib/generated/mcp-connectors-catalog.json.
 *
 * One job, mirroring the `update-models` vendoring pattern (no network): apply
 * the live-probed ENDPOINT_RESOLUTIONS below to the curated catalog — set the
 * real remote endpoint + honest `dcr` on connectors that were `needs-endpoint`,
 * and flip github (DCR-refusing). The resolutions come from
 * `scripts/probe-mcp-dcr.mjs` (the 401→RFC 9728→RFC 8414 anonymous-DCR probe),
 * recorded here so the catalog is reproducible. Honesty contract preserved: a
 * slug only gets an endpoint if a real source resolved it AND the live probe
 * confirmed the URL is reachable.
 *
 * The former `--with-registry` candidate lane (`registryCandidates` — 300
 * non-installable official-registry discovery rows) was REMOVED 2026-07-12: the
 * product no longer surfaces non-installable lanes. This script now DELETES the
 * `registryCandidates` key so it cannot silently reappear; the release gate
 * (`scripts/check-mcp-release-gates.mjs`) fails if it does.
 *
 * Usage:
 *   node scripts/update-mcp-catalog.mjs             # apply resolutions (no network)
 *   node scripts/update-mcp-catalog.mjs --dry-run   # print the diff summary, write nothing
 *
 * The staleness guard tests/unit/lib/mcp-connectors-catalog.spec.ts is the CI backstop.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CATALOG = join(__dirname, "..", "src", "lib", "generated", "mcp-connectors-catalog.json");
const RESOLVED_ON = "2026-06-15";

const RESERVED = new Set(["services", "canvas", "orion", "orion-tools", "shadcn", "docs", "claude-code-docs"]);

/**
 * Live-probed endpoint resolutions (2026-06-15, session mcp-connectors).
 * Each was resolved from a real vendor/Anthropic-directory source AND confirmed by
 * `probe-mcp-dcr.mjs`: dcr:true = the endpoint issued the 401→anonymous-DCR challenge
 * (→ addable); dcr:false = reachable OAuth endpoint that needs a pre-registered client
 * (→ coming-soon, honest "Needs your OAuth client"). Unverified candidates
 * (docusign 403, quickbooks 403, clockwise DNS-fail) + tenant-only / no-static-URL
 * (salesforce, glean, workato) are intentionally absent — they stay `needs-endpoint`.
 */
const ENDPOINT_RESOLUTIONS = {
  // ── confirmed anonymous-DCR → addable (maturity: stable) ──
  figma: { endpoint: "https://mcp.figma.com/mcp", dcr: true, maturity: "stable" },
  monday: { endpoint: "https://mcp.monday.com/mcp", dcr: true, maturity: "stable" },
  vercel: { endpoint: "https://mcp.vercel.com", dcr: true, maturity: "stable" },
  gitlab: { endpoint: "https://gitlab.com/api/v4/mcp", dcr: true, maturity: "stable" },
  sentry: { endpoint: "https://mcp.sentry.dev/mcp", dcr: true, maturity: "stable" },
  supabase: { endpoint: "https://mcp.supabase.com/mcp", dcr: true, maturity: "stable" },
  canva: { endpoint: "https://mcp.canva.com/mcp", dcr: true, maturity: "stable" },
  intercom: { endpoint: "https://mcp.intercom.com/mcp", dcr: true, maturity: "stable" },
  square: { endpoint: "https://mcp.squareup.com/sse", transport: "sse", dcr: true, maturity: "stable" },
  attio: { endpoint: "https://mcp.attio.com/mcp", dcr: true, maturity: "stable" },
  calendly: { endpoint: "https://mcp.calendly.com", dcr: true, maturity: "stable" },
  otter: { endpoint: "https://mcp.otter.ai/mcp", dcr: true, maturity: "stable" },
  granola: { endpoint: "https://mcp.granola.ai/mcp", dcr: true, maturity: "stable" },
  superhuman: { endpoint: "https://mcp.mail.superhuman.com/mcp", dcr: true, maturity: "stable" },
  egnyte: { endpoint: "https://mcp-server.egnyte.com/mcp", dcr: true, maturity: "stable" },
  pandadoc: { endpoint: "https://mcp.pandadoc.com/v1/mcp", dcr: true, maturity: "stable" },
  "microsoft-365": { endpoint: "https://microsoft365.mcp.claude.com/mcp", dcr: true, maturity: "stable" },
  netlify: { endpoint: "https://netlify-mcp.netlify.app/mcp", dcr: true, maturity: "stable" },
  cloudflare: { endpoint: "https://mcp.cloudflare.com/mcp", dcr: true, maturity: "stable" },
  paypal: { endpoint: "https://mcp.paypal.com/mcp", dcr: true, maturity: "stable" },
  // ── Increment A (2026-06-16, plan PLAN-mcp-cli-finish-properly): live-reprobed
  //    this session (clickup 401, apify 401, context7 200 — matches
  //    scripts/data/dcr-probe-results.json). Descriptions corrected (clickup said
  //    "API key" — it's OAuth). ──
  clickup: {
    endpoint: "https://mcp.clickup.com/mcp",
    auth: "oauth",
    dcr: true,
    maturity: "stable",
    description:
      "~49 tools across tasks, docs, and goals. Remote OAuth server — one-click sign-in via anonymous DCR.",
  },
  apify: {
    endpoint: "https://mcp.apify.com",
    auth: "oauth",
    dcr: true,
    maturity: "stable",
    description:
      "Scraping at scale via the Apify actor platform. Remote OAuth server — one-click sign-in via anonymous DCR.",
  },
  context7: {
    endpoint: "https://mcp.context7.com/mcp",
    auth: "none",
    dcr: false,
    maturity: "stable",
    description:
      "Live, version-correct library docs — kills hallucinated APIs. Public no-auth MCP (an API key is optional, only for higher rate limits).",
  },
  // ── Increment B (2026-06-16): exa via the gallery API-key path — the one real
  //    custom-header apikey remote. initialize is anonymous (probe: 200) but tool
  //    calls need the key, so it's apikey (BYO). Header = x-api-key. Addable via
  //    the prefilled AddMcpDialog (keychain), NOT toAddPayload. ──
  exa: {
    endpoint: "https://mcp.exa.ai/mcp",
    auth: "apikey",
    apiKeyHeader: "x-api-key",
    maturity: "stable",
    description:
      "Exa web search/research MCP — bring your own Exa API key (x-api-key). Full Exa tool surface.",
  },
  // ── endpoint resolved but DCR-refusing → needs registered client (coming-soon) ──
  box: { endpoint: "https://mcp.box.com/mcp", dcr: false, maturity: "beta" },
  smartsheet: { endpoint: "https://mcp.smartsheet.com", dcr: false, maturity: "beta" },
  "zoom-for-claude": { endpoint: "https://mcp.zoom.us/mcp/zoom/streamable", dcr: false, maturity: "beta" },
  plaid: { endpoint: "https://api.dashboard.plaid.com/mcp", dcr: false, maturity: "beta" },
  // ── github: probed 2026-06-15, AS github.com/login/oauth has no registration_endpoint
  //    → not anonymous-DCR (Copilot-gated registered client). Flip dcr:true→false. ──
  github: { dcr: false, maturity: "beta" },
  // ── no-auth remote → addable via the non-oauth Add path (Phase 3c). Re-probed
  //    2026-06-15: https://mcp.twilio.com/docs returns 200 anonymous MCP (auth:none).
  //    It is Twilio's public DOCS server (read-only), NOT the send-capable API
  //    connector — so mutating drops to null and the description is corrected. ──
  twilio: {
    endpoint: "https://mcp.twilio.com/docs",
    auth: "none",
    dcr: false,
    maturity: "stable",
    mutating: null,
    description: "Search Twilio API/SDK documentation. Public no-auth docs MCP (read-only).",
  },
};

/**
 * Verified stdio launch commands (2026-06-15, Phase 3a). Each `command`/`args`
 * was confirmed against the server's OFFICIAL README (oracle web-check). Only
 * `auth:"none"` reference servers + Playwright are resolved → gallery one-click;
 * `apikey`/`oauth` stdio servers need per-entry env-key wiring (the G1 keychain
 * path, a follow-up) and stay coming-soon. uvx = Python (PyPI), npx = Node (npm).
 */
const STDIO_RESOLUTIONS = {
  playwright: { command: "npx", args: ["@playwright/mcp@latest"] },
  fetch: { command: "uvx", args: ["mcp-server-fetch"] },
  git: { command: "uvx", args: ["mcp-server-git"] },
  time: { command: "uvx", args: ["mcp-server-time"] },
  memory: { command: "npx", args: ["-y", "@modelcontextprotocol/server-memory"] },
  sequentialthinking: {
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-sequential-thinking"],
  },
  // Increment A (2026-06-16): youtube-transcript needs NO key — flip apikey→none.
  // Verified: npm youtube-transcript-mcp@0.1.5 exists (stdio, no auth/token).
  "youtube-transcript": {
    command: "npx",
    args: ["-y", "youtube-transcript-mcp"],
    auth: "none",
    maturity: "stable",
    description:
      "Fetch YouTube transcripts and channel/video data. Community stdio server (npx youtube-transcript-mcp), no key required.",
  },
  // ── Increment C (2026-06-16): apikey stdio via keychain → env block. Both
  //    verified against the package README (npm view <pkg> readme, 2026-06-16):
  //    env var names + invocation confirmed. NOTE autoposting has TWO bins
  //    (autoposting, ap) — bare `npx @autoposting.ai/cli mcp` can't pick one, so
  //    `-p <pkg> autoposting mcp` disambiguates. Added via the prefilled key dialog. ──
  posteverywhere: {
    command: "npx",
    args: ["-y", "@posteverywhere/mcp"],
    auth: "apikey",
    apiKeyEnvVar: "POSTEVERYWHERE_API_KEY",
    maturity: "stable",
    description:
      "Post to many social networks at once. Local stdio MCP (npx @posteverywhere/mcp) — bring your own PostEverywhere API key (pe_live_...).",
  },
  autoposting: {
    command: "npx",
    args: ["-y", "-p", "@autoposting.ai/cli", "autoposting", "mcp"],
    auth: "apikey",
    apiKeyEnvVar: "AUTOPOSTING_API_KEY",
    maturity: "stable",
    description:
      "AI-powered social media automation. Local stdio MCP (autoposting CLI `mcp` subcommand) — bring your own Autoposting API key (sk-social-...).",
  },
  // Phase 4 (Shopify): repurpose the `shopify` directory row as the Shopify Dev
  // MCP — a local stdio server, NO auth. Verified 2026-06-15 against the npm
  // registry (@shopify/dev-mcp@1.14.0, bin `shopify-dev-mcp`, no auth/token in
  // its README) + Shopify/Shopify-AI-Toolkit (companion skill `shopify-dev` is
  // REAL; the prior `shopify-ops` was fabricated). The full patch flips the row
  // from its placeholder remote/oauth shape to stdio/none. (The Storefront MCP —
  // remote `https://{store}.myshopify.com/api/mcp`, per-store URL — needs a
  // store-domain Add prompt and is a separate increment; not resolved here.)
  shopify: {
    transport: "stdio",
    command: "npx",
    args: ["-y", "@shopify/dev-mcp@latest"],
    auth: "none",
    dcr: false,
    endpoint: null,
    maturity: "stable",
    companionSkill: "shopify-dev",
    mutating: null,
    description:
      "Shopify Dev MCP — search Shopify.dev docs, introspect Admin/Storefront/Functions GraphQL schemas, and validate code. Local stdio server (npx @shopify/dev-mcp), no auth.",
  },
};

/**
 * Net-new connector rows the generator OWNS (added if the slug isn't already in
 * the catalog). Use this — never hand-edit the generated JSON — to introduce a
 * connector that has no pre-existing base row. Phase 4: the Shopify Storefront
 * MCP, a per-store templated no-auth remote. Verified 2026-06-15 against Shopify
 * Dev Docs (shopify.dev/docs/apps/build/storefront-mcp/servers/storefront —
 * "Storefront MCP servers don't require authentication", endpoint
 * `https://{shop}.myshopify.com/api/mcp`) + a Shopify-staff forum confirmation.
 * `endpointTemplate` (with the `{shop}` placeholder) signals the Add flow to
 * prompt for the store domain (resolveStoreEndpoint), so there is no static
 * `endpoint`.
 */
const CATALOG_ADDITIONS = [
  {
    slug: "shopify-storefront",
    name: "Shopify Storefront",
    endpoint: null,
    endpointTemplate: "https://{shop}/api/mcp",
    transport: "http",
    auth: "none",
    dcr: false,
    category: "Finance, Payments & Commerce",
    description:
      "Shopify Storefront MCP — search a store's catalog, manage carts, and answer policy/FAQ questions. Per-store public endpoint (enter your store domain), no auth.",
    docsUrl: "https://shopify.dev/docs/apps/build/storefront-mcp/servers/storefront",
    iconUrl: null,
    companionSkill: "shopify-storefront-graphql",
    maturity: "stable",
    flags: [],
    mutating: null,
  },
];

/**
 * Connectors RETIRED from the catalog (Increment A, 2026-06-16): a real source
 * confirmed they cannot work, so they are dropped entirely (mirrors the
 * registry-flag drop filter in main()). Re-adding requires a fresh source + probe.
 *   - clockwise: product EOL 2026-03-27; getclockwise.com/mcp host does not
 *     resolve (DNS-fail). The row carried dcr:true with a null endpoint, so it
 *     could have been wrongly flipped addable if its endpoint were ever resolved.
 *   - inkwell: no hosted/runnable MCP server actually exists (repo
 *     github.com/ludobos/inkwell-mcp ships no launchable package); stdio row had
 *     no command, so it was never addable — drop it to stop advertising it.
 */
const RETIRED_SLUGS = new Set(["clockwise", "inkwell"]);

/**
 * Fabricated `companionSkill` values (Increment D audit, 2026-06-16). Each points
 * to NO real bundled content — verified absent from prompts/skills AND the
 * Shopify AI-Toolkit (same fabrication class as the
 * `shopify-ops` value caught earlier). Null them so the install-on-Add feature
 * (which writes only a VENDORED_SKILLS allowlist) never references a phantom
 * skill. Survivors: `composio` (kept in the catalog; no skill content ships in
 * this repo and it is not in VENDORED_SKILLS, so it is never installed) + the
 * two real Shopify skills (shopify-dev, shopify-storefront-graphql).
 */
const FABRICATED_COMPANION_SKILLS = new Set([
  "stripe-ops",
  "github-ops",
  "gitlab-ops",
  "cf-deploy",
  "deploy-ops",
]);

const INCREMENT_D_AUDIT_CORRECTION_2026_06_16 =
  "2026-06-16 (Increment D audit — companionSkill fabrication sweep, plan " +
  "PLAN-mcp-cli-finish-properly): nulled 5 fabricated companionSkill values that " +
  "pointed to no real content — stripe-ops (stripe), github-ops (github), gitlab-ops " +
  "(gitlab), cf-deploy (cloudflare), deploy-ops (vercel/netlify/supabase). Verified " +
  "absent from prompts/skills, .agents/skills, and github.com/Shopify/Shopify-AI-Toolkit. " +
  "Kept: composio (real skill in .agents/skills), shopify-dev + shopify-storefront-graphql " +
  "(real Shopify AI-Toolkit skills). Honesty: a companionSkill pointing at nonexistent " +
  "content is a fabrication (T2).";

const INCREMENT_A_CORRECTION_2026_06_16 =
  "2026-06-16 (Increment A — catalog resolutions, plan PLAN-mcp-cli-finish-properly): " +
  "live-reprobed this session + made addable — clickup (401→oauth anonymous-DCR, " +
  "https://mcp.clickup.com/mcp), apify (401→oauth anonymous-DCR, https://mcp.apify.com), " +
  "context7 (200 anonymous → auth:none, https://mcp.context7.com/mcp; API key optional, only for " +
  "higher limits). youtube-transcript flipped apikey→none stdio (npx -y youtube-transcript-mcp@0.1.5, " +
  "no key needed). RETIRED clockwise (product EOL 2026-03-27, host DNS-fail) + inkwell (no MCP server " +
  "exists). Probe results: scripts/data/dcr-probe-results.json. Descriptions corrected (clickup said " +
  "'API key' — it is OAuth).";

const INCREMENT_B_CORRECTION_2026_06_16 =
  "2026-06-16 (Increment B — exa gallery API-key path, plan PLAN-mcp-cli-finish-properly): " +
  "exa resolved to https://mcp.exa.ai/mcp, auth:apikey, apiKeyHeader:x-api-key (BYO key). " +
  "initialize is anonymous (probe 200) but tool calls need the key → apikey, not none. New " +
  "catalog field `apiKeyHeader` carries only the header NAME; the key is keychain-stored at Add " +
  "time and referenced as ${ORION_CONNECTOR_EXA}. Addable via the prefilled AddMcpDialog key path; " +
  "toAddPayload THROWS for apikey (no credential slot in CanonicalMcpEntry). NOTE: Orion also ships " +
  "a built-in exa (web-search, pooled key) under the same mcp__exa__* namespace — overlap is a " +
  "tracked follow-up (the built-in default may be removed since the pooled key is costly; BYO is the goal).";

const INCREMENT_C_CORRECTION_2026_06_16 =
  "2026-06-16 (Increment C — apikey stdio via keychain, plan PLAN-mcp-cli-finish-properly): " +
  "posteverywhere (npx -y @posteverywhere/mcp, env POSTEVERYWHERE_API_KEY) + autoposting " +
  "(npx -y -p @autoposting.ai/cli autoposting mcp, env AUTOPOSTING_API_KEY) made addable as apikey " +
  "stdio. New catalog field `apiKeyEnvVar` carries only the env var NAME; the key is keychain-stored " +
  "at Add time and written into the server's env block as ${ORION_CONNECTOR_<SLUG>}. Both verified " +
  "against the package README (npm view <pkg> readme). autoposting needs `-p <pkg> autoposting mcp` " +
  "because the package ships two bins (autoposting, ap) and bare npx can't pick one. Added via the " +
  "prefilled AddMcpDialog stdio-key path; toAddPayload THROWS for apikey.";

const CORRECTION_2026_06_15 =
  "2026-06-15 (live-probe endpoint resolution, session mcp-connectors): resolved 24 directory " +
  "connectors via probe-mcp-dcr.mjs (401→RFC 9728→RFC 8414 anonymous-DCR probe). Now addable " +
  "(dcr:true, stable): figma, monday, vercel, gitlab, sentry, supabase, canva, intercom, square (sse), " +
  "attio, calendly, otter, granola, superhuman, egnyte, pandadoc, microsoft-365, netlify, cloudflare, paypal. " +
  "Endpoint resolved but DCR-refusing (dcr:false, needs registered client → coming-soon): box, smartsheet, " +
  "zoom-for-claude, plaid. github flipped dcr:true→false (probe: AS github.com/login/oauth advertises no " +
  "registration_endpoint — Copilot-gated registered client, not anonymous DCR). Left needs-endpoint " +
  "(unverified/tenant-only): docusign (403), quickbooks (403, early-access), clockwise (DNS), salesforce/glean/" +
  "workato (per-tenant URL), twilio (no-auth docs server — addability pending a non-oauth Add path). " +
  "Maintained by scripts/update-mcp-catalog.mjs (resolutions) + scripts/probe-mcp-dcr.mjs (DCR probe).";

const TWILIO_CORRECTION_2026_06_15 =
  "2026-06-15 (no-auth remote one-click, Phase 3c): twilio resolved to its public docs MCP " +
  "(https://mcp.twilio.com/docs) — re-probed 200 anonymous (auth:none). Made addable via the " +
  "new non-oauth remote Add path (isAddable now admits auth:none remotes; toAddPayload emits " +
  "{type,url} with no OAuth marker). It is the read-only DOCS server, NOT the send-capable Twilio " +
  "API connector, so mutating:send→null and the description was corrected.";

const SHOPIFY_CORRECTION_2026_06_15 =
  "2026-06-15 (Phase 4 Shopify Dev MCP): repurposed the `shopify` directory row as the Shopify " +
  "Dev MCP — a local stdio server (npx -y @shopify/dev-mcp@latest), auth:none → gallery one-click. " +
  "Verified vs npm (@shopify/dev-mcp@1.14.0, bin shopify-dev-mcp, no auth) + Shopify/Shopify-AI-Toolkit " +
  "(companionSkill shopify-dev is REAL; the prior `shopify-ops` was fabricated, now removed). mutating:publish→null " +
  "(Dev MCP is read-only docs/schema/validation). The Storefront MCP (remote per-store {store}.myshopify.com/api/mcp) " +
  "needs a store-domain Add prompt — deferred to its own increment.";

const SHOPIFY_STOREFRONT_CORRECTION_2026_06_15 =
  "2026-06-15 (Phase 4 Shopify Storefront MCP): added the `shopify-storefront` row (generator " +
  "CATALOG_ADDITIONS) — a per-store templated no-auth remote, endpointTemplate " +
  "`https://{shop}/api/mcp`. Verified vs Shopify Dev Docs (storefront-mcp/servers/storefront — " +
  "\"Storefront MCP servers don't require authentication\") + a Shopify-staff forum confirmation. " +
  "Addable via a store-domain Add prompt (resolveStoreEndpoint), so it carries no static endpoint. " +
  "companionSkill shopify-storefront-graphql (real). Customer-Account MCP (OAuth) remains deferred.";

const STDIO_CORRECTION_2026_06_15 =
  "2026-06-15 (stdio one-click, Phase 3a): added verified launch command+args to 6 auth:none stdio " +
  "servers → gallery one-click. uvx (Python/PyPI): fetch (mcp-server-fetch), git (mcp-server-git), " +
  "time (mcp-server-time). npx (Node/npm): memory (@modelcontextprotocol/server-memory), " +
  "sequentialthinking (@modelcontextprotocol/server-sequential-thinking), playwright (@playwright/mcp@latest). " +
  "Each command confirmed against the server's official README. Remaining stdio rows (obsidian, inkwell, " +
  "upload-post, posteverywhere, autoposting, pipepost, youtube-transcript, outpost, reddit) stay coming-soon " +
  "(no verified command, or apikey/oauth env-key wiring via the G1 keychain path — a follow-up).";

// ── helpers ────────────────────────────────────────────────────────────────

function isAddable(c) {
  if (RESERVED.has(c.slug)) return false;
  // stdio: a verified command + (no key) OR (apikey with a declared env var the
  // key is injected into — Increment C). Mirrors connectorCatalog.ts.
  if (c.transport === "stdio") {
    const hasCommand = typeof c.command === "string" && c.command.trim().length > 0;
    if (!hasCommand) return false;
    if (c.auth === "none") return true;
    if (c.auth === "apikey" && typeof c.apiKeyEnvVar === "string" && c.apiKeyEnvVar.trim().length > 0)
      return true;
    return false;
  }
  const hasEndpoint = typeof c.endpoint === "string" && c.endpoint.trim().length > 0;
  // remote one-click: oauth+anonymous-DCR OR no-auth (mirrors connectorCatalog.ts).
  const isRemote = c.transport === "http" || c.transport === "sse";
  const remoteOk = (c.auth === "oauth" && c.dcr === true) || c.auth === "none";
  if (hasEndpoint && isRemote && remoteOk) return true;
  // apikey remote with a declared custom header (Increment B, e.g. exa) — addable
  // via the prefilled key dialog (mirrors connectorCatalog.ts).
  const apiKeyRemote =
    c.auth === "apikey" && typeof c.apiKeyHeader === "string" && c.apiKeyHeader.trim().length > 0;
  if (hasEndpoint && isRemote && apiKeyRemote) return true;
  // per-store templated no-auth remote (Shopify Storefront MCP) — addable via prompt.
  const templated = typeof c.endpointTemplate === "string" && c.endpointTemplate.includes("{");
  return isRemote && c.auth === "none" && templated;
}

function applyResolutions(connectors, resolutions = ENDPOINT_RESOLUTIONS) {
  const bySlug = new Map(connectors.map((c) => [c.slug, c]));
  const applied = [];
  const missing = [];
  for (const [slug, patch] of Object.entries(resolutions)) {
    const entry = bySlug.get(slug);
    if (!entry) {
      missing.push(slug);
      continue;
    }
    Object.assign(entry, patch);
    applied.push(slug);
  }
  return { applied, missing };
}

/** Add generator-owned rows for any slug not already present (idempotent). */
function applyAdditions(connectors, additions = CATALOG_ADDITIONS) {
  const have = new Set(connectors.map((c) => c.slug));
  const added = [];
  for (const row of additions) {
    if (have.has(row.slug)) continue;
    connectors.push({ ...row });
    have.add(row.slug);
    added.push(row.slug);
  }
  return added;
}

// ── main ─────────────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");

  const catalog = JSON.parse(readFileSync(CATALOG, "utf8"));
  const before = catalog.connectors.filter(isAddable).length;

  const { applied, missing } = applyResolutions(catalog.connectors);
  if (missing.length) console.warn(`⚠️  resolutions for missing slugs (skipped): ${missing.join(", ")}`);
  const stdioRes = applyResolutions(catalog.connectors, STDIO_RESOLUTIONS);
  if (stdioRes.missing.length)
    console.warn(`⚠️  stdio resolutions for missing slugs (skipped): ${stdioRes.missing.join(", ")}`);
  const additions = applyAdditions(catalog.connectors);
  if (additions.length) console.log(`additions: ${additions.join(", ")}`);

  // Increment A: drop retired connectors entirely (idempotent — they're never
  // re-introduced by resolutions/additions). Mirrors the registry-flag filter below.
  const retired = catalog.connectors.filter((c) => RETIRED_SLUGS.has(c.slug)).map((c) => c.slug);
  catalog.connectors = catalog.connectors.filter((c) => !RETIRED_SLUGS.has(c.slug));
  if (retired.length) console.log(`retired: ${retired.join(", ")}`);

  // Increment D audit: null fabricated companionSkill values (idempotent).
  const nulledSkills = [];
  for (const c of catalog.connectors) {
    if (c.companionSkill && FABRICATED_COMPANION_SKILLS.has(c.companionSkill)) {
      nulledSkills.push(`${c.slug} (${c.companionSkill})`);
      c.companionSkill = null;
    }
  }
  if (nulledSkills.length)
    console.log(`nulled fabricated companionSkill: ${nulledSkills.join(", ")}`);

  // Drop any prior legacy registry-merged connector rows, and delete the
  // removed registryCandidates lane entirely (2026-07-12) so non-installable
  // discovery rows cannot silently reappear in the shipped catalog.
  catalog.connectors = catalog.connectors.filter((c) => !(c.flags || []).includes("registry"));
  const droppedRegistryCandidates = Array.isArray(catalog.registryCandidates)
    ? catalog.registryCandidates.length
    : 0;
  delete catalog.registryCandidates;
  if (droppedRegistryCandidates > 0) {
    console.log(`dropped registryCandidates lane: ${droppedRegistryCandidates} row(s)`);
  }

  // _meta provenance: preserve, append the dated correction (deduped), stamp resolution date.
  catalog._meta = catalog._meta || {};
  catalog._meta.corrections = catalog._meta.corrections || [];
  if (!catalog._meta.corrections.some((c) => c.startsWith(RESOLVED_ON))) {
    catalog._meta.corrections.push(CORRECTION_2026_06_15);
  }
  if (!catalog._meta.corrections.some((c) => c.includes("stdio one-click"))) {
    catalog._meta.corrections.push(STDIO_CORRECTION_2026_06_15);
  }
  if (!catalog._meta.corrections.some((c) => c.includes("no-auth remote one-click"))) {
    catalog._meta.corrections.push(TWILIO_CORRECTION_2026_06_15);
  }
  if (!catalog._meta.corrections.some((c) => c.includes("Phase 4 Shopify Dev MCP"))) {
    catalog._meta.corrections.push(SHOPIFY_CORRECTION_2026_06_15);
  }
  if (!catalog._meta.corrections.some((c) => c.includes("Phase 4 Shopify Storefront MCP"))) {
    catalog._meta.corrections.push(SHOPIFY_STOREFRONT_CORRECTION_2026_06_15);
  }
  if (!catalog._meta.corrections.some((c) => c.includes("Increment A — catalog resolutions"))) {
    catalog._meta.corrections.push(INCREMENT_A_CORRECTION_2026_06_16);
  }
  if (!catalog._meta.corrections.some((c) => c.includes("Increment B — exa gallery"))) {
    catalog._meta.corrections.push(INCREMENT_B_CORRECTION_2026_06_16);
  }
  if (!catalog._meta.corrections.some((c) => c.includes("Increment C — apikey stdio"))) {
    catalog._meta.corrections.push(INCREMENT_C_CORRECTION_2026_06_16);
  }
  if (!catalog._meta.corrections.some((c) => c.includes("Increment D audit"))) {
    catalog._meta.corrections.push(INCREMENT_D_AUDIT_CORRECTION_2026_06_16);
  }
  catalog._meta.lastEndpointResolution = RESOLVED_ON;
  catalog._meta.generatorScript = "scripts/update-mcp-catalog.mjs (+ scripts/probe-mcp-dcr.mjs)";
  catalog._meta.registryCandidatePolicy =
    "REMOVED 2026-07-12: the registryCandidates discovery lane was deleted — the catalog carries only curated, honestly-labeled connectors.";
  delete catalog._meta.lastRegistryCandidateRefresh;

  // Validation — fail loud before writing.
  const errs = [];
  const slugs = new Set();
  for (const c of catalog.connectors) {
    if (slugs.has(c.slug)) errs.push(`duplicate slug ${c.slug}`);
    slugs.add(c.slug);
    if (c.endpoint != null) {
      try {
        if (new URL(c.endpoint).protocol !== "https:") errs.push(`${c.slug}: endpoint not https`);
      } catch {
        errs.push(`${c.slug}: endpoint not a URL: ${c.endpoint}`);
      }
    }
    const wireable =
      (typeof c.endpoint === "string" && c.endpoint.length > 0) ||
      c.transport === "stdio" ||
      c.maturity === "needs-endpoint" ||
      (c.auth === "apikey" && c.endpoint === null) ||
      // per-store templated remote (resolved at Add time via a store-domain prompt)
      (typeof c.endpointTemplate === "string" && c.endpointTemplate.includes("{"));
    if (!wireable) errs.push(`${c.slug}: HONESTY INVARIANT — remote http/sse w/ null endpoint, not needs-endpoint`);
  }
  if ("registryCandidates" in catalog) {
    errs.push("registryCandidates lane must not exist (removed 2026-07-12)");
  }
  if (errs.length) {
    console.error("❌ validation failed:\n  " + errs.join("\n  "));
    process.exit(1);
  }

  const after = catalog.connectors.filter(isAddable).length;
  console.log(
      `\nresolutions applied: ${applied.length}` +
      `\naddable connectors: ${before} → ${after}` +
      `\ntotal connectors: ${catalog.connectors.length}` +
      `\naddable slugs: ${catalog.connectors.filter(isAddable).map((c) => c.slug).join(", ")}`,
  );

  if (dryRun) {
    console.log("\n--dry-run: nothing written.");
    return;
  }
  writeFileSync(CATALOG, JSON.stringify(catalog, null, 2) + "\n");
  console.log(`\n✅ wrote ${CATALOG}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
