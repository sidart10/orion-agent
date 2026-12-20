/**
 * Unit tests for the pure MCP-connector catalog data layer
 * (`src/lib/studio/connectorCatalog.ts`).
 *
 * These assert the addability gate, the coming-soon set, reserved-slug
 * exclusion, the canonical Add payload shape (mirroring AddMcpDialog), the
 * dedup-against-installed helper, and first-seen-order category grouping.
 */

import { describe, it, expect } from "vitest";
import {
  CONNECTOR_CATALOG,
  isReserved,
  isAddable,
  addableConnectors,
  comingSoonConnectors,
  connectorsByCategory,
  toAddPayload,
  dedupeAgainstInstalled,
  requiresStoreDomain,
  normalizeStoreDomain,
  resolveStoreEndpoint,
  toAddPayloadWithDomain,
  type ConnectorCatalogEntry,
} from "@/lib/studio/connectorCatalog";

// The 7 reserved server keys (sidecar RESERVED_EXTERNAL_SERVER_NAMES mirror).
const RESERVED = [
  "services",
  "canvas",
  "orion",
  "orion-tools",
  "shadcn",
  "docs",
  "claude-code-docs",
];

describe("connectorCatalog — catalog import", () => {
  it("loads a non-empty typed catalog", () => {
    expect(Array.isArray(CONNECTOR_CATALOG)).toBe(true);
    expect(CONNECTOR_CATALOG.length).toBeGreaterThan(0);
    // Every entry carries the required typed fields.
    for (const c of CONNECTOR_CATALOG) {
      expect(typeof c.slug).toBe("string");
      expect(typeof c.name).toBe("string");
      expect(["http", "sse", "stdio"]).toContain(c.transport);
      expect(["oauth", "apikey", "none"]).toContain(c.auth);
      expect(["stable", "beta", "needs-endpoint"]).toContain(c.maturity);
    }
  });
});

describe("connectorCatalog — registry candidate lane removed", () => {
  it("carries no registry-candidate rows or fields (lane removed 2026-07-12)", () => {
    // The vendored catalog is curated-connectors-only; non-installable
    // official-registry discovery rows must not reappear.
    for (const c of CONNECTOR_CATALOG) {
      const raw = c as unknown as Record<string, unknown>;
      expect(raw.registryState).toBeUndefined();
      expect(raw.addability).toBeUndefined();
      expect(raw.source).toBeUndefined();
    }
  });
});

describe("connectorCatalog — isReserved", () => {
  it("flags every reserved server key (case-insensitive)", () => {
    for (const name of RESERVED) {
      expect(isReserved(name)).toBe(true);
      expect(isReserved(name.toUpperCase())).toBe(true);
    }
  });

  it("does not flag real connector slugs", () => {
    expect(isReserved("notion")).toBe(false);
    expect(isReserved("github")).toBe(false);
    expect(isReserved("slack")).toBe(false);
  });
});

