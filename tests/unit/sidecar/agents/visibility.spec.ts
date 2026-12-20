/**
 * agents/visibility.mjs — unit tests
 *
 * Part of WFS-agent-visibility-prompt-fix Phase 7.1.
 *
 * Locks the default-policy resolution + the dispatch/pick truth tables that
 * the chat picker and subagent dispatch surfaces depend on:
 *   - explicit valid config value always wins
 *   - built-in allowlist slug (persona)      → 'both'
 *   - built-in non-allowlist slug (helper)   → 'subagent'
 *   - vault/user agent (isBuiltin:false)     → 'both'
 *   - invalid / unknown parsed value         → falls to default policy
 *
 * Source module: src-tauri/sidecar/agents/visibility.mjs
 */

import { describe, it, expect } from "vitest";
import {
  CHAT_ALLOWLIST,
  resolveVisibility,
  isDispatchable,
  isPickable,
} from "../../../../src-tauri/sidecar/agents/visibility.mjs";

describe("agents/visibility — resolveVisibility", () => {
  // ---------------------------------------------------------------------------
  // Explicit valid value wins (regardless of layer / slug)
  // ---------------------------------------------------------------------------

  it("VIS-001: explicit 'chat' is preserved even for a built-in helper slug", () => {
    expect(resolveVisibility("some-helper", "chat", { isBuiltin: true })).toBe(
      "chat",
    );
  });

  it("VIS-002: explicit 'subagent' is preserved even for an allowlist slug", () => {
    expect(resolveVisibility("general", "subagent", { isBuiltin: true })).toBe(
      "subagent",
    );
  });

  it("VIS-003: explicit 'both' is preserved for a vault agent", () => {
    expect(resolveVisibility("my-agent", "both", { isBuiltin: false })).toBe(
      "both",
    );
  });

  // ---------------------------------------------------------------------------
  // Built-in default policy (no/invalid explicit value)
  // ---------------------------------------------------------------------------

  it("VIS-010: built-in non-allowlist slug defaults to 'subagent'", () => {
    expect(resolveVisibility("some-helper", null, { isBuiltin: true })).toBe(
      "subagent",
    );
  });

  it("VIS-011: built-in allowlist slug 'general' defaults to 'both'", () => {
    expect(resolveVisibility("general", null, { isBuiltin: true })).toBe(
      "both",
    );
  });

  it("VIS-012: every allowlist slug defaults to 'both' when built-in", () => {
    for (const slug of CHAT_ALLOWLIST) {
      expect(resolveVisibility(slug, null, { isBuiltin: true })).toBe("both");
    }
  });

  it("VIS-013: built-in slug with undefined parsed value defaults to 'subagent'", () => {
    expect(
      resolveVisibility("some-helper", undefined, { isBuiltin: true }),
    ).toBe("subagent");
  });

  // ---------------------------------------------------------------------------
  // Vault/user default policy
  // ---------------------------------------------------------------------------

  it("VIS-020: vault agent (isBuiltin:false) defaults to 'both'", () => {
    expect(resolveVisibility("my-agent", null, { isBuiltin: false })).toBe(
      "both",
    );
  });

  it("VIS-021: vault agent on an allowlist slug name still defaults to 'both'", () => {
    // The allowlist only governs the BUILT-IN layer; a vault agent that
    // happens to share an allowlist slug still falls to the vault default.
    expect(resolveVisibility("general", null, { isBuiltin: false })).toBe(
      "both",
    );
  });

  it("VIS-022: missing opts object defaults to vault behaviour ('both')", () => {
    // resolveVisibility(slug, parsed) — opts defaults to {}, isBuiltin
    // undefined (falsy) → vault default.
    expect(resolveVisibility("my-agent", null)).toBe("both");
  });

  // ---------------------------------------------------------------------------
  // Invalid / unknown parsed value falls THROUGH to the default policy
  // ---------------------------------------------------------------------------

  it("VIS-030: unknown string value on a built-in helper falls to 'subagent'", () => {
    expect(
      resolveVisibility("some-helper", "nonsense" as unknown as null, {
        isBuiltin: true,
      }),
    ).toBe("subagent");
  });

  it("VIS-031: unknown string value on an allowlist slug falls to 'both'", () => {
    expect(
      resolveVisibility("general", "nonsense" as unknown as null, {
        isBuiltin: true,
      }),
    ).toBe("both");
  });

  it("VIS-032: non-string parsed value (number) falls to the default policy", () => {
    expect(
      resolveVisibility("some-helper", 5 as unknown as null, {
        isBuiltin: true,
      }),
    ).toBe("subagent");
  });

  it("VIS-033: unknown value on a vault agent falls to 'both'", () => {
    expect(
      resolveVisibility("my-agent", "nonsense" as unknown as null, {
        isBuiltin: false,
      }),
    ).toBe("both");
  });
});

describe("agents/visibility — isDispatchable / isPickable truth tables", () => {
  // isDispatchable: true for 'subagent' and 'both'
  it("VIS-040: isDispatchable truth table", () => {
    expect(isDispatchable("subagent")).toBe(true);
    expect(isDispatchable("both")).toBe(true);
    expect(isDispatchable("chat")).toBe(false);
  });

  // isPickable: true for 'chat' and 'both'
  it("VIS-041: isPickable truth table", () => {
    expect(isPickable("chat")).toBe(true);
    expect(isPickable("both")).toBe(true);
    expect(isPickable("subagent")).toBe(false);
  });

  it("VIS-042: 'both' is simultaneously dispatchable AND pickable", () => {
    expect(isDispatchable("both")).toBe(true);
    expect(isPickable("both")).toBe(true);
  });

  it("VIS-043: unknown values are neither dispatchable nor pickable", () => {
    expect(isDispatchable("nonsense")).toBe(false);
    expect(isPickable("nonsense")).toBe(false);
  });
});
