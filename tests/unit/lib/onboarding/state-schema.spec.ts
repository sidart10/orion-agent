/**
 * Tests for OnboardingState Zod Schema
 * Phase 0.5a Task 0.5a (IMPL-044) — Data Contract
 *
 * Verifies the canonical TS schema in `src/lib/onboarding/state-schema.ts`:
 *   1. Default state parses without errors
 *   2. Partial merge works (parse({ user_name: 'Sid' }) keeps other defaults)
 *   3. Unknown enum value for persona is rejected
 *   4. schema_version round-trips
 *   5. Malformed cli_status entries are rejected
 *
 * Note: Rust serde round-trip tests live in
 * `src-tauri/src/onboarding/state.rs` `#[cfg(test)] mod tests`.
 */

import { describe, expect, it } from "vitest";
import {
  CliStatusEntrySchema,
  defaultCliStatus,
  defaultOnboardingState,
  defaultSystemDep,
  defaultTcc,
  ONBOARDING_STATE_SCHEMA_VERSION,
  ONBOARDING_STEPS,
  OnboardingStateSchema,
  PERSONAS,
  SystemDepEntrySchema,
  TccPermissionEntrySchema,
  type OnboardingState,
} from "@/lib/onboarding/state-schema";

describe("OnboardingState — defaults and factories", () => {
  it("default state parses successfully", () => {
    const state = defaultOnboardingState();
    expect(state).toBeDefined();
    expect(state.schema_version).toBe(ONBOARDING_STATE_SCHEMA_VERSION);
  });

  it("default state has all expected fields at sensible defaults", () => {
    const state = defaultOnboardingState();

    // Top-level scalar defaults
    expect(state.completed_steps).toEqual([]);
    expect(state.user_name).toBeNull();
    expect(state.vault_path).toBeNull();
    expect(state.persona).toBeNull();
    expect(state.started_at).toBeNull();
    expect(state.completed_at).toBeNull();
    expect(state.last_card_seen).toBeNull();
    expect(state.skipped).toBe(false);

    // All four CLIs present at default
    expect(Object.keys(state.cli_status).sort()).toEqual([
      "claude",
      "codex",
      "gemini",
      "qwen",
    ]);
    for (const cli of ["claude", "codex", "gemini", "qwen"] as const) {
      expect(state.cli_status[cli]).toEqual(defaultCliStatus());
      expect(state.cli_status[cli].installed).toBe(false);
      expect(state.cli_status[cli].version).toBeNull();
      expect(state.cli_status[cli].path).toBeNull();
      expect(state.cli_status[cli].last_checked).toBeNull();
      expect(state.cli_status[cli].last_check_source).toBeNull();
    }

    // All three system deps present at default
    expect(Object.keys(state.system_deps).sort()).toEqual([
      "homebrew",
      "node",
      "npm",
    ]);
    for (const dep of ["homebrew", "node", "npm"] as const) {
      expect(state.system_deps[dep]).toEqual(defaultSystemDep());
      expect(state.system_deps[dep].installed).toBe(false);
    }

    // All three TCC permissions present at default
    expect(Object.keys(state.permissions_granted).sort()).toEqual([
      "automation",
      "notifications",
      "screen_recording",
    ]);
    for (const perm of [
      "notifications",
      "screen_recording",
      "automation",
    ] as const) {
      expect(state.permissions_granted[perm]).toEqual(defaultTcc());
      expect(state.permissions_granted[perm].granted).toBe(false);
    }
  });

  it("defaultCliStatus, defaultSystemDep, defaultTcc helpers return valid sub-schemas", () => {
    expect(() => CliStatusEntrySchema.parse(defaultCliStatus())).not.toThrow();
    expect(() => SystemDepEntrySchema.parse(defaultSystemDep())).not.toThrow();
    expect(() => TccPermissionEntrySchema.parse(defaultTcc())).not.toThrow();
  });
});