describe("connectorCatalog — addableConnectors", () => {
  const addable = addableConnectors();

  it("offers the (http|sse) oauth+DCR & no-auth & apikey-header remotes, plus the verified stdio servers (none + apikey-env) = 51", () => {
    // 37 oauth+DCR remote + 2 no-auth remote (twilio + context7) + 1 apikey-header
    // remote (exa, Increment B) + 1 templated no-auth remote (shopify-storefront)
    // + 8 auth:none stdio (playwright/fetch/git/memory/sequentialthinking/time;
    // shopify Dev MCP; youtube-transcript) + 2 apikey-env stdio (posteverywhere,
    // autoposting — Increment C) = 51.
    expect(addable.length).toBe(51);
  });

  it("every addable connector is non-reserved and a valid remote OR a verified stdio server", () => {
    for (const c of addable) {
      expect(isReserved(c.slug)).toBe(false);
      if (c.transport === "stdio") {
        // stdio addable: a verified launch command + EITHER no key (auth:none) OR
        // an apikey server with a declared env var the key is injected into
        // (Increment C, e.g. posteverywhere/autoposting — added via the key dialog).
        expect(typeof c.command).toBe("string");
        expect((c.command as string).trim().length).toBeGreaterThan(0);
        expect(["none", "apikey"]).toContain(c.auth);
        if (c.auth === "apikey") {
          expect(typeof c.apiKeyEnvVar).toBe("string");
          expect((c.apiKeyEnvVar as string).trim().length).toBeGreaterThan(0);
        }
      } else {
        expect(["http", "sse"]).toContain(c.transport);
        const templated =
          typeof c.endpointTemplate === "string" && c.endpointTemplate.includes("{");
        if (templated) {
          // per-store templated remote (Phase 4, e.g. shopify-storefront): no
          // static endpoint (resolved at Add time), always no-auth.
          expect(c.auth).toBe("none");
          expect(c.endpoint).toBeNull();
        } else {
          expect(typeof c.endpoint).toBe("string");
          expect((c.endpoint as string).trim().length).toBeGreaterThan(0);
          // remote one-click: oauth + anonymous-DCR, a public no-auth server
          // (e.g. twilio docs MCP — no key, no registration; dcr is irrelevant),
          // OR an apikey remote with a declared custom header (e.g. exa, added via
          // the prefilled key dialog — Increment B).
          expect(["oauth", "none", "apikey"]).toContain(c.auth);
          if (c.auth === "oauth") expect(c.dcr).toBe(true);
          if (c.auth === "apikey") {
            expect(typeof c.apiKeyHeader).toBe("string");
            expect((c.apiKeyHeader as string).trim().length).toBeGreaterThan(0);
          }
        }
      }
    }
  });

  it("offers the original OAuth-DCR connectors (minus github) + the 2026-06-15 live-probe-resolved set", () => {
    const slugs = new Set(addable.map((c) => c.slug));
    for (const ok of [
      // original ready set — github removed (flipped dcr:false 2026-06-15, see below)
      "notion", "slack", "linear", "asana", "atlassian", "todoist", "airtable",
      "hubspot", "stripe", "fireflies", "zapier", "composio", "ifttt",
      "cdata-connect-ai", "make",
      // resolved + probe-confirmed anonymous-DCR 2026-06-15 (square = sse, rest http)
      "figma", "monday", "vercel", "gitlab", "sentry", "supabase", "canva",
      "intercom", "square", "attio", "calendly", "otter", "granola",
      "superhuman", "egnyte", "pandadoc", "microsoft-365", "netlify",
      "cloudflare", "paypal",
      // Increment A (2026-06-16): live-reprobed 401 anonymous-DCR
      "clickup", "apify",
    ]) {
      expect(slugs.has(ok)).toBe(true);
    }
  });

  it("never offers a connector that can't complete the Add flow (live-probed)", () => {
    const slugs = new Set(addable.map((c) => c.slug));
    // Google API surfaces (200, no challenge) + pipedream (400) = dcr:false (2026-06-14).
    // github + box/smartsheet/zoom/plaid = oauth endpoints whose AS advertises no
    // registration_endpoint → no anonymous DCR, need a registered client (2026-06-15).
    // (exa was here; Increment B made it addable via the apikey-header key path.)
    for (const broken of [
      "gmail", "google-calendar", "google-drive", "pipedream",
      "github", "box", "smartsheet", "zoom-for-claude", "plaid",
    ]) {
      expect(slugs.has(broken)).toBe(false);
    }
  });

  it("offers exa via the apikey-header path (Increment B), and toAddPayload THROWS for it", () => {
    // exa → addable as an apikey remote carrying apiKeyHeader:"x-api-key" (BYO key).
    // It is added via the prefilled AddMcpDialog (keychain), NOT toAddPayload —
    // which has no credential slot and must throw loud (T1 mitigation).
    const exa = addable.find((c) => c.slug === "exa");
    expect(exa, "exa should be addable via the apikey-header path").toBeDefined();
    expect(exa!.auth).toBe("apikey");
    expect(exa!.apiKeyHeader).toBe("x-api-key");
    expect(typeof exa!.endpoint).toBe("string");
    expect(() => toAddPayload(exa!)).toThrow(/API key/i);
  });

  it("offers posteverywhere + autoposting via the apikey-env stdio path (Increment C), toAddPayload THROWS", () => {
    // Both are stdio apikey servers carrying apiKeyEnvVar (BYO key → keychain →
    // env block). Added via the prefilled AddMcpDialog, NOT toAddPayload (T1).
    for (const slug of ["posteverywhere", "autoposting"]) {
      const c = addable.find((x) => x.slug === slug);
      expect(c, `${slug} should be addable via the apikey-env stdio path`).toBeDefined();
      expect(c!.transport).toBe("stdio");
      expect(c!.auth).toBe("apikey");
      expect(typeof c!.apiKeyEnvVar).toBe("string");
      expect((c!.apiKeyEnvVar as string).length).toBeGreaterThan(0);
      expect(typeof c!.command).toBe("string");
      expect(() => toAddPayload(c!)).toThrow(/API key/i);
    }
  });

  it("offers the no-auth remotes twilio docs MCP (Phase 3c) + context7 (Increment A)", () => {
    // twilio re-probed 2026-06-15 → 200 anonymous (auth:none); context7 re-probed
    // 2026-06-16 → 200 anonymous (auth:none, key optional). The non-oauth remote
    // Add path admits both. Both are read-only.
    for (const slug of ["twilio", "context7"]) {
      const c = addable.find((x) => x.slug === slug);
      expect(c, `${slug} should be addable`).toBeDefined();
      expect(["http", "sse"]).toContain(c!.transport);
      expect(c!.auth).toBe("none");
      expect(typeof c!.endpoint).toBe("string");
      expect((c!.endpoint as string).trim().length).toBeGreaterThan(0);
    }
  });

  it("never offers a reserved slug", () => {
    for (const c of addable) {
      expect(RESERVED).not.toContain(c.slug);
    }
  });

  it("includes the verified auth:none stdio servers and excludes command-less stdio (Phase 3a)", () => {
    const slugs = new Set(addable.map((c) => c.slug));
    // playwright + the 5 MCP reference servers carry verified commands → one-click.
    for (const s of [
      "playwright",
      "fetch",
      "git",
      "memory",
      "sequentialthinking",
      "time",
      // Increment A (2026-06-16): youtube-transcript flipped apikey→none (no key).
      "youtube-transcript",
    ]) {
      expect(slugs.has(s)).toBe(true);
    }
    // Phase 4: the Shopify Dev MCP (npx @shopify/dev-mcp, auth:none) is one-click.
    expect(slugs.has("shopify")).toBe(true);
    // obsidian/inkwell are stdio+none but have NO verified command → coming-soon.
    expect(slugs.has("obsidian")).toBe(false);
    expect(slugs.has("inkwell")).toBe(false);
    // Every addable stdio entry actually carries a launch command.
    for (const c of addable.filter((c) => c.transport === "stdio")) {
      expect(typeof c.command).toBe("string");
      expect((c.command as string).length).toBeGreaterThan(0);
    }
  });

  it("excludes needs-endpoint connectors; addable static remotes have an endpoint", () => {
    expect(addable.some((c) => c.maturity === "needs-endpoint")).toBe(false);
    // Static remote addable always carry an endpoint; stdio addable have none
    // (command-based) and per-store templated remotes resolve their URL at Add
    // time, so `endpoint === null` is expected for those — not a defect.
    for (const c of addable.filter(
      (c) =>
        c.transport !== "stdio" &&
        !(typeof c.endpointTemplate === "string" && c.endpointTemplate.includes("{")),
    )) {
      expect(c.endpoint).not.toBeNull();
    }
  });

  it("includes both http and sse addable transports", () => {
    expect(addable.some((c) => c.transport === "http")).toBe(true);
    // make is an sse connector with a real endpoint → addable.
    expect(addable.some((c) => c.transport === "sse")).toBe(true);
    expect(addable.some((c) => c.slug === "make")).toBe(true);
  });
});

