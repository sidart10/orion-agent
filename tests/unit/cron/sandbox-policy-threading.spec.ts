// @vitest-environment node
/**
 * H4 — Sandbox policy threading through cron-service deps
 *
 * Verifies that CronService reads `user_preferences.pi_sandbox` once at
 * start() and threads the cached policy into every executor.executeIsolated
 * deps object. The executor then forwards deps.sandboxPolicy to
 * createSandboxedPiTools({ userPolicyOverride }) via buildCronPiToolset.
 *
 * Test cases:
 *   1. UNSET — no pi_sandbox row → this._sandboxPolicy is null, deps.sandboxPolicy is null
 *   2. SET   — pi_sandbox JSON string → this._sandboxPolicy is parsed object,
 *              deps.sandboxPolicy passed through with same shape
 *   3. FLOOR — even with a permissive user policy (allowWrite:['/'], denyWrite:[])
 *              the built-in hard-block floor still denies $HOME/.aws/credentials
 *              (policy-loader.mjs unions defaults + user denies — user cannot
 *              remove entries from the floor)
 *
 * Reference pattern:
 *   - pi-session.mjs:~298-311 (interactive Pi sandbox wiring)
 *   - cron-service-memory.spec.ts (CronService mock/init pattern)
 *   - sandbox-enforcement.spec.ts (policy-loader floor test pattern)
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ---------------------------------------------------------------------------
// Hoisted mocks — minimal set needed for CronService to construct + start
// ---------------------------------------------------------------------------

const { mockDbExec, mockDbPrepare, mockStmtAll, mockStmtRun, mockStmtGet } =
  vi.hoisted(() => {
    const mockStmtAll = vi.fn().mockReturnValue([]);
    const mockStmtRun = vi.fn();
    const mockStmtGet = vi.fn().mockReturnValue(undefined);
    return {
      mockDbExec: vi.fn(),
      mockDbPrepare: vi.fn(),
      mockStmtAll,
      mockStmtRun,
      mockStmtGet,
    };
  });

vi.mock("node:sqlite", () => {
  class DatabaseSync {
    exec = mockDbExec;
    prepare = mockDbPrepare;
    close = vi.fn();
  }
  return { DatabaseSync, default: { DatabaseSync } };
});

// Capture every executeIsolated call so we can inspect the deps object.
const { mockExecuteIsolated, mockBuildSystemPromptForJob } = vi.hoisted(() => ({
  mockExecuteIsolated: vi.fn().mockResolvedValue({
    sessionId: "sess_mock",
    costUsd: 0,
    inputTokens: 0,
    outputTokens: 0,
    responseText: "",
  }),
  mockBuildSystemPromptForJob: vi.fn().mockReturnValue(""),
}));

vi.mock("../../../src-tauri/sidecar/cron/executor.mjs", () => ({
  CRON_TOOLS_CHEATSHEET: "",
  executeIsolated: mockExecuteIsolated,
  buildSystemPromptForJob: mockBuildSystemPromptForJob,
}));

// Notifications mock
const { mockNotifier, mockCreateCronNotifier } = vi.hoisted(() => {
  const mockNotifier = {
    jobStarted: vi.fn(),
    jobCompleted: vi.fn(),
    jobFailed: vi.fn(),
    jobAutoDisabled: vi.fn(),
    serviceReady: vi.fn(),
  };
  return {
    mockNotifier,
    mockCreateCronNotifier: vi.fn().mockReturnValue(mockNotifier),
  };
});

vi.mock("../../../src-tauri/sidecar/cron/notifications.mjs", () => ({
  createCronNotifier: mockCreateCronNotifier,
}));

// Memory indexer — real runFullPass isn't interesting to us
const { mockRunFullPass } = vi.hoisted(() => ({
  mockRunFullPass: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../src-tauri/sidecar/cron/memory-indexer.mjs", () => ({
  MemoryIndexer: vi.fn().mockImplementation(function () {
    return { runFullPass: mockRunFullPass };
  }),
}));

// Croner — avoid real timers during start()
vi.mock("croner", () => ({
  Cron: vi.fn().mockImplementation(function () {
    return { nextRun: () => new Date(Date.now() + 60_000) };
  }),
}));

// ---------------------------------------------------------------------------
// Imports (after mocks)
// ---------------------------------------------------------------------------

import { CronService } from "../../../src-tauri/sidecar/cron/cron-service.mjs";
import { buildPolicy } from "../../../src-tauri/sidecar/engine/pi-sandbox/policy-loader.mjs";
import {
  isAllowedWrite,
  expandTilde,
} from "../../../src-tauri/sidecar/engine/pi-sandbox/path-policy.mjs";

// ---------------------------------------------------------------------------
// Helpers — DB stub
// ---------------------------------------------------------------------------

/**
 * Build a DB prepare mock that returns `user_preferences.pi_sandbox` when asked
 * and empty results for every other table. The exact SQL used by
 * _loadSandboxPolicy is:
 *     SELECT value FROM user_preferences WHERE key = ?
 * where the parameter is 'pi_sandbox'.
 */