describe("OnboardingState — partial merge via parse", () => {
  it('parse({ user_name: "Sid" }) returns valid state with other defaults', () => {
    const state = OnboardingStateSchema.parse({ user_name: "Sid" });

    expect(state.user_name).toBe("Sid");
    // All other fields fall through to defaults
    expect(state.schema_version).toBe(ONBOARDING_STATE_SCHEMA_VERSION);
    expect(state.completed_steps).toEqual([]);
    expect(state.vault_path).toBeNull();
    expect(state.persona).toBeNull();
    expect(state.skipped).toBe(false);
    expect(state.cli_status.claude.installed).toBe(false);
    expect(state.system_deps.homebrew.installed).toBe(false);
    expect(state.permissions_granted.notifications.granted).toBe(false);
  });

  it("parse({}) is equivalent to defaultOnboardingState()", () => {
    const fromEmpty = OnboardingStateSchema.parse({});
    const fromFactory = defaultOnboardingState();
    expect(fromEmpty).toEqual(fromFactory);
  });

  it("partial merge preserves provided nested values", () => {
    const state = OnboardingStateSchema.parse({
      user_name: "Sid",
      persona: "engineer",
      completed_steps: ["sign_in", "name"],
    });

    expect(state.user_name).toBe("Sid");
    expect(state.persona).toBe("engineer");
    expect(state.completed_steps).toEqual(["sign_in", "name"]);
    // Defaults still applied to nested objects we didn't override
    expect(state.cli_status.claude.installed).toBe(false);
  });
});

describe("OnboardingState — enum validation", () => {
  it("rejects unknown persona values", () => {
    expect(() =>
      OnboardingStateSchema.parse({ persona: "data-scientist" }),
    ).toThrow();
    expect(() => OnboardingStateSchema.parse({ persona: "PM" })).toThrow(); // wrong case
    expect(() => OnboardingStateSchema.parse({ persona: "" })).toThrow();
  });

  it("accepts all valid persona values", () => {
    for (const persona of PERSONAS) {
      const state = OnboardingStateSchema.parse({ persona });
      expect(state.persona).toBe(persona);
    }
  });

  it("accepts null persona (default)", () => {
    const state = OnboardingStateSchema.parse({ persona: null });
    expect(state.persona).toBeNull();
  });

  it("rejects unknown completed_steps values", () => {
    expect(() =>
      OnboardingStateSchema.parse({ completed_steps: ["nonexistent_step"] }),
    ).toThrow();
    expect(() =>
      OnboardingStateSchema.parse({ completed_steps: ["sign_in", "fake"] }),
    ).toThrow();
  });

  it("accepts all valid step identifiers in completed_steps", () => {
    const state = OnboardingStateSchema.parse({
      completed_steps: [...ONBOARDING_STEPS],
    });
    expect(state.completed_steps).toEqual([...ONBOARDING_STEPS]);
  });

  it("rejects unknown last_check_source values in cli_status", () => {
    expect(() =>
      OnboardingStateSchema.parse({
        cli_status: {
          claude: {
            installed: false,
            version: null,
            path: null,
            last_checked: null,
            last_check_source: "auto", // not in enum
          },
          codex: defaultCliStatus(),
          gemini: defaultCliStatus(),
          qwen: defaultCliStatus(),
        },
      }),
    ).toThrow();
  });

  it("accepts all valid last_check_source values", () => {
    for (const source of [
      "wizard",
      "startup_rescan",
      "manual_rescan",
    ] as const) {
      const state = OnboardingStateSchema.parse({
        cli_status: {
          claude: {
            installed: true,
            version: "2.1.76",
            path: "/usr/local/bin/claude",
            last_checked: "2026-04-19T00:00:00Z",
            last_check_source: source,
          },
          codex: defaultCliStatus(),
          gemini: defaultCliStatus(),
          qwen: defaultCliStatus(),
        },
      });
      expect(state.cli_status.claude.last_check_source).toBe(source);
    }
  });
});

