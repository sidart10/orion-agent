// @vitest-environment node
/**
 * Tests for buildQueryContext + buildPostMcpContext (Phoenix Helper 1) —
 * extracted from handleQueryInternal in WFS-handler-decompose TASK-103.
 *
 * Coverage targets (helper inventory: docs/architecture/query-helper-inventory.md):
 *   I1 — process.env mutations co-located. The four env vars
 *        (ORION_SESSION_TYPE, ORION_ACTIVE_PROJECT_NAME, ORION_ONBOARDING_NAME,
 *        ORION_ONBOARDING_STEPS) MUST mutate process.env (not return a fresh
 *        object) because hook subprocesses (PreToolUse, Stop, SessionEnd)
 *        inherit them from this process. ORION_CLI_CONFIG follows the same
 *        pattern — set on process.env so subprocesses can read.
 *   I2 — ORION_APP_DATA_DIR throw propagates to the caller. A refactor that
 *        silently defaulted appDataDir would break the env-var-forwarding
 *        contract.
 *   PT2 — cliConfigPath + mediaCredsPath are RETURNED in QueryContext so the
 *        orchestrator's outer finally can `unlinkSync(queryContext?.X)`
 *        with optional chaining — no TDZ even if the helper threw before
 *        writing the files. The combination "paths are properties of the
 *        returned object" + "orchestrator uses `?.`" is the load-bearing
 *        contract.
 *   setCurrentRequestId — called with the request id so hook error routing
 *        in sdk-runner.mjs can attribute permission errors back.
 *   hasProgrammaticAgents — true/false detection based on the merged
 *        options.agents map.
 *   buildPostMcpContext — composes activeSessionsRegistry +
 *        registrySessionId + nativeCliSlugs + enabledCliExclusions +
 *        rawModel/wants1M/effectiveModel + route + subagentWriter. Uses
 *        mcp.internalServers REFERENCE (not a copy) — the assertion checks
 *        that the registry singleton is preserved.
 *
 * Test isolation (T5):
 *   process.env is snapshot/restored in beforeEach/afterEach so concurrent
 *   tests do not leak ORION_SESSION_TYPE / ORION_APP_DATA_DIR / etc.
 *
 * vi.mock hoisting note: vitest hoists every vi.mock() to the top of the
 * file BEFORE any const/class/let declarations. That means factory
 * closures CANNOT reference top-level identifiers — those are in the TDZ
 * when the factory runs. We use vi.hoisted() for any value that the
 * factory needs to share with the test body.
 */
