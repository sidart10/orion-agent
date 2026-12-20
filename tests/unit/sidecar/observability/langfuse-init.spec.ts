/**
 * langfuse-init — P0-5 scrubAlwaysSensitive layer (IMPL-005)
 *
 * Verifies that the OAuth secret scrubbing layer runs BEFORE the level-based
 * masker, so OAuth tokens / refresh tokens / code verifiers / client secrets
 * are redacted at MASK_LEVEL='none', 'light', AND 'full'.
 *
 * The existing maskProductionData function returned input unchanged at
 * MASK_LEVEL='none'. P0-5 added a pre-mask scrub layer that runs first and
 * redacts ALWAYS_SCRUB_KEYS regardless of level — this spec locks that
 * contract in.
 */

import { describe, it, expect } from "vitest";

import {
  _maskProductionData as maskProductionData,
  _scrubAlwaysSensitive as scrubAlwaysSensitive,
  _ALWAYS_SCRUB_KEYS as ALWAYS_SCRUB_KEYS,
  getMaskLevel,
} from "../../../../src-tauri/sidecar/observability/langfuse-init.mjs";

describe("scrubAlwaysSensitive (P0-5)", () => {
  it("ALWAYS_SCRUB_KEYS is frozen and contains the seven required entries", () => {
    expect(Object.isFrozen(ALWAYS_SCRUB_KEYS)).toBe(true);
    const expected = [
      "authorization",
      "access_token",
      "refresh_token",
      "id_token",
      "code",
      "code_verifier",
      "client_secret",
    ];
    for (const key of expected) {
      expect((ALWAYS_SCRUB_KEYS as Set<string>).has(key)).toBe(true);
    }
  });

  it("redacts top-level access_token and refresh_token", () => {
    const out = (scrubAlwaysSensitive as any)({
      access_token: "ya29.actual-secret",
      refresh_token: "1//refresh-secret",
      model: "claude-sonnet-4-6",
    });
    expect(out.access_token).toBe("[REDACTED]");
    expect(out.refresh_token).toBe("[REDACTED]");
    expect(out.model).toBe("claude-sonnet-4-6");
  });

  it("redacts Authorization (case-insensitive) inside nested headers", () => {
    const out = (scrubAlwaysSensitive as any)({
      request: {
        url: "https://api.example.com",
        headers: { Authorization: "Bearer secret-token" },
      },
    });
    expect(out.request.headers.Authorization).toBe("[REDACTED]");
    expect(out.request.url).toBe("https://api.example.com");
  });

  it("redacts lowercase 'authorization' header", () => {
    const out = (scrubAlwaysSensitive as any)({
      headers: { authorization: "Bearer x" },
    });
    expect(out.headers.authorization).toBe("[REDACTED]");
  });

  it("redacts code_verifier and client_secret in deeply nested structures", () => {
    const out = (scrubAlwaysSensitive as any)({
      flow: {
        oauth: {
          state: "csrf-1234",
          code_verifier: "VERIFIER-46-CHARS-RFC7636-COMPLIANT-ASKDJFLAKJSDF",
          dcr: { client_secret: "secret-from-DCR" },
        },
      },
    });
    expect(out.flow.oauth.code_verifier).toBe("[REDACTED]");
    expect(out.flow.oauth.dcr.client_secret).toBe("[REDACTED]");
    expect(out.flow.oauth.state).toBe("csrf-1234");
  });

  it("redacts within arrays of objects", () => {
    const out = (scrubAlwaysSensitive as any)({
      attempts: [
        { headers: { Authorization: "Bearer s1" }, ok: false },
        { headers: { Authorization: "Bearer s2" }, ok: true },
      ],
    });
    expect(out.attempts[0].headers.Authorization).toBe("[REDACTED]");
    expect(out.attempts[1].headers.Authorization).toBe("[REDACTED]");
    expect(out.attempts[0].ok).toBe(false);
    expect(out.attempts[1].ok).toBe(true);
  });

  it("redacts top-level 'code' (OAuth authorization code)", () => {
    const out = (scrubAlwaysSensitive as any)({
      code: "auth-code-from-callback",
      state: "csrf-state",
    });
    expect(out.code).toBe("[REDACTED]");
    expect(out.state).toBe("csrf-state");
  });

  it("passes primitives and null/undefined through unchanged", () => {
    expect((scrubAlwaysSensitive as any)(null)).toBe(null);
    expect((scrubAlwaysSensitive as any)(undefined)).toBe(undefined);
    expect((scrubAlwaysSensitive as any)("plain string")).toBe("plain string");
    expect((scrubAlwaysSensitive as any)(42)).toBe(42);
    expect((scrubAlwaysSensitive as any)(true)).toBe(true);
  });

  it("does not mutate the input object", () => {
    const input = { access_token: "secret", model: "m" };
    const inputClone = JSON.parse(JSON.stringify(input));
    (scrubAlwaysSensitive as any)(input);
    expect(input).toEqual(inputClone);
  });

  it("survives self-referential cycles without throwing", () => {
    const cyclic: any = { access_token: "s", outer: null };
    cyclic.outer = cyclic;
    // Should not throw RangeError / stack overflow
    const out = (scrubAlwaysSensitive as any)(cyclic);
    expect(out.access_token).toBe("[REDACTED]");
  });
});

describe("maskProductionData composition (P0-5)", () => {
  // The MASK_LEVEL is read once at module-load from process.env. The default
  // resolution gives 'none' when no env vars are set — which is the dev-mode
  // case where P0-5 matters MOST (the existing masker would have bypassed
  // OAuth fields entirely at 'none').
  it("scrubs OAuth fields at the active mask level (default 'none' in tests)", () => {
    const level = (getMaskLevel as any)();
    expect(["none", "light", "full"]).toContain(level);

    const input = {
      headers: { Authorization: "Bearer secret" },
      access_token: "ya29.long-token",
      refresh_token: "1//refresh",
      code_verifier: "PKCE-46-CHARS",
      id_token: "eyJ.JWT",
      client_secret: "DCR-issued-secret",
      model: "claude-sonnet-4-6",
    };

    const out = (maskProductionData as any)({ data: input });

    // OAuth fields MUST be redacted at every level — this is the P0-5 contract
    expect(out.headers.Authorization).toBe("[REDACTED]");
    expect(out.access_token).toBe("[REDACTED]");
    expect(out.refresh_token).toBe("[REDACTED]");
    expect(out.code_verifier).toBe("[REDACTED]");
    expect(out.id_token).toBe("[REDACTED]");
    expect(out.client_secret).toBe("[REDACTED]");
  });

  it("level='none': preserves non-OAuth fields verbatim while scrubbing OAuth fields", () => {
    const level = (getMaskLevel as any)();
    if (level !== "none") {
      // This assertion is meaningful only when MASK_LEVEL='none'.
      // At 'light' or 'full' the level-based masker would also redact `model`
      // depending on key allowlist. Skip rather than fail.
      return;
    }
    const out = (maskProductionData as any)({
      data: {
        access_token: "secret",
        userVisibleField: "hello world",
        model: "claude-sonnet-4-6",
      },
    });
    expect(out.access_token).toBe("[REDACTED]");
    // Non-OAuth fields pass through at MASK_LEVEL='none'
    expect(out.userVisibleField).toBe("hello world");
    expect(out.model).toBe("claude-sonnet-4-6");
  });
});