describe("connectorCatalog — comingSoonConnectors", () => {
  const comingSoon = comingSoonConnectors();

  it("are all non-addable", () => {
    for (const c of comingSoon) {
      expect(isAddable(c)).toBe(false);
    }
  });

  it("are all non-reserved", () => {
    for (const c of comingSoon) {
      expect(isReserved(c.slug)).toBe(false);
      expect(RESERVED).not.toContain(c.slug);
    }
  });

  it("each entry is non-addable for a real reason (the inverse of the isAddable gate)", () => {
    for (const c of comingSoon) {
      if (c.transport === "stdio") {
        // A stdio row is coming-soon iff it lacks a verified command OR needs a
        // key (apikey/oauth — no per-entry env-key wiring yet, a follow-up).
        const noCommand = !(
          typeof c.command === "string" && c.command.trim().length > 0
        );
        expect(noCommand || c.auth !== "none").toBe(true);
      } else {
        const noEndpoint =
          c.endpoint === null ||
          (typeof c.endpoint === "string" && c.endpoint.trim().length === 0);
        const notOauth = c.auth !== "oauth";
        const noDcr = c.dcr !== true;
        // Missing endpoint, apikey (no gallery key path yet — e.g. exa), OR
        // oauth-without-DCR (no anonymous-DCR challenge — Google, pipedream). A
        // no-auth remote WITH an endpoint is addable (Phase 3c), so any no-auth
        // coming-soon remote is endpoint-less → caught by noEndpoint.
        expect(noEndpoint || notOauth || noDcr).toBe(true);
      }
    }
  });

  it("includes the null-endpoint http connectors (e.g. ayrshare, postiz)", () => {
    const slugs = new Set(comingSoon.map((c) => c.slug));
    // These are real, http-transport, beta/stable rows whose endpoint is null
    // (per-user-keyed URL) — non-addable in v1, so they live in coming-soon.
    expect(slugs.has("ayrshare")).toBe(true);
    expect(slugs.has("postiz")).toBe(true);
  });

  it("addable and coming-soon are disjoint and cover all non-reserved connectors", () => {
    const addable = addableConnectors();
    const nonReserved = CONNECTOR_CATALOG.filter((c) => !isReserved(c.slug));
    const addableSlugs = new Set(addable.map((c) => c.slug));
    const comingSlugs = new Set(comingSoon.map((c) => c.slug));
    // Disjoint.
    for (const s of addableSlugs) expect(comingSlugs.has(s)).toBe(false);
    // Union covers every non-reserved connector.
    expect(addable.length + comingSoon.length).toBe(nonReserved.length);
  });
});