import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
} from "vitest";
import {
  mkdtempSync,
  rmSync,
  existsSync,
  readFileSync,
  statSync,
  mkdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// ---------------------------------------------------------------------------
// Hoisted shared state — visible to BOTH vi.mock() factories (which are
// hoisted to the top of the file) AND the test body. See vitest docs:
// https://vitest.dev/api/vi.html#vi-hoisted
// ---------------------------------------------------------------------------

const hoisted = vi.hoisted(() => {
  // Tracking storage for the SubagentJsonlWriter mock — captures every
  // construction so tests can assert what the helper built.
  const subagentInstances: Array<{ conversationId: string }> = [];
  return { subagentInstances };
});

// ---------------------------------------------------------------------------
// Mock surface — must be declared BEFORE importing the SUT.
// ---------------------------------------------------------------------------

const emitMock = vi.fn();
const logMock = vi.fn();
vi.mock("../../../../src-tauri/sidecar/protocol/emit.mjs", () => ({
  emit: (...a: unknown[]) => emitMock(...a),
  log: (...a: unknown[]) => logMock(...a),
}));

const getOrionHomeMock = vi.fn(() => "/orion-home");
vi.mock("../../../../src-tauri/sidecar/lib/paths.mjs", () => ({
  getOrionHome: () => getOrionHomeMock(),
}));

const ensureSessionConfigDirMock = vi.fn(
  (_appDataDir: string, conversationId: string, _orionDir: string) =>
    `/session-config-dir/${conversationId}`,
);
const ensureRuntimeConfigDirMock = vi.fn(
  (_appDataDir: string, conversationId: string, _orionDir: string) =>
    `/runtime-config-dir/${conversationId}`,
);
vi.mock("../../../../src-tauri/sidecar/query/session-config.mjs", () => ({
  ensureSessionConfigDir: (...a: unknown[]) =>
    ensureSessionConfigDirMock(
      ...(a as [string, string, string]),
    ),
  ensureRuntimeConfigDir: (...a: unknown[]) =>
    ensureRuntimeConfigDirMock(
      ...(a as [string, string, string]),
    ),
}));

const setCurrentRequestIdMock = vi.fn();
vi.mock("../../../../src-tauri/sidecar/permissions/context.mjs", () => ({
  setCurrentRequestId: (...a: unknown[]) =>
    setCurrentRequestIdMock(...(a as [string])),
}));

const registryUpdateState = vi.fn();
const registryGet = vi.fn(() => null);
const mockRegistry = {
  updateState: registryUpdateState,
  get: registryGet,
};
const getActiveSessionsRegistryMock = vi.fn(() => mockRegistry);
vi.mock("../../../../src-tauri/sidecar/sessions/registry.mjs", () => ({
  getRegistry: (...a: unknown[]) => getActiveSessionsRegistryMock(...(a as [])),
}));

const routeModelMock = vi.fn((m: string) => ({
  engine: m.startsWith("claude-") ? "claude" : "pi",
  provider: null,
  model: m,
}));
vi.mock("../../../../src-tauri/sidecar/engine/model-router.mjs", () => ({
  routeModel: (...a: unknown[]) => routeModelMock(...(a as [string])),
}));

vi.mock("../../../../src-tauri/sidecar/subagent/jsonl-writer.mjs", () => {
  // Factory-local class — vi.mock factories run before any top-level
  // declaration. The constructor pushes the instance into a vi.hoisted()-
  // backed array so the test body can read it back.
  class FakeSubagentJsonlWriter {
    conversationId: string;
    constructor(conversationId: string) {
      this.conversationId = conversationId;
      hoisted.subagentInstances.push({ conversationId });
    }
    append() {
      return Promise.resolve();
    }
  }
  return { SubagentJsonlWriter: FakeSubagentJsonlWriter };
});

const generateTransactionIdMock = vi.fn(() => "txn-1234567890ab");
const maybeInjectTxnIdMock = vi.fn(
  (prompt: string, _txn: string, _cmd: unknown, _env: unknown) => prompt,
);
vi.mock("../../../../src-tauri/sidecar/engine/transaction-id.mjs", () => ({
  generateTransactionId: () => generateTransactionIdMock(),
  injectTransactionId: vi.fn(),
  maybeInjectTxnId: (...a: unknown[]) =>
    maybeInjectTxnIdMock(
      ...(a as [string, string, unknown, unknown]),
    ),
}));

const initAgentKeywordsMock = vi.fn();
vi.mock("../../../../src-tauri/sidecar/subagent/detection.mjs", () => ({
  initAgentKeywords: (...a: unknown[]) =>
    initAgentKeywordsMock(...(a as [string[]])),
}));

vi.mock("../../../../src-tauri/sidecar/config/constants.mjs", () => ({
  DEFAULT_MODEL: "claude-sonnet-4-6",
  PI_PROVIDERS: new Set(["google", "openai", "anthropic", "openrouter"]),
  // Other exports kept as no-ops so static imports don't blow up.
  BACKGROUND_MODEL_DEFAULTS: {},
  BACKGROUND_MODEL_FALLBACKS: {},
  BACKGROUND_MODEL_KEYS: [],
}));

// Mock node:sqlite for updateSessionIndexTxnId — class lives inside the
// factory so it's defined when vi.mock runs (above any top-level declarations).
const dbExec = vi.fn();
const dbPrepare = vi.fn(() => ({ run: vi.fn() }));
const dbClose = vi.fn();
vi.mock("node:sqlite", () => {
  class FakeDatabaseSync {
    constructor(_path: string) {}
    exec(...a: unknown[]) {
      return dbExec(...(a as [string]));
    }
    prepare(...a: unknown[]) {
      return dbPrepare(...(a as [string]));
    }
    close() {
      return dbClose();
    }
  }
  return { DatabaseSync: FakeDatabaseSync };
});

// ---------------------------------------------------------------------------
// SUT (must come AFTER all vi.mock declarations)
// ---------------------------------------------------------------------------
import {
  buildQueryContext,
  buildPostMcpContext,
} from "../../../../src-tauri/sidecar/query/build-query-context.mjs";

// ---------------------------------------------------------------------------
// Test fixture
// ---------------------------------------------------------------------------

let savedEnv: NodeJS.ProcessEnv;
let tmpDir: string;

beforeEach(() => {
  savedEnv = { ...process.env };
  // Strip vars touched by I1 + helper paths so each test starts clean.
  delete process.env.ORION_SESSION_TYPE;
  delete process.env.ORION_ACTIVE_PROJECT_NAME;
  delete process.env.ORION_ONBOARDING_NAME;
  delete process.env.ORION_ONBOARDING_STEPS;
  delete process.env.ORION_CLI_CONFIG;
  delete process.env.ORION_DB_PATH;
  delete process.env.UV_CACHE_DIR;
  delete process.env.ORION_VAULT_ROOT;
  delete process.env.FIREBASE_UID;
  delete process.env.ORION_PROXY_URL;
  delete process.env.DEVICE_ID;
  delete process.env.CLAUDE_PROJECT_DIR;

  // Per-test tmp dir so cliConfigPath / mediaCredsPath writes are isolated.
  tmpDir = mkdtempSync(join(tmpdir(), "orion-bqc-test-"));
  process.env.ORION_APP_DATA_DIR = tmpDir;

  emitMock.mockReset();
  logMock.mockReset();
  getOrionHomeMock.mockReset().mockReturnValue("/orion-home");
  ensureSessionConfigDirMock.mockClear();
  ensureRuntimeConfigDirMock.mockClear();
  setCurrentRequestIdMock.mockClear();
  registryUpdateState.mockClear();
  registryGet.mockClear().mockReturnValue(null);
  getActiveSessionsRegistryMock.mockClear().mockReturnValue(mockRegistry);
  routeModelMock.mockClear();
  generateTransactionIdMock.mockReset().mockReturnValue("txn-1234567890ab");
  maybeInjectTxnIdMock.mockClear();
  initAgentKeywordsMock.mockClear();
  dbExec.mockClear();
  dbPrepare.mockClear().mockReturnValue({ run: vi.fn() });
  dbClose.mockClear();
  hoisted.subagentInstances.length = 0;
});

afterEach(() => {
  for (const k of Object.keys(process.env)) {
    if (!(k in savedEnv)) delete process.env[k];
  }
  Object.assign(process.env, savedEnv);
  try {
    rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

function baseCommand(overrides: Record<string, unknown> = {}) {
  return {
    id: "req_1",
    prompt: "test prompt",
    content_blocks: undefined,
    ...overrides,
  };
}

function baseOptions(overrides: Record<string, unknown> = {}) {
  return {
    conversationId: "conv_1",
    sessionType: "chat",
    activeProjectName: "My Project",
    onboardingDisplayName: "Sid",
    onboardingCompletedSteps: "step1,step2",
    model: "claude-sonnet-4-6",
    timeoutTier: "standard",
    ...overrides,
  };
}

function baseDeps(overrides: Record<string, unknown> = {}) {
  return {
    langfuseEnabled: false,
    startObservation: null,
    activeToolSpans: new Map(),
    oauthSingleton: null,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// (1) I1 — process.env mutations applied correctly
// ---------------------------------------------------------------------------
describe("buildQueryContext — I1: process.env mutations", () => {
  it("mutates ORION_SESSION_TYPE / ORION_ACTIVE_PROJECT_NAME / ORION_ONBOARDING_NAME / ORION_ONBOARDING_STEPS to options values", async () => {
    const command = baseCommand();
    const options = baseOptions({
      sessionType: "agent",
      activeProjectName: "Test Project",
      onboardingDisplayName: "Alice",
      onboardingCompletedSteps: "a,b,c",
    });

    await buildQueryContext(command, options, baseDeps());

    expect(process.env.ORION_SESSION_TYPE).toBe("agent");
    expect(process.env.ORION_ACTIVE_PROJECT_NAME).toBe("Test Project");
    expect(process.env.ORION_ONBOARDING_NAME).toBe("Alice");
    expect(process.env.ORION_ONBOARDING_STEPS).toBe("a,b,c");
  });

  it("defaults all four env vars to safe values when options is empty", async () => {
    await buildQueryContext(
      baseCommand(),
      { conversationId: undefined } as Record<string, unknown>,
      baseDeps(),
    );

    expect(process.env.ORION_SESSION_TYPE).toBe("ad-hoc");
    expect(process.env.ORION_ACTIVE_PROJECT_NAME).toBe("");
    expect(process.env.ORION_ONBOARDING_NAME).toBe("");
    expect(process.env.ORION_ONBOARDING_STEPS).toBe("");
  });
});

// ---------------------------------------------------------------------------
// (2) PT2 — cliConfigPath written + returned in context
// ---------------------------------------------------------------------------
describe("buildQueryContext — PT2: cliConfigPath", () => {
  it("writes cliConfigPath to disk AND returns it in the context", async () => {
    process.env.ORION_DB_PATH = "/tmp/db.sqlite";
    process.env.ORION_VAULT_ROOT = "/tmp/vault";
    process.env.FIREBASE_UID = "test-uid";

    const command = baseCommand({ id: "req-cli-test" });
    const options = baseOptions();

    const ctx = await buildQueryContext(command, options, baseDeps());

    // Returned in context (the PT2 fix).
    expect(ctx.cliConfigPath).toBe(
      join(tmpDir, "runtime", "orion-cli-req-cli-test.json"),
    );
    expect(existsSync(ctx.cliConfigPath)).toBe(true);

    // Content matches what was written.
    const written = JSON.parse(readFileSync(ctx.cliConfigPath, "utf8"));
    expect(written.dbPath).toBe("/tmp/db.sqlite");
    expect(written.vaultRoot).toBe("/tmp/vault");
    expect(written.firebaseUid).toBe("test-uid");
    expect(written.appDataDir).toBe(tmpDir);

    // I1: ORION_CLI_CONFIG was also set on process.env.
    expect(process.env.ORION_CLI_CONFIG).toBe(ctx.cliConfigPath);
  });
});

// ---------------------------------------------------------------------------
// (3) PT2 — mediaCredsPath written + returned in context
// ---------------------------------------------------------------------------
describe("buildQueryContext — PT2: mediaCredsPath", () => {
  it("writes mediaCredsPath to disk AND returns it in the context", async () => {
    process.env.ORION_PROXY_URL = "https://proxy.example.com";
    process.env.DEVICE_ID = "device-xyz";
    process.env.FIREBASE_UID = "test-uid";

    const command = baseCommand({ id: "req-media-test" });
    const options = baseOptions();

    const ctx = await buildQueryContext(command, options, baseDeps());

    expect(ctx.mediaCredsPath).toBe(
      join(tmpDir, "runtime", "orion-media-creds-req-media-test.json"),
    );
    expect(existsSync(ctx.mediaCredsPath)).toBe(true);

    const written = JSON.parse(readFileSync(ctx.mediaCredsPath, "utf8"));
    expect(written.proxyUrl).toBe("https://proxy.example.com");
    expect(written.deviceId).toBe("device-xyz");
    expect(written.firebaseUid).toBe("test-uid");
    expect(statSync(ctx.mediaCredsPath).mode & 0o777).toBe(0o600);
  });
});

// ---------------------------------------------------------------------------
// (4) setCurrentRequestId called with correct id
// ---------------------------------------------------------------------------
describe("buildQueryContext — setCurrentRequestId", () => {
  it("invokes setCurrentRequestId(id) once with the command id", async () => {
    await buildQueryContext(
      baseCommand({ id: "req-current-id-test" }),
      baseOptions(),
      baseDeps(),
    );

    expect(setCurrentRequestIdMock).toHaveBeenCalledTimes(1);
    expect(setCurrentRequestIdMock).toHaveBeenCalledWith("req-current-id-test");
  });
});

// ---------------------------------------------------------------------------
// (5) Pi-only runtime-neutral agent discovery
// ---------------------------------------------------------------------------
describe("buildQueryContext — Pi-only runtime agent discovery", () => {
  it("uses runtime-neutral config and filesystem agents for every interactive model", async () => {
    const sessionConfigDir = join(tmpDir, "session-config", "conv-pi");
    const sessionAgentsDir = join(sessionConfigDir, "agents");
    mkdirSync(sessionAgentsDir, { recursive: true });
    writeFileSync(join(sessionAgentsDir, "filesystem-agent.md"), "# agent");
    ensureRuntimeConfigDirMock.mockReturnValue(sessionConfigDir);

    const options = baseOptions({
      conversationId: "conv-pi",
      model: "google/gemini-2.5-pro",
      agents: { researcher: { prompt: "Researcher", tools: [] } },
    });

    const ctx = await buildQueryContext(baseCommand(), options, baseDeps());

    expect(ensureRuntimeConfigDirMock).toHaveBeenCalledWith(
      tmpDir,
      "conv-pi",
      expect.any(String),
    );
    expect(ensureSessionConfigDirMock).not.toHaveBeenCalled();
    // Spec 9 Task 12: this mocked agents/claude-agents-map.mjs and asserted it
    // was never called. The module is deleted, so assert the stronger fact.
    expect(
      existsSync(join(__dirname, "../../../../src-tauri/sidecar/agents/claude-agents-map.mjs")),
    ).toBe(false);
    expect(ctx).not.toHaveProperty("hasProgrammaticAgents");
    expect(options.agents).toEqual({
      researcher: { prompt: "Researcher", tools: [] },
    });
    expect(ctx.sessionAgentsDir).toBe(sessionAgentsDir);
    expect(initAgentKeywordsMock).toHaveBeenCalledWith(["filesystem-agent"]);
  });
});

// ---------------------------------------------------------------------------
// (6) buildPostMcpContext composes correctly using mcp reference
// ---------------------------------------------------------------------------
describe("buildPostMcpContext — composition + Phoenix C3 reference preservation", () => {
  it("returns the activeSessionsRegistry singleton + composes registrySessionId / route / subagentWriter from inputs", async () => {
    const command = baseCommand({ id: "req-postmcp" });
    const options = baseOptions({ conversationId: "conv-postmcp" });

    const queryContext = await buildQueryContext(command, options, baseDeps());

    // Mock mcp with a known internalServers Set + exclusions list.
    const internalServers = new Set(["canvas", "orion", "orion-tools"]);
    const mcp = {
      internalServers,
      enabledCliExclusions: ["claude:*", "codex:*"],
    };

    // Snapshot how many SubagentJsonlWriter instances existed before this
    // helper call so the assertion is robust to other tests pushing in.
    const before = hoisted.subagentInstances.length;
    const postMcp = buildPostMcpContext(queryContext, mcp, command, options);

    // C3-style reference preservation — the registry singleton came back as-is.
    expect(postMcp.activeSessionsRegistry).toBe(mockRegistry);
    // registrySessionId uses options.conversationId.
    expect(postMcp.registrySessionId).toBe("conv-postmcp");
    // Model parsing: no [1m] suffix on the default.
    expect(postMcp.rawModel).toBe("claude-sonnet-4-6");
    expect(postMcp.wants1M).toBe(false);
    expect(postMcp.effectiveModel).toBe("claude-sonnet-4-6");
    // routeModel was called with the stripped form.
    expect(routeModelMock).toHaveBeenCalledWith("claude-sonnet-4-6");
    // The route engine reflects the mock's claude-* heuristic.
    expect(postMcp.route.engine).toBe("claude");
    // SubagentJsonlWriter was constructed with conversationId — verified via
    // the hoisted instance tracker (the SUT cannot construct it directly
    // because we mocked the module). Duck-type the result.
    expect(hoisted.subagentInstances.length).toBe(before + 1);
    expect(hoisted.subagentInstances[before].conversationId).toBe(
      "conv-postmcp",
    );
    expect(postMcp.subagentWriter).not.toBeNull();
    expect(
      (postMcp.subagentWriter as { conversationId: string }).conversationId,
    ).toBe("conv-postmcp");
    // enabledCliExclusions forwarded verbatim.
    expect(postMcp.enabledCliExclusions).toEqual(["claude:*", "codex:*"]);
  });

  it("strips [1m] BEFORE routeModel (D1 invariant)", () => {
    const command = baseCommand({ id: "req-1m" });
    const options = baseOptions({ model: "claude-sonnet-4-6[1m]" });

    // We can call buildPostMcpContext directly with a synthetic queryContext
    // — the helper only reads `registryCliSlugs` + `disabledCliTools` from
    // queryContext, both safely defaulted.
    const queryContext = {
      registryCliSlugs: [],
      disabledCliTools: new Set<string>(),
    };
    const mcp = {
      internalServers: new Set<string>(),
      enabledCliExclusions: [],
    };

    const postMcp = buildPostMcpContext(queryContext, mcp, command, options);

    expect(postMcp.rawModel).toBe("claude-sonnet-4-6[1m]");
    expect(postMcp.wants1M).toBe(true);
    expect(postMcp.effectiveModel).toBe("claude-sonnet-4-6");
    // routeModel saw the STRIPPED form — without this, claude-*[1m]
    // misroutes to Pi.
    expect(routeModelMock).toHaveBeenCalledWith("claude-sonnet-4-6");
  });
});

// ---------------------------------------------------------------------------
// (7) PT2 contract — orchestrator finally can safely unlink even on early throw
// ---------------------------------------------------------------------------
describe("buildQueryContext — PT2 contract on early throw", () => {
  it("returns non-null cliConfigPath + mediaCredsPath on success path so orchestrator's `unlinkSync(ctx?.X)` always has a valid string when ctx is set", async () => {
    // The full PT2 contract is two-sided: (a) helper returns the paths so the
    // orchestrator can find them, (b) orchestrator uses optional chaining so
    // an early-throw path (ctx === null) is a no-op. We can verify (a) here
    // by asserting both paths are strings on a successful return.
    const ctx = await buildQueryContext(
      baseCommand({ id: "req-pt2-success" }),
      baseOptions(),
      baseDeps(),
    );
    expect(typeof ctx.cliConfigPath).toBe("string");
    expect(typeof ctx.mediaCredsPath).toBe("string");
    expect(ctx.cliConfigPath.endsWith("orion-cli-req-pt2-success.json")).toBe(
      true,
    );
    expect(
      ctx.mediaCredsPath.endsWith("orion-media-creds-req-pt2-success.json"),
    ).toBe(true);
  });

  it("throws I2 BEFORE writing either temp file so orchestrator's queryContext stays null and the optional-chain unlink is a no-op", async () => {
    // Force I2 path: clear ORION_APP_DATA_DIR (and UV_CACHE_DIR — the
    // fallback derivation) so appDataDir resolves to null.
    delete process.env.ORION_APP_DATA_DIR;
    delete process.env.UV_CACHE_DIR;

    const command = baseCommand({ id: "req-pt2-throw" });

    // The throw IS the contract — propagated to the orchestrator's outer
    // try, which is wired into handleEngineError downstream.
    await expect(
      buildQueryContext(command, baseOptions(), baseDeps()),
    ).rejects.toThrow(/ORION_APP_DATA_DIR not set/);

    // Verify the orchestrator's `unlinkSync(queryContext?.X)` pattern is a
    // no-op when queryContext stays null. We simulate that contract here.
    let queryContext: { cliConfigPath?: string; mediaCredsPath?: string } | null =
      null;
    try {
      queryContext = await buildQueryContext(command, baseOptions(), baseDeps());
    } catch {
      // Expected. queryContext stays null.
    }
    expect(queryContext).toBeNull();
    // The optional-chain access is undefined — this is what handler.mjs
    // protects against. If the orchestrator had referenced
    // `queryContext.cliConfigPath` (no `?.`), this access would throw
    // TypeError ("Cannot read properties of null") and mask the original
    // I2 error.
    expect(queryContext?.cliConfigPath).toBeUndefined();
    expect(queryContext?.mediaCredsPath).toBeUndefined();
  });
});