function wireDbForPiSandbox(piSandboxValue: string | null) {
  mockDbPrepare.mockImplementation((sql: string) => {
    if (
      /SELECT\s+value\s+FROM\s+user_preferences\s+WHERE\s+key\s*=\s*\?/i.test(
        sql,
      )
    ) {
      return {
        get: (key: string) => {
          if (key === "pi_sandbox" && piSandboxValue != null) {
            return { value: piSandboxValue };
          }
          return undefined;
        },
        all: () => [],
        run: () => ({ changes: 0 }),
      };
    }
    // Everything else: empty / no-op
    return {
      get: mockStmtGet,
      all: mockStmtAll,
      run: mockStmtRun,
    };
  });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("H4: sandbox policy threading through cron-service deps", () => {
  let service: InstanceType<typeof CronService>;

  beforeEach(() => {
    vi.useFakeTimers();
    mockDbExec.mockClear();
    mockDbPrepare.mockClear();
    mockStmtAll.mockClear();
    mockStmtRun.mockClear();
    mockStmtGet.mockClear();
    mockStmtAll.mockReturnValue([]);
    mockStmtGet.mockReturnValue(undefined);
    mockExecuteIsolated.mockClear();
    mockExecuteIsolated.mockResolvedValue({
      sessionId: "sess_mock",
      costUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      responseText: "",
    });
  });

  afterEach(() => {
    service?.stop();
    vi.useRealTimers();
  });

  // =========================================================================
  // Test 1: UNSET — null preference → null deps
  // =========================================================================

  describe("Test 1: unset pi_sandbox preference", () => {
    it("caches null on this._sandboxPolicy and passes null in deps", async () => {
      wireDbForPiSandbox(null); // no row

      service = new CronService({ dbPath: "/tmp/test.db" });
      await service.start();

      // Cached value is null — built-in defaults will apply downstream
      const svc = service as unknown as { _sandboxPolicy: unknown };
      expect(svc._sandboxPolicy).toBeNull();

      // executeJob threads this._sandboxPolicy into deps. Trigger it via runNow.
      const mockJob = {
        id: "job_unset",
        name: "test",
        payload: JSON.stringify({ message: "hi" }),
        permission_mode: "sandbox",
        timeout_seconds: 10,
        max_consecutive_errors: 3,
        consecutive_errors: 0,
      };
      await service.executeJob(mockJob as any);

      expect(mockExecuteIsolated).toHaveBeenCalledTimes(1);
      const depsArg = mockExecuteIsolated.mock.calls[0][1];
      expect(depsArg).toHaveProperty("sandboxPolicy");
      expect(depsArg.sandboxPolicy).toBeNull();
    });
  });

  // =========================================================================
  // Test 2: SET — parsed JSON object threaded through deps
  // =========================================================================

  describe("Test 2: set pi_sandbox preference", () => {
    it("parses JSON value and threads the same object through deps", async () => {
      const policy = {
        filesystem: {
          allowWrite: ["/tmp/custom"],
          allowRead: ["/tmp/custom", "/tmp/shared"],
        },
      };
      wireDbForPiSandbox(JSON.stringify(policy));

      service = new CronService({ dbPath: "/tmp/test.db" });
      await service.start();

      const svc = service as unknown as {
        _sandboxPolicy: {
          filesystem: { allowWrite: string[]; allowRead: string[] };
        } | null;
      };
      expect(svc._sandboxPolicy).toEqual(policy);
      expect(svc._sandboxPolicy?.filesystem.allowWrite).toEqual([
        "/tmp/custom",
      ]);
      expect(svc._sandboxPolicy?.filesystem.allowRead).toEqual([
        "/tmp/custom",
        "/tmp/shared",
      ]);

      // Dispatch a job and confirm deps carry the parsed object
      const mockJob = {
        id: "job_set",
        name: "test",
        payload: JSON.stringify({ message: "hi" }),
        permission_mode: "sandbox",
        timeout_seconds: 10,
        max_consecutive_errors: 3,
        consecutive_errors: 0,
      };
      await service.executeJob(mockJob as any);

      expect(mockExecuteIsolated).toHaveBeenCalledTimes(1);
      const depsArg = mockExecuteIsolated.mock.calls[0][1];
      // Same reference — cached object is threaded, not re-parsed per call.
      expect(depsArg.sandboxPolicy).toBe(svc._sandboxPolicy);
      expect(depsArg.sandboxPolicy).toEqual(policy);
    });

    it("falls back to null (and logs a warn) on malformed JSON", async () => {
      wireDbForPiSandbox("{not: valid json"); // malformed

      service = new CronService({ dbPath: "/tmp/test.db" });
      await service.start();

      const svc = service as unknown as { _sandboxPolicy: unknown };
      expect(svc._sandboxPolicy).toBeNull();

      // Dispatch a job — still works, just without user override
      const mockJob = {
        id: "job_bad_json",
        name: "test",
        payload: JSON.stringify({ message: "hi" }),
        permission_mode: "sandbox",
        timeout_seconds: 10,
        max_consecutive_errors: 3,
        consecutive_errors: 0,
      };
      await service.executeJob(mockJob as any);

      const depsArg = mockExecuteIsolated.mock.calls[0][1];
      expect(depsArg.sandboxPolicy).toBeNull();
    });
  });

  // =========================================================================
  // Test 3: FLOOR — hard-blocks still apply even with permissive user policy
  // =========================================================================

  describe("Test 3: hard-block floor is unconditional", () => {
    it("user policy cannot remove built-in denyWrite entries", async () => {
      // Simulate a maximally-permissive user policy: wide allow-list AND an
      // explicit empty denyWrite (user trying to remove the floor entirely).
      const permissiveUserPolicy = {
        filesystem: {
          allowWrite: ["/"], // "allow everything"
          allowRead: ["/"],
          denyWrite: [], // try to remove floor
        },
      };
      wireDbForPiSandbox(JSON.stringify(permissiveUserPolicy));

      service = new CronService({ dbPath: "/tmp/test.db" });
      await service.start();

      const svc = service as unknown as {
        _sandboxPolicy: typeof permissiveUserPolicy | null;
      };
      expect(svc._sandboxPolicy).toEqual(permissiveUserPolicy);

      // The cron-service just THREADS the policy; the hard-block floor is
      // enforced downstream by policy-loader.mjs → createSandboxedPiTools.
      // We verify the invariant directly via the same policy-loader that
      // createSandboxedPiTools uses internally — union of default denies +
      // user denies means user's empty denyWrite is ignored.
      // buildPolicy + isAllowedWrite live in .mjs so TS sees their shapes as
      // opaque `object`. Cast via `any` at the boundary, matching the pattern
      // used in sandbox-enforcement.spec.ts.
      const policy = buildPolicy({
        userOverride: svc._sandboxPolicy as any,
        enabled: true,
        fileRoot: "/tmp/cron-test",
        log: () => {},
      }) as any;

      // Built-in hard-blocks still present in the effective denyWrite
      expect(policy.filesystem.denyWrite).toContain(".env");
      expect(policy.filesystem.denyWrite).toContain("*.pem");
      expect(policy.filesystem.denyWrite).toContain("**/.aws/**");

      // Critical: a write to $HOME/.aws/credentials is still hard-blocked
      const target = expandTilde("~/.aws/credentials");
      const result = isAllowedWrite(target, policy.filesystem) as {
        allowed: boolean;
        hardBlocked: boolean;
        reason: string;
      };
      expect(result.allowed).toBe(false);
      expect(result.hardBlocked).toBe(true);
      expect(result.reason).toMatch(/denyWrite/);

      // And .env writes are still blocked regardless of user allowWrite:['/']
      const envResult = isAllowedWrite(
        "/tmp/cron-test/.env",
        policy.filesystem,
      ) as { allowed: boolean; hardBlocked: boolean };
      expect(envResult.allowed).toBe(false);
      expect(envResult.hardBlocked).toBe(true);
    });
  });
});
