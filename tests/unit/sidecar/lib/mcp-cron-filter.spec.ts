/**
 * mcp-cron-filter — shared cron/autopilot OAuth+HTTP filter helper
 *
 * IMPL-005 P0-14 (sixth-pass premortem). Single source of truth for which
 * MCP servers can run in browser-absent execution contexts (cron + autopilot
 * dispatch). Both `cron/context.mjs` and `autopilot/dispatcher.mjs` import
 * this — drift between the two paths reintroduces the autopilot bypass bug.
 */

import { describe, it, expect, vi } from "vitest";

import { filterCronUnsafeServers } from "../../../../src-tauri/sidecar/lib/mcp-cron-filter.mjs";

describe("filterCronUnsafeServers", () => {
  it("passes stdio-only configs through unchanged (no OAuth/HTTP risk)", () => {
    const input = {
      filesystem: { command: "npx", args: ["-y", "@mcp/filesystem"] },
      github: {
        command: "npx",
        args: ["-y", "@mcp/github"],
        env: { GITHUB_TOKEN: "tok" },
      },
    };

    const log = vi.fn();
    const { filtered, removed } = (filterCronUnsafeServers as any)(input, log);

    expect(removed).toEqual([]);
    expect(Object.keys(filtered)).toEqual(["filesystem", "github"]);
    expect(log).not.toHaveBeenCalled();
  });

  it("drops OAuth-flagged HTTP server (auth: 'oauth')", () => {
    const input = {
      filesystem: { command: "npx", args: ["-y", "@mcp/filesystem"] },
      linear: { url: "https://mcp.linear.app/sse", auth: "oauth" },
    };

    const log = vi.fn();
    const { filtered, removed } = (filterCronUnsafeServers as any)(input, log);

    expect(removed).toEqual(["linear"]);
    expect(Object.keys(filtered)).toEqual(["filesystem"]);
    expect(log).toHaveBeenCalledTimes(1);
    expect((log.mock.calls[0][0] as string)).toMatch(
      /Removed 1 HTTP\/OAuth server/i,
    );
    expect((log.mock.calls[0][0] as string)).toContain("linear");
  });

  it("drops plain HTTP server (no oauth flag) — broader-than-D5 default-deny", () => {
    const input = {
      stdio_safe: { command: "npx", args: ["-y", "@mcp/safe"] },
      http_no_oauth: { url: "https://example.com/mcp" },
    };

    const log = vi.fn();
    const { filtered, removed } = (filterCronUnsafeServers as any)(input, log);

    expect(removed).toEqual(["http_no_oauth"]);
    expect(Object.keys(filtered)).toEqual(["stdio_safe"]);
  });

  it("drops servers with object-form oauth flag (oauth.enabled !== false)", () => {
    const input = {
      ok: { command: "x" },
      bad1: { url: "https://a", oauth: { enabled: true } },
      bad2: { url: "https://b", oauth: {} }, // implicit-enabled (per cron-filter rule)
      cronOk: { url: "https://c", oauth: { enabled: false } }, // explicit disabled — STILL dropped (broader rule)
    };

    const { filtered, removed } = (filterCronUnsafeServers as any)(input);

    // cronOk gets dropped because the broader rule denies any HTTP regardless of
    // oauth flag (intentional — see helper JSDoc).
    expect(removed.sort()).toEqual(["bad1", "bad2", "cronOk"]);
    expect(Object.keys(filtered)).toEqual(["ok"]);
  });

  it("returns empty filter+removed when input is null/undefined/non-object", () => {
    expect((filterCronUnsafeServers as any)(null)).toEqual({
      filtered: {},
      removed: [],
    });
    expect((filterCronUnsafeServers as any)(undefined)).toEqual({
      filtered: {},
      removed: [],
    });
    expect((filterCronUnsafeServers as any)("not-an-object")).toEqual({
      filtered: {},
      removed: [],
    });
  });

  it("handles all-stdio map without invoking the logger", () => {
    const input = { a: { command: "x" }, b: { command: "y" } };
    const log = vi.fn();
    const { filtered, removed } = (filterCronUnsafeServers as any)(input, log);
    expect(removed).toEqual([]);
    expect(Object.keys(filtered).sort()).toEqual(["a", "b"]);
    expect(log).not.toHaveBeenCalled();
  });

  it("returns a string[] of removed names sorted alphabetically (deterministic logs)", () => {
    const input = {
      zeta: { url: "https://z", auth: "oauth" },
      alpha: { url: "https://a", auth: "oauth" },
      mid: { command: "x" },
      beta: { url: "https://b", auth: "oauth" },
    };
    const { filtered, removed } = (filterCronUnsafeServers as any)(input);
    expect(removed).toEqual(["alpha", "beta", "zeta"]);
    expect(Object.keys(filtered)).toEqual(["mid"]);
  });

  it("respects explicit cronSafe: true opt-in (escape hatch)", () => {
    const input = {
      cron_safe_http: { url: "https://public-api", cronSafe: true },
      regular_http: { url: "https://other" },
    };
    const { filtered, removed } = (filterCronUnsafeServers as any)(input);
    expect(removed).toEqual(["regular_http"]);
    expect(Object.keys(filtered)).toEqual(["cron_safe_http"]);
  });
});

