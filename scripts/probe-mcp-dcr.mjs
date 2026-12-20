#!/usr/bin/env node
/**
 * probe-mcp-dcr.mjs — live-probe remote MCP endpoints to set HONEST `auth`/`dcr`.
 *
 * Network-only maintenance script (like `update-models`); NEVER run in prebuild/CI.
 * For each candidate it sends an unauthenticated MCP `initialize` request and
 * classifies the result so we never fabricate an endpoint's addability:
 *
 *   401 + WWW-Authenticate(Bearer)  → OAuth-protected. Follow RFC 9728
 *     (resource_metadata) → RFC 8414 AS metadata. `registration_endpoint`
 *     present ⇒ anonymous DCR ⇒ dcr:true (addable). Absent ⇒ dcr:false
 *     (needs a pre-registered client → coming-soon).
 *   200 + valid initialize result   → server answered anonymously ⇒ auth:"none".
 *   400 / 403 / 5xx                  → reachable but inconclusive (note it).
 *   DNS / timeout / network error    → unreachable.
 *
 * Usage:
 *   node scripts/probe-mcp-dcr.mjs                 # probe the embedded candidate set
 *   node scripts/probe-mcp-dcr.mjs --file x.json   # probe [{slug,url,transport}] from a file
 *   node scripts/probe-mcp-dcr.mjs --url https://… # probe a single url
 * Writes scripts/data/dcr-probe-results.json (machine-readable) + a console table.
 */

import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT = join(__dirname, "data", "dcr-probe-results.json");
const TIMEOUT_MS = 10_000;

/** Candidate endpoints resolved from vendor/Anthropic-directory docs (2026-06-15). */
const CANDIDATES = [
  { slug: "figma", url: "https://mcp.figma.com/mcp", transport: "http" },
  { slug: "monday", url: "https://mcp.monday.com/mcp", transport: "http" },
  { slug: "box", url: "https://mcp.box.com", transport: "http" },
  { slug: "docusign", url: "https://mcp-d.docusign.com/mcp", transport: "http" },
  { slug: "vercel", url: "https://mcp.vercel.com", transport: "http" },
  { slug: "gitlab", url: "https://gitlab.com/api/v4/mcp", transport: "http" },
  { slug: "sentry", url: "https://mcp.sentry.dev/mcp", transport: "http" },
  { slug: "supabase", url: "https://mcp.supabase.com/mcp", transport: "http" },
  { slug: "canva", url: "https://mcp.canva.com/mcp", transport: "http" },
  { slug: "intercom", url: "https://mcp.intercom.com/mcp", transport: "http" },
  { slug: "paypal", url: "https://mcp.paypal.com", transport: "http" },
  { slug: "square", url: "https://mcp.squareup.com/sse", transport: "sse" },
  { slug: "quickbooks", url: "https://mcp.quickbooks.intuit.com/mcp", transport: "http" },
  { slug: "smartsheet", url: "https://mcp.smartsheet.com", transport: "http" },
  { slug: "attio", url: "https://mcp.attio.com/mcp", transport: "http" },
  { slug: "calendly", url: "https://mcp.calendly.com", transport: "http" },
  { slug: "otter", url: "https://mcp.otter.ai/mcp", transport: "http" },
  { slug: "granola", url: "https://mcp.granola.ai/mcp", transport: "http" },
  { slug: "zoom-for-claude", url: "https://mcp.zoom.us/mcp/zoom/streamable", transport: "http" },
  { slug: "clockwise", url: "https://mcp.getclockwise.com/mcp", transport: "http" },
  { slug: "superhuman", url: "https://mcp.mail.superhuman.com/mcp", transport: "http" },
  { slug: "twilio", url: "https://mcp.twilio.com/docs", transport: "http" },
  { slug: "egnyte", url: "https://mcp-server.egnyte.com/mcp", transport: "http" },
  { slug: "pandadoc", url: "https://mcp.pandadoc.com/v1/mcp", transport: "http" },
  { slug: "plaid", url: "https://api.dashboard.plaid.com/mcp", transport: "http" },
  { slug: "microsoft-365", url: "https://microsoft365.mcp.claude.com/mcp", transport: "http" },
  { slug: "netlify", url: "https://netlify-mcp.netlify.app/mcp", transport: "http" },
  { slug: "cloudflare", url: "https://mcp.cloudflare.com/mcp", transport: "http" },
];

const INIT_BODY = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "orion-dcr-probe", version: "1.0.0" },
  },
});

async function fetchWithTimeout(url, init = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal, redirect: "follow" });
  } finally {
    clearTimeout(t);
  }
}