describe("connectorCatalog — toAddPayload", () => {
  it("maps an OAuth http connector to the canonical { type, url, auth } shape", () => {
    const notion = CONNECTOR_CATALOG.find((c) => c.slug === "notion")!;
    const payload = toAddPayload(notion);
    expect(payload.name).toBe("notion");
    expect(payload.entry.type).toBe("http");
    expect(payload.entry.url).toMatch(/^https:\/\//);
    expect(payload.entry.url).toBe(notion.endpoint);
    expect(payload.entry.auth).toBe("oauth");
  });

  it("DOES stamp auth:oauth on an sse OAuth connector (P1a — sse now carries the authProvider)", () => {
    const make = CONNECTOR_CATALOG.find((c) => c.slug === "make")!;
    expect(make.transport).toBe("sse");
    expect(isAddable(make)).toBe(true);
    const payload = toAddPayload(make);
    expect(payload.entry.type).toBe("sse");
    expect(payload.entry.url).toMatch(/^https:\/\//);
    expect(payload.entry.auth).toBe("oauth");
  });

  it("maps a no-auth remote to { type, url } with NO oauth marker (Phase 3c)", () => {
    const twilio = CONNECTOR_CATALOG.find((c) => c.slug === "twilio")!;
    expect(twilio.auth).toBe("none");
    expect(isAddable(twilio)).toBe(true);
    const payload = toAddPayload(twilio);
    expect(payload.name).toBe("twilio");
    expect(payload.entry.type).toBe("http");
    expect(payload.entry.url).toMatch(/^https:\/\//);
    expect(payload.entry.url).toBe(twilio.endpoint);
    // a no-auth remote carries NO authProvider → no oauth marker written.
    expect(payload.entry.auth).toBeUndefined();
  });

  it("THROWS for an apikey connector even though it is addable (routes via the key dialog, not this mapper)", () => {
    // Increment B (T1): exa is addable (apikey-header gallery path) but toAddPayload
    // has no credential slot, so it must throw — the gallery routes apikey adds to
    // the prefilled AddMcpDialog instead.
    const exa = CONNECTOR_CATALOG.find((c) => c.slug === "exa")!;
    expect(exa.auth).toBe("apikey");
    expect(isAddable(exa)).toBe(true);
    expect(() => toAddPayload(exa)).toThrow(/API key/i);
  });

  it("throws for an oauth connector that issues no anonymous-DCR challenge (dcr:false)", () => {
    const gcal = CONNECTOR_CATALOG.find((c) => c.slug === "google-calendar")!;
    expect(gcal.auth).toBe("oauth");
    expect(gcal.dcr).toBe(false);
    expect(isAddable(gcal)).toBe(false);
    expect(() => toAddPayload(gcal)).toThrow();
  });

  it("maps a stdio connector to the canonical { command, args } shape (no url/type/auth)", () => {
    const playwright = CONNECTOR_CATALOG.find((c) => c.slug === "playwright")!;
    expect(playwright.transport).toBe("stdio");
    expect(isAddable(playwright)).toBe(true);
    const payload = toAddPayload(playwright);
    expect(payload.name).toBe("playwright");
    expect(payload.entry.command).toBe("npx");
    expect(payload.entry.args).toEqual(["@playwright/mcp@latest"]);
    expect(payload.entry.type).toBeUndefined();
    expect(payload.entry.url).toBeUndefined();
    expect(payload.entry.auth).toBeUndefined();
  });

  it("every addable connector produces a valid payload (remote → https url+transport+oauth; stdio → command)", () => {
    // Per-store templated remotes resolve via toAddPayloadWithDomain, and apikey
    // connectors route via the prefilled AddMcpDialog — toAddPayload throws for
    // BOTH by design, so skip them here (covered by their own throw tests).
    for (const c of addableConnectors().filter((c) => !requiresStoreDomain(c) && c.auth !== "apikey")) {
      const payload = toAddPayload(c);
      expect(payload.name).toBe(c.slug);
      if (c.transport === "stdio") {
        expect(payload.entry.command).toBe(c.command);
        expect((payload.entry.command as string).length).toBeGreaterThan(0);
        expect(payload.entry.url).toBeUndefined();
        expect(payload.entry.auth).toBeUndefined();
      } else {
        expect(payload.entry.url).toBe(c.endpoint);
        expect(payload.entry.url).toMatch(/^https:\/\//);
        expect(["http", "sse"]).toContain(payload.entry.type);
        // oauth remote → "oauth" marker; no-auth remote (Phase 3c) → no marker.
        if (c.auth === "oauth") expect(payload.entry.auth).toBe("oauth");
        else expect(payload.entry.auth).toBeUndefined();
      }
    }
  });

  it("throws when given a non-addable connector", () => {
    const needsEndpoint = CONNECTOR_CATALOG.find(
      (c) => c.maturity === "needs-endpoint",
    )!;
    expect(() => toAddPayload(needsEndpoint)).toThrow();
  });
});

describe("connectorCatalog — per-store templated connectors (Phase 4)", () => {
  const storefront = CONNECTOR_CATALOG.find((c) => c.slug === "shopify-storefront")!;

  it("shopify-storefront is a templated no-auth remote and IS addable", () => {
    expect(storefront).toBeDefined();
    expect(storefront.transport).toBe("http");
    expect(storefront.auth).toBe("none");
    expect(storefront.endpoint).toBeNull();
    expect(storefront.endpointTemplate).toContain("{shop}");
    expect(requiresStoreDomain(storefront)).toBe(true);
    expect(isAddable(storefront)).toBe(true);
  });

  it("normalizeStoreDomain handles bare handle, full domain, protocol and path", () => {
    expect(normalizeStoreDomain("my-store")).toBe("my-store.myshopify.com");
    expect(normalizeStoreDomain("my-store.myshopify.com")).toBe("my-store.myshopify.com");
    expect(normalizeStoreDomain("https://my-store.myshopify.com/")).toBe(
      "my-store.myshopify.com",
    );
    expect(normalizeStoreDomain("HTTPS://My-Store.myshopify.com/api/mcp")).toBe(
      "my-store.myshopify.com",
    );
    expect(normalizeStoreDomain("")).toBeNull();
    expect(normalizeStoreDomain("   ")).toBeNull();
  });

  it("resolveStoreEndpoint fills the {shop} placeholder with the normalized host", () => {
    expect(resolveStoreEndpoint("https://{shop}/api/mcp", "my-store")).toBe(
      "https://my-store.myshopify.com/api/mcp",
    );
    expect(
      resolveStoreEndpoint("https://{shop}/api/mcp", "acme.myshopify.com"),
    ).toBe("https://acme.myshopify.com/api/mcp");
    expect(resolveStoreEndpoint("https://{shop}/api/mcp", "")).toBeNull();
  });

  it("toAddPayloadWithDomain resolves the entry; toAddPayload throws for templated", () => {
    const payload = toAddPayloadWithDomain(storefront, "my-store");
    expect(payload.name).toBe("shopify-storefront");
    expect(payload.entry.type).toBe("http");
    expect(payload.entry.url).toBe("https://my-store.myshopify.com/api/mcp");
    expect(payload.entry.auth).toBeUndefined(); // no-auth → no marker
    // The one-shot mapper refuses a templated entry (callers must prompt).
    expect(() => toAddPayload(storefront)).toThrow();
    // An invalid domain throws.
    expect(() => toAddPayloadWithDomain(storefront, "")).toThrow();
  });

  it("requiresStoreDomain is false for a static remote and a stdio entry", () => {
    const notion = CONNECTOR_CATALOG.find((c) => c.slug === "notion")!;
    const playwright = CONNECTOR_CATALOG.find((c) => c.slug === "playwright")!;
    expect(requiresStoreDomain(notion)).toBe(false);
    expect(requiresStoreDomain(playwright)).toBe(false);
  });
});

describe("connectorCatalog — dedupeAgainstInstalled", () => {
  it("removes a catalog entry whose slug already appears in installed servers", () => {
    const addable = addableConnectors();
    expect(addable.some((c) => c.slug === "notion")).toBe(true);
    const deduped = dedupeAgainstInstalled(addable, ["notion"]);
    expect(deduped.some((c) => c.slug === "notion")).toBe(false);
    expect(deduped.length).toBe(addable.length - 1);
  });

  it("matches case-insensitively on slug AND name", () => {
    const addable = addableConnectors();
    // Notion's display name is "Notion"; match against the name in mixed case.
    const byName = dedupeAgainstInstalled(addable, ["NOTION"]);
    expect(byName.some((c) => c.slug === "notion")).toBe(false);
  });

  it("returns the input unchanged when nothing is installed", () => {
    const addable = addableConnectors();
    expect(dedupeAgainstInstalled(addable, [])).toEqual(addable);
  });
});

describe("connectorCatalog — connectorsByCategory", () => {
  it("groups entries and preserves first-seen category order", () => {
    const sample: ConnectorCatalogEntry[] = [
      { ...CONNECTOR_CATALOG[0], category: "Beta" },
      { ...CONNECTOR_CATALOG[0], slug: "x", category: "Alpha" },
      { ...CONNECTOR_CATALOG[0], slug: "y", category: "Beta" },
      { ...CONNECTOR_CATALOG[0], slug: "z", category: "Alpha" },
    ];
    const grouped = connectorsByCategory(sample);
    expect(grouped.map((g) => g.category)).toEqual(["Beta", "Alpha"]);
    expect(grouped[0].entries.map((e) => e.slug)).toEqual([
      CONNECTOR_CATALOG[0].slug,
      "y",
    ]);
    expect(grouped[1].entries.map((e) => e.slug)).toEqual(["x", "z"]);
  });

  it("every grouped entry retains its category and total count is preserved", () => {
    const grouped = connectorsByCategory(CONNECTOR_CATALOG);
    const total = grouped.reduce((n, g) => n + g.entries.length, 0);
    expect(total).toBe(CONNECTOR_CATALOG.length);
    for (const g of grouped) {
      for (const e of g.entries) {
        expect(e.category).toBe(g.category);
      }
    }
  });
});