describe("filterCronUnsafeServers — post-helper-refactor regression fence", () => {
  // These cases pin the behavior of filterCronUnsafeServers after the
  // OAuth-eligibility refactor (lite-plan
  // mcp-oauth-eligibility-shared-helper-2026-05-11). They ensure the
  // cron-filter still strips the same configs even though its internal OAuth
  // check now delegates to the shared helper at lib/mcp-oauth-eligibility.mjs.
  it("(a) canonical { auth: 'oauth' } is still stripped via shared helper", () => {
    const input = {
      ok: { command: "node" },
      bad: { auth: "oauth", url: "https://x" },
    };
    const { filtered, removed } = (filterCronUnsafeServers as any)(input);
    expect(removed).toEqual(["bad"]);
    expect(Object.keys(filtered)).toEqual(["ok"]);
  });

  it("(b) canonical { command: 'node' } stdio still passes through", () => {
    const input = { local: { command: "node", args: ["server.mjs"] } };
    const { filtered, removed } = (filterCronUnsafeServers as any)(input);
    expect(removed).toEqual([]);
    expect(Object.keys(filtered)).toEqual(["local"]);
  });

  it("(c) { cronSafe: true, url: '...' } still passes through (opt-in honored)", () => {
    const input = { ok: { cronSafe: true, url: "https://x" } };
    const { filtered, removed } = (filterCronUnsafeServers as any)(input);
    expect(removed).toEqual([]);
    expect(Object.keys(filtered)).toEqual(["ok"]);
  });

  it("(d) URL-default-deny path: { url: '...' } with no OAuth flag is still stripped", () => {
    const input = { http_only: { url: "https://x" } };
    const { filtered, removed } = (filterCronUnsafeServers as any)(input);
    expect(removed).toEqual(["http_only"]);
    expect(Object.keys(filtered)).toEqual([]);
  });

  it("(e) divergence-row 4 { oauth: false, url: '...' } still stripped via URL default-deny", () => {
    // isOAuthEligible returns false (explicit opt-out), but the URL
    // default-deny in isCronUnsafe still trips and strips the server.
    const input = { http_optout: { oauth: false, url: "https://x" } };
    const { filtered, removed } = (filterCronUnsafeServers as any)(input);
    expect(removed).toEqual(["http_optout"]);
    expect(Object.keys(filtered)).toEqual([]);
  });

  it("divergence-row 3 { oauth: { enabled: undefined }, url: '...' } still stripped (URL default-deny)", () => {
    // isOAuthEligible NOW returns false post-refactor (R1 intended behavior
    // change), but cron-filter's URL default-deny still strips it. Net cron
    // behavior unchanged for this config.
    const input = {
      ambiguous: { oauth: { enabled: undefined }, url: "https://x" },
    };
    const { filtered, removed } = (filterCronUnsafeServers as any)(input);
    expect(removed).toEqual(["ambiguous"]);
    expect(Object.keys(filtered)).toEqual([]);
  });
});