/** Parse `resource_metadata="…"` out of a WWW-Authenticate header. */
function parseResourceMetadata(wwwAuth) {
  if (!wwwAuth) return null;
  const m = wwwAuth.match(/resource_metadata="?([^",\s]+)"?/i);
  return m ? m[1] : null;
}

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** Does this authorization server advertise anonymous Dynamic Client Registration? */
async function asSupportsDcr(asUrl) {
  // RFC 8414 + OpenID discovery, both well-known paths.
  const origin = originOf(asUrl);
  const candidates = [
    asUrl, // some servers hand us the metadata doc URL directly
    origin ? `${origin}/.well-known/oauth-authorization-server` : null,
    origin ? `${origin}/.well-known/openid-configuration` : null,
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      const r = await fetchWithTimeout(c, { headers: { Accept: "application/json" } });
      if (!r.ok) continue;
      const j = await r.json().catch(() => null);
      if (j && typeof j.registration_endpoint === "string" && j.registration_endpoint) {
        return { dcr: true, registrationEndpoint: j.registration_endpoint, asMetaUrl: c };
      }
      if (j && j.issuer) return { dcr: false, registrationEndpoint: null, asMetaUrl: c };
    } catch {
      /* try next */
    }
  }
  return { dcr: null, registrationEndpoint: null, asMetaUrl: null };
}

async function classify(cand) {
  const res = {
    slug: cand.slug,
    url: cand.url,
    transport: cand.transport,
    reachable: false,
    status: null,
    authType: "unknown", // oauth | none | unknown
    dcr: null,
    registrationEndpoint: null,
    note: "",
  };
  let resp;
  try {
    // SSE endpoints answer the handshake on a GET; HTTP servers take the POST.
    if (cand.transport === "sse") {
      resp = await fetchWithTimeout(cand.url, {
        method: "GET",
        headers: { Accept: "text/event-stream" },
      });
    } else {
      resp = await fetchWithTimeout(cand.url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: INIT_BODY,
      });
    }
  } catch (e) {
    res.note = `network: ${e?.cause?.code || e?.name || e?.message || "error"}`;
    return res;
  }

  res.reachable = true;
  res.status = resp.status;
  const wwwAuth = resp.headers.get("www-authenticate");

  if (resp.status === 401) {
    res.authType = "oauth";
    const rm = parseResourceMetadata(wwwAuth);
    let asUrl = null;
    if (rm) {
      try {
        const r = await fetchWithTimeout(rm, { headers: { Accept: "application/json" } });
        const j = r.ok ? await r.json().catch(() => null) : null;
        asUrl = j?.authorization_servers?.[0] || originOf(cand.url);
      } catch {
        asUrl = originOf(cand.url);
      }
    } else {
      asUrl = originOf(cand.url);
    }
    const dcr = await asSupportsDcr(asUrl);
    res.dcr = dcr.dcr;
    res.registrationEndpoint = dcr.registrationEndpoint;
    res.note = rm ? `resource_metadata→${asUrl}` : `no resource_metadata; tried ${asUrl}`;
    return res;
  }
  if (resp.status >= 200 && resp.status < 300) {
    // Answered without auth — read a little to confirm it spoke MCP.
    const text = await resp.text().catch(() => "");
    const spokeMcp = /"jsonrpc"|"result"|"serverInfo"|protocolVersion|event:/i.test(text);
    res.authType = "none";
    res.dcr = false;
    res.note = spokeMcp ? "200 anonymous MCP (auth:none)" : "200 but unclear body";
    return res;
  }
  res.note = `${resp.status} ${wwwAuth ? "(WWW-Authenticate present)" : "inconclusive"}`;
  return res;
}

async function main() {
  const args = process.argv.slice(2);
  let candidates = CANDIDATES;
  const fileIdx = args.indexOf("--file");
  const urlIdx = args.indexOf("--url");
  if (fileIdx !== -1) candidates = JSON.parse(readFileSync(args[fileIdx + 1], "utf8"));
  else if (urlIdx !== -1)
    candidates = [{ slug: "adhoc", url: args[urlIdx + 1], transport: "http" }];

  const results = [];
  for (const cand of candidates) {
    /* eslint-disable no-await-in-loop */
    const r = await classify(cand);
    results.push(r);
    const addable = r.authType === "oauth" && r.dcr === true;
    const flag = addable ? "✅ADDABLE" : r.authType === "oauth" ? "⛔needs-client" : r.authType === "none" ? "🔓no-auth" : "❓";
    console.log(
      `${r.slug.padEnd(16)} ${String(r.status ?? "—").padEnd(5)} ${flag.padEnd(15)} dcr=${String(r.dcr).padEnd(5)} ${r.note}`,
    );
    /* eslint-enable no-await-in-loop */
  }

  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify({ probedAt: new Date().toISOString(), results }, null, 2) + "\n");
  const addable = results.filter((r) => r.authType === "oauth" && r.dcr === true);
  console.log(
    `\n${results.length} probed → ${addable.length} addable (oauth+dcr): ${addable.map((r) => r.slug).join(", ")}`,
  );
  console.log(`results → ${OUT}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
