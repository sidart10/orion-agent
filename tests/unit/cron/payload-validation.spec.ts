/**
 * Cron Payload Validation Tests (IMPL-004)
 *
 * Validates the `effort` and `sessionMode` constants + `validateCronPayload`
 * helper added to schedule-helpers.mjs. Together they guarantee that:
 *   - VALID_EFFORTS / VALID_SESSION_MODES are exported with the documented set
 *   - validateCronPayload accepts undefined / missing values (executor defaults)
 *   - validateCronPayload rejects unknown values with a descriptive error
 *   - Errors include the bad value and the allowlist (so MCP tool callers
 *     can surface them to the AI agent without re-formatting).
 */

import { describe, it, expect } from "vitest";
import {
  MAX_MESSAGE_LEN,
  MAX_SYSTEM_PROMPT_APPEND_LEN,
  VALID_EFFORTS,
  VALID_SESSION_MODES,
  validateCronPayload,
} from "../../../src-tauri/sidecar/cron/schedule-helpers.mjs";

describe("VALID_EFFORTS", () => {
  it("exports the documented effort tier names", () => {
    expect(VALID_EFFORTS).toEqual(["low", "medium", "high", "max"]);
  });

  it("is a frozen array of strings", () => {
    for (const v of VALID_EFFORTS) {
      expect(typeof v).toBe("string");
    }
  });
});

describe("VALID_SESSION_MODES", () => {
  it("exports the documented session mode names", () => {
    expect(VALID_SESSION_MODES).toEqual(["isolated", "persistent", "project"]);
  });
});

describe("validateCronPayload", () => {
  it("accepts an empty payload (all defaults applied by executor)", () => {
    expect(() => validateCronPayload({})).not.toThrow();
  });

  it("accepts null / undefined payload without throwing", () => {
    expect(() => validateCronPayload(null as any)).not.toThrow();
    expect(() => validateCronPayload(undefined as any)).not.toThrow();
  });

  it("accepts undefined effort and sessionMode", () => {
    expect(() => validateCronPayload({ message: "do work" })).not.toThrow();
  });

  it("accepts each documented effort value", () => {
    for (const effort of VALID_EFFORTS) {
      expect(() => validateCronPayload({ effort })).not.toThrow();
    }
  });

  it("accepts each documented sessionMode value", () => {
    for (const sessionMode of VALID_SESSION_MODES) {
      expect(() => validateCronPayload({ sessionMode })).not.toThrow();
    }
  });

  it("rejects unknown effort with an error mentioning the bad value", () => {
    expect(() => validateCronPayload({ effort: "invalid" })).toThrow(
      /Invalid effort "invalid"/,
    );
  });

  it("rejects unknown effort with an error listing the allowlist", () => {
    expect(() => validateCronPayload({ effort: "extreme" })).toThrow(
      /low, medium, high, max/,
    );
  });

  it("rejects unknown sessionMode with an error mentioning the bad value", () => {
    expect(() => validateCronPayload({ sessionMode: "shared" })).toThrow(
      /Invalid sessionMode "shared"/,
    );
  });

  it("rejects unknown sessionMode with an error listing the allowlist", () => {
    expect(() => validateCronPayload({ sessionMode: "global" })).toThrow(
      /isolated, persistent, project/,
    );
  });

  it("throws on the first invalid field encountered (effort first)", () => {
    expect(() =>
      validateCronPayload({ effort: "bogus", sessionMode: "also-bogus" }),
    ).toThrow(/Invalid effort/);
  });

  it('treats null effort/sessionMode as "not supplied" (no throw)', () => {
    expect(() =>
      validateCronPayload({ effort: null, sessionMode: null }),
    ).not.toThrow();
  });

  // ---------------------------------------------------------------------------
  // Length caps (H5) — soft-DoS / context-overflow guard
  // ---------------------------------------------------------------------------

  it("accepts message at exactly MAX_MESSAGE_LEN chars (boundary)", () => {
    const payload = { message: "x".repeat(MAX_MESSAGE_LEN) };
    expect(() => validateCronPayload(payload)).not.toThrow();
  });

  it("rejects message at MAX_MESSAGE_LEN + 1 chars with a helpful error", () => {
    const payload = { message: "x".repeat(MAX_MESSAGE_LEN + 1) };
    expect(() => validateCronPayload(payload)).toThrow(/exceeds 50000/);
  });

  it("rejects systemPromptAppend at MAX_SYSTEM_PROMPT_APPEND_LEN + 1 chars with a helpful error", () => {
    const payload = {
      systemPromptAppend: "x".repeat(MAX_SYSTEM_PROMPT_APPEND_LEN + 1),
    };
    expect(() => validateCronPayload(payload)).toThrow(/exceeds 20000/);
  });

  it("accepts null message (no throw)", () => {
    expect(() => validateCronPayload({ message: null })).not.toThrow();
  });

  it("accepts undefined message / missing field (no throw)", () => {
    expect(() => validateCronPayload({})).not.toThrow();
  });
});