describe("OnboardingState — schema_version round-trip", () => {
  it("schema_version round-trips identically (read default → write → re-read)", () => {
    const state = defaultOnboardingState();
    const json = JSON.stringify(state);
    const parsed = OnboardingStateSchema.parse(JSON.parse(json));

    expect(parsed.schema_version).toBe(state.schema_version);
    expect(parsed.schema_version).toBe(ONBOARDING_STATE_SCHEMA_VERSION);
  });

  it("rejects schema_version of 0", () => {
    expect(() => OnboardingStateSchema.parse({ schema_version: 0 })).toThrow();
  });

  it("rejects negative schema_version", () => {
    expect(() => OnboardingStateSchema.parse({ schema_version: -1 })).toThrow();
  });

  it("rejects non-integer schema_version", () => {
    expect(() =>
      OnboardingStateSchema.parse({ schema_version: 1.5 }),
    ).toThrow();
  });

  it("accepts higher schema_version values (forward compatibility)", () => {
    // A newer client writing schema_version: 2 should not crash an older parser
    // attempting to read it as data — Zod will accept it, the migration layer
    // (IMPL-011) handles the upgrade.
    const state = OnboardingStateSchema.parse({ schema_version: 2 });
    expect(state.schema_version).toBe(2);
  });
});

describe("OnboardingState — malformed cli_status entries", () => {
  it("defaults omitted nullable fields in cli_status entries", () => {
    const state = OnboardingStateSchema.parse({
      cli_status: {
        claude: { installed: true }, // SQLite json_patch removes null leaves.
        codex: defaultCliStatus(),
        gemini: defaultCliStatus(),
        qwen: defaultCliStatus(),
      },
    });

    expect(state.cli_status.claude).toEqual({
      installed: true,
      version: null,
      path: null,
      last_checked: null,
      last_check_source: null,
    });
  });

  it("rejects cli_status entry with wrong types", () => {
    expect(() =>
      OnboardingStateSchema.parse({
        cli_status: {
          claude: {
            installed: "yes", // should be boolean
            version: null,
            path: null,
            last_checked: null,
            last_check_source: null,
          },
          codex: defaultCliStatus(),
          gemini: defaultCliStatus(),
          qwen: defaultCliStatus(),
        },
      }),
    ).toThrow();
  });

  it("rejects cli_status missing one of the four required CLIs", () => {
    expect(() =>
      OnboardingStateSchema.parse({
        cli_status: {
          claude: defaultCliStatus(),
          codex: defaultCliStatus(),
          gemini: defaultCliStatus(),
          // qwen missing
        },
      }),
    ).toThrow();
  });

  it("CliStatusEntrySchema rejects null `installed`", () => {
    expect(() =>
      CliStatusEntrySchema.parse({
        installed: null,
        version: null,
        path: null,
        last_checked: null,
        last_check_source: null,
      }),
    ).toThrow();
  });

  it("CliStatusEntrySchema accepts a fully-populated valid entry", () => {
    const entry = CliStatusEntrySchema.parse({
      installed: true,
      version: "2.1.76",
      path: "/usr/local/bin/claude",
      last_checked: "2026-04-19T00:00:00Z",
      last_check_source: "wizard",
    });
    expect(entry.installed).toBe(true);
    expect(entry.version).toBe("2.1.76");
  });
});

describe("OnboardingState — top-level type contract", () => {
  it("OnboardingState type is structurally compatible with parsed result", () => {
    const state: OnboardingState = defaultOnboardingState();
    // Compile-time check: this assignment must not error
    expect(state.schema_version).toBe(ONBOARDING_STATE_SCHEMA_VERSION);
    expect(state.cli_status.gemini.installed).toBe(false);
    expect(state.permissions_granted.automation.granted).toBe(false);
  });

  it("JSON round-trip preserves all fields", () => {
    const original = OnboardingStateSchema.parse({
      user_name: "Sid",
      vault_path: "/Users/example/Orion",
      persona: "engineer",
      completed_steps: ["sign_in", "name", "ai_accounts"],
      started_at: "2026-04-19T00:00:00Z",
      last_card_seen: "persona",
    });

    const roundtripped = OnboardingStateSchema.parse(
      JSON.parse(JSON.stringify(original)),
    );
    expect(roundtripped).toEqual(original);
  });
});
