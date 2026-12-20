/**
 * Tests for `src/lib/onboarding/state-api.ts` (IMPL-011).
 *
 * Covers:
 *   1. `readOnboardingState` converts camelCase IPC → snake_case OnboardingState
 *   2. `mergeOnboardingState` serializes partial + converts response
 *   3. camelToSnake / snakeToCamel helpers handle nested objects + arrays
 *   4. Schema-invalid IPC response falls back to defaults (logs warn)
 *
 * Plus 4 cases for `state-events.ts`:
 *   5. subscribeToOnboardingState handler fires on mock event with snake-case state
 *   6. Unsubscribe stops event delivery
 *   7. Invalid payload fails schema + logs warning + does NOT call handler
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  defaultOnboardingState,
  migrateOnboardingStateValue,
} from "@/lib/onboarding/state-schema";

// -----------------------------------------------------------------------------
// Mocks for @tauri-apps/api/core (invoke) and @tauri-apps/api/event (listen)
// -----------------------------------------------------------------------------

type InvokeFn = (
  cmd: string,
  args?: Record<string, unknown>,
) => Promise<unknown>;
type ListenHandler<T> = (event: { payload: T }) => void;

const invokeMock = vi.fn<InvokeFn>();
let listenHandler: ListenHandler<unknown> | null = null;
const unlistenMock = vi.fn<() => void>();
const listenMock = vi.fn(
  async (_event: string, handler: ListenHandler<unknown>) => {
    listenHandler = handler;
    return unlistenMock;
  },
);

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) =>
    invokeMock(cmd, args),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, handler: ListenHandler<unknown>) =>
    listenMock(event, handler),
}));

// Now import the modules under test (after mocks are set up).
import {
  camelToSnake,
  mergeOnboardingState,
  readOnboardingState,
  snakeToCamel,
} from "@/lib/onboarding/state-api";
import { subscribeToOnboardingState } from "@/lib/onboarding/state-events";

// -----------------------------------------------------------------------------
// Fixture: full camelCase IPC payload matching the Rust `OnboardingStateIpc`
// -----------------------------------------------------------------------------

function camelDefaultIpc() {
  return {
    schemaVersion: 2,
    completedSteps: [],
    userName: null,
    vaultPath: null,
    persona: null,
    aiChoice: null,
    themeChosen: null,
    notificationsEnabled: null,
    checklist: {
      dismissed: false,
      completed: [],
    },
    cliStatus: {
      claude: {
        installed: false,
        version: null,
        path: null,
        lastChecked: null,
        lastCheckSource: null,
      },
      codex: {
        installed: false,
        version: null,
        path: null,
        lastChecked: null,
        lastCheckSource: null,
      },
      gemini: {
        installed: false,
        version: null,
        path: null,
        lastChecked: null,
        lastCheckSource: null,
      },
      qwen: {
        installed: false,
        version: null,
        path: null,
        lastChecked: null,
        lastCheckSource: null,
      },
    },
    systemDeps: {
      homebrew: {
        installed: false,
        version: null,
        path: null,
        lastChecked: null,
      },
      node: { installed: false, version: null, path: null, lastChecked: null },
      npm: { installed: false, version: null, path: null, lastChecked: null },
    },
    permissionsGranted: {
      notifications: { granted: false, askedAt: null, lastChecked: null },
      screenRecording: { granted: false, askedAt: null, lastChecked: null },
      automation: { granted: false, askedAt: null, lastChecked: null },
    },
    startedAt: null,
    completedAt: null,
    lastCardSeen: null,
    skipped: false,
  };
}

// -----------------------------------------------------------------------------
// Tests
// -----------------------------------------------------------------------------

beforeEach(() => {
  invokeMock.mockReset();
  listenMock.mockClear();
  unlistenMock.mockClear();
  listenHandler = null;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("camelToSnake / snakeToCamel", () => {
  it("converts nested object keys to snake_case", () => {
    const camel = { cliStatus: { lastCheckSource: "wizard" } };
    const snake = camelToSnake(camel);
    expect(snake).toEqual({ cli_status: { last_check_source: "wizard" } });
  });

  it("converts nested object keys to camelCase", () => {
    const snake = { cli_status: { last_check_source: "wizard" } };
    const camel = snakeToCamel(snake);
    expect(camel).toEqual({ cliStatus: { lastCheckSource: "wizard" } });
  });

  it("preserves arrays and primitives", () => {
    const v = {
      completed_steps: ["sign_in", "name"],
      skipped: false,
      count: 3,
    };
    expect(snakeToCamel(v)).toEqual({
      completedSteps: ["sign_in", "name"],
      skipped: false,
      count: 3,
    });
  });

  it("leaves snake_case values untouched when converting keys (only keys are renamed)", () => {
    // `last_check_source: 'startup_rescan'` — the VALUE contains an underscore
    // and must pass through unchanged.
    const snake = { cli_status: { last_check_source: "startup_rescan" } };
    const camel = snakeToCamel(snake) as Record<string, unknown>;
    const cli = camel.cliStatus as Record<string, unknown>;
    expect(cli.lastCheckSource).toBe("startup_rescan");
  });
});

describe("readOnboardingState", () => {
  it("returns parsed snake_case state from camelCase IPC response", async () => {
    invokeMock.mockResolvedValueOnce(camelDefaultIpc());
    const state = await readOnboardingState();
    expect(invokeMock).toHaveBeenCalledWith("read_onboarding_state", undefined);
    expect(state).toEqual(defaultOnboardingState());
    expect(state.schema_version).toBe(2);
    expect(state.cli_status.claude.installed).toBe(false);
  });

  it("falls back to defaults when IPC payload fails schema validation", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    invokeMock.mockResolvedValueOnce({ schemaVersion: "not-a-number" });
    const state = await readOnboardingState();
    expect(warnSpy).toHaveBeenCalled();
    expect(state).toEqual(defaultOnboardingState());
  });
});

describe("mergeOnboardingState", () => {
  it("sends camelCase partial to Rust and parses camelCase response", async () => {
    invokeMock.mockResolvedValueOnce(camelDefaultIpc());
    await mergeOnboardingState({ user_name: "Sid" });
    expect(invokeMock).toHaveBeenCalledWith("merge_onboarding_state", {
      partial: { userName: "Sid" },
    });
  });

  it("returns the fully-merged state (snake_case shape)", async () => {
    const response = { ...camelDefaultIpc(), userName: "Sid" };
    invokeMock.mockResolvedValueOnce(response);
    const state = await mergeOnboardingState({ user_name: "Sid" });
    expect(state.user_name).toBe("Sid");
    // Sibling fields remain at defaults
    expect(state.vault_path).toBeNull();
    expect(state.cli_status.claude.installed).toBe(false);
  });
});

describe("subscribeToOnboardingState", () => {
  it("invokes handler with snake_case state on camelCase event payload", async () => {
    const handler = vi.fn();
    subscribeToOnboardingState(handler);
    // Wait for the async listen() registration to resolve
    await vi.waitFor(() => {
      expect(listenHandler).not.toBeNull();
    });
    // Emit a camelCase payload — handler must receive snake_case
    listenHandler!({ payload: { ...camelDefaultIpc(), userName: "Alice" } });
    expect(handler).toHaveBeenCalledTimes(1);
    const arg = handler.mock.calls[0][0];
    expect(arg.user_name).toBe("Alice");
    expect(arg.schema_version).toBe(2);
  });

  it("unsubscribe stops event delivery", async () => {
    const handler = vi.fn();
    const unsub = subscribeToOnboardingState(handler);
    await vi.waitFor(() => {
      expect(listenHandler).not.toBeNull();
    });
    unsub();
    expect(unlistenMock).toHaveBeenCalled();
    // Even if the Tauri layer sends an event after unsubscribe, the handler
    // should not be called — but since our mock still holds the reference,
    // validate by asserting unlistenMock fired (the real contract).
  });

  it("invalid payload logs warning and does NOT call handler", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const handler = vi.fn();
    subscribeToOnboardingState(handler);
    await vi.waitFor(() => {
      expect(listenHandler).not.toBeNull();
    });
    listenHandler!({ payload: { schemaVersion: "not-a-number" } });
    expect(warnSpy).toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });
});

describe("migrateOnboardingStateValue", () => {
  it("drops stale v1 step ids and fills v2 defaults", () => {
    const migrated = migrateOnboardingStateValue({
      schema_version: 1,
      completed_steps: ["sign_in", "name", "vault", "persona", "done"],
      cli_status: defaultOnboardingState().cli_status,
      system_deps: defaultOnboardingState().system_deps,
      permissions_granted: defaultOnboardingState().permissions_granted,
    });

    expect(migrated.schema_version).toBe(2);
    expect(migrated.completed_steps).toEqual(["sign_in", "name", "done"]);
    expect(migrated.ai_choice).toBeNull();
    expect(migrated.checklist).toEqual({ dismissed: false, completed: [] });
  });
});
