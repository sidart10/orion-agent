/**
 * mcp-oauth-eligibility — shared OAuth-eligibility predicate
 *
 * Ground-truth predicate for "is this MCP server config OAuth-eligible?"
 * Replaces three divergent inline predicates that previously produced a silent
 * half-bug where the same MCP config yielded different answers across UI
 * status, cron filtering, and transport wrapping.
 *
 * Locked semantic (D1 in lite-plan mcp-oauth-eligibility-shared-helper-2026-05-11):
 * sdk-runner's strict form. A config without explicit OAuth markers is NOT
 * OAuth-eligible. Explicit `oauth: false` always wins as opt-out.
 *
 * These tests fence the divergence-table rows verbatim from planning-context.md.
 */

import { describe, it, expect } from "vitest";

import {
  isOAuthEligible,
  requiresBrowserFlow,
} from "../../../../src-tauri/sidecar/lib/mcp-oauth-eligibility.mjs";

describe("isOAuthEligible — divergence-table coverage", () => {
  // Row 1: { auth: "oauth" } — canonical OAuth, no URL gate at this layer.
  it("returns true for { auth: 'oauth' } even without url", () => {
    expect((isOAuthEligible as any)({ auth: "oauth" })).toBe(true);
  });

  // Row 2: { auth: "oauth", url: "https://x" } — canonical HTTP OAuth.
  it("returns true for { auth: 'oauth', url: '...' }", () => {
    expect(
      (isOAuthEligible as any)({ auth: "oauth", url: "https://mcp.example.com" }),
    ).toBe(true);
  });

  // Row 3 (CRITICAL): { oauth: { enabled: undefined }, url: "..." } — the
  // silent half-bug fix. Pre-refactor: cron-filter + external-mcp-manager
  // returned true (permissive `enabled !== false`); sdk-runner returned false
  // (strict `enabled === true`). Now all three agree: false.
  it("returns false for { oauth: { enabled: undefined } } (silent half-bug fix; D1 strict semantic)", () => {
    expect(
      (isOAuthEligible as any)({
        oauth: { enabled: undefined },
        url: "https://mcp.example.com",
      }),
    ).toBe(false);
  });

  // Row 4: { oauth: false, url: "..." } — explicit opt-out wins.
  // Note: cron-filter's URL default-deny used to make this return true at the
  // *cron* layer; under the refactor isOAuthEligible returns false here and
  // the URL default-deny is layered separately in isCronUnsafe.
  it("returns false for { oauth: false } even with url (explicit opt-out wins)", () => {
    expect(
      (isOAuthEligible as any)({ oauth: false, url: "https://mcp.example.com" }),
    ).toBe(false);
  });

  // Row 5: { oauth: { enabled: true } } — canonical object form.
  it("returns true for { oauth: { enabled: true } }", () => {
    expect((isOAuthEligible as any)({ oauth: { enabled: true } })).toBe(true);
  });

  // Row 6: { url: "..." } (HTTP transport, no oauth flag) — eligibility-pure
  // says false. Cron-filter layers a URL default-deny on top for browser-flow
  // detection, but eligibility itself is no.
  it("returns false for { url: '...' } with no OAuth flag (eligibility-pure)", () => {
    expect((isOAuthEligible as any)({ url: "https://mcp.example.com" })).toBe(
      false,
    );
  });

  // Legacy boolean form.
  it("returns true for { oauth: true }", () => {
    expect((isOAuthEligible as any)({ oauth: true })).toBe(true);
  });
});

describe("isOAuthEligible — edge cases", () => {
  it("returns false for null", () => {
    expect((isOAuthEligible as any)(null)).toBe(false);
  });

  it("returns false for undefined", () => {
    expect((isOAuthEligible as any)(undefined)).toBe(false);
  });

  it("returns false for {}", () => {
    expect((isOAuthEligible as any)({})).toBe(false);
  });

  it("returns false for non-object input (string)", () => {
    expect((isOAuthEligible as any)("oauth")).toBe(false);
  });

  it("returns false for non-object input (number)", () => {
    expect((isOAuthEligible as any)(42)).toBe(false);
  });

  it("returns false for non-object input (array — typeof object but not config-shaped)", () => {
    // Arrays are typeof 'object'; predicate should treat them as no-OAuth-markers.
    expect((isOAuthEligible as any)(["oauth"])).toBe(false);
  });
});

describe("requiresBrowserFlow — divergence-table coverage", () => {
  // Row 1: { auth: "oauth" } — OAuth declared, no url. OAuth wins → true.
  it("returns true for { auth: 'oauth' } (OAuth without url)", () => {
    expect((requiresBrowserFlow as any)({ auth: "oauth" })).toBe(true);
  });

  // Row 2: { auth: "oauth", url: "..." } — OAuth + HTTP.
  it("returns true for { auth: 'oauth', url: '...' }", () => {
    expect(
      (requiresBrowserFlow as any)({
        auth: "oauth",
        url: "https://mcp.example.com",
      }),
    ).toBe(true);
  });

  // Row 3: { oauth: { enabled: undefined }, url: "..." } — not OAuth, but
  // has url → URL default-deny tips it true (browser-flow superset).
  it("returns true for { oauth: { enabled: undefined }, url: '...' } via URL default-deny", () => {
    expect(
      (requiresBrowserFlow as any)({
        oauth: { enabled: undefined },
        url: "https://mcp.example.com",
      }),
    ).toBe(true);
  });

  // Row 4: { oauth: false, url: "..." } — explicit opt-out from OAuth, but
  // URL default-deny still tips browser-flow true.
  it("returns true for { oauth: false, url: '...' } via URL default-deny (opt-out is OAuth-scope only)", () => {
    expect(
      (requiresBrowserFlow as any)({
        oauth: false,
        url: "https://mcp.example.com",
      }),
    ).toBe(true);
  });

  // Row 5: { oauth: { enabled: true } } — OAuth eligible, no url. True.
  it("returns true for { oauth: { enabled: true } }", () => {
    expect((requiresBrowserFlow as any)({ oauth: { enabled: true } })).toBe(
      true,
    );
  });

  // Row 6: { url: "..." } (HTTP, no oauth flag) — URL default-deny → true.
  it("returns true for { url: '...' } via URL default-deny", () => {
    expect(
      (requiresBrowserFlow as any)({ url: "https://mcp.example.com" }),
    ).toBe(true);
  });
});

describe("requiresBrowserFlow — stdio + cronSafe edges", () => {
  it("returns false for { command: 'node' } (stdio short-circuits, no url)", () => {
    expect((requiresBrowserFlow as any)({ command: "node" })).toBe(false);
  });

  it("returns false for { command: 'node', url: '...' } (stdio short-circuits even with url)", () => {
    expect(
      (requiresBrowserFlow as any)({
        command: "node",
        url: "https://mcp.example.com",
      }),
    ).toBe(false);
  });

  it("returns false for { command: 'node', auth: 'oauth' } (stdio short-circuits even with OAuth)", () => {
    expect(
      (requiresBrowserFlow as any)({ command: "node", auth: "oauth" }),
    ).toBe(false);
  });

  it("returns false for { url: '...', cronSafe: true } (cronSafe opt-in)", () => {
    expect(
      (requiresBrowserFlow as any)({
        url: "https://mcp.example.com",
        cronSafe: true,
      }),
    ).toBe(false);
  });

  it("returns false for null/undefined/{}", () => {
    expect((requiresBrowserFlow as any)(null)).toBe(false);
    expect((requiresBrowserFlow as any)(undefined)).toBe(false);
    expect((requiresBrowserFlow as any)({})).toBe(false);
  });
});
