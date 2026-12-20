/**
 * Integration: orion server session MCP tools
 * ============================================================================
 * Exercises the three Phase 2 session-supervision tools registered on the
 * orion server (`mcp__orion__list_sessions`, `mcp__orion__session_transcript`,
 * `mcp__orion__session_summary`) end-to-end:
 *
 *   1. Spin up an in-memory SQLite DB seeded from the unit fixture so the
 *      handlers see a realistic schema (session_index + conversations + messages).
 *   2. Stub the CLI `openDb()` indirection so the handlers reach our seeded DB
 *      instead of trying to read `ORION_CLI_CONFIG` (which is sidecar-only).
 *   3. Mount `createMemoryMcpServer()` with a DI shim that captures every
 *      registered tool by name (mirrors the pattern used in
 *      execute-cli-inprocess.spec.ts).
 *   4. Invoke each tool's handler directly and assert the SDK MCP envelope
 *      shape (`{ content: [{ type: 'text', text: <json> }], isError? }`)
 *      matches what the underlying queries.mjs returns.
 *
 * Goal: protect the MCP envelope contract + Zod input clamping + error
 * propagation across IMPL-003. The deeper data-shape assertions live in
 * tests/unit/sidecar/sessions/queries.spec.ts (36 tests).
 */

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { createRequire } from "module";

// ---------------------------------------------------------------------------
// In-memory SQLite (mirrors queries.spec.ts setup) + stub for cli/db.openDb()
// ---------------------------------------------------------------------------

const _require = createRequire(import.meta.url);
const { DatabaseSync } = _require("node:sqlite") as {
  DatabaseSync: new (path: string, opts?: { readOnly?: boolean }) => SqliteDb;
};

interface SqliteDb {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

interface SqliteStatement {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): { changes: number };
}

// The fixture lives next to the unit spec — reuse it as the single source of
// truth for session schema + seeded rows. If the fixture moves, this import
// fails loudly at test-collection time.
const FIXTURE_PATH = join(
  __dirname,
  "..",
  "..",
  "unit",
  "sidecar",
  "sessions",
  "__fixtures__",
  "session-index.sql",
);
const FIXTURE_SQL = readFileSync(FIXTURE_PATH, "utf-8");

// One DB per test process — the orion tools call `db.close()` in their
// `finally` block, so we open a *fresh* DB per `openDb()` call (same
// short-lived semantics the production handler uses via cli/db.openDb()).
function makeSeededDb(): SqliteDb {
  const db = new DatabaseSync(":memory:");
  db.exec(FIXTURE_SQL);
  return db;
}

// Mock cli/db before importing memory/tools.mjs so the import-time module
// graph uses our stub. The orion tools call `openDb(true)` and then
// `db.close()` — we honor that contract per call.
vi.mock("../../../src-tauri/sidecar/cli/db.mjs", () => ({
  openDb: () => makeSeededDb(),
}));

// ---------------------------------------------------------------------------
// MCP server DI shim — captures handlers by tool name
// ---------------------------------------------------------------------------

interface CapturedTool {
  name: string;
  description: string;
  schema: { parse: (input: unknown) => unknown };
  handler: (
    input: unknown,
  ) => Promise<{
    content: Array<{ type: string; text: string }>;
    isError?: boolean;
  }>;
  annotations?: Record<string, unknown>;
}

interface CapturedServer {
  name: string;
  version: string;
  tools: CapturedTool[];
}

let capturedServer: CapturedServer | null;

async function loadOrionServer(): Promise<CapturedServer> {
  // Lazy-import inside the test so vi.mock above is in effect.
  const { createMemoryMcpServer } =
    await import("../../../src-tauri/sidecar/memory/tools.mjs");

  const server = createMemoryMcpServer({
    log: vi.fn(),
    tool: (
      name: string,
      description: string,
      schema: { parse: (input: unknown) => unknown },
      handler: CapturedTool["handler"],
      options?: { annotations?: Record<string, unknown> },
    ) => ({
      name,
      description,
      schema,
      handler,
      annotations: options?.annotations,
    }),
    createSdkMcpServer: (config: CapturedServer) => config,
    invoke: vi.fn(),
    emit: vi.fn(),
    getRequestId: () => "req-session-tools-int",
    getConversationId: () => "conv-session-tools-int",
  }) as unknown as CapturedServer;

  return server;
}

function findTool(server: CapturedServer, name: string): CapturedTool {
  const t = server.tools.find((tool) => tool.name === name);
  if (!t) {
    throw new Error(
      `Tool '${name}' was not registered on orion server. Registered: ${server.tools.map((x) => x.name).join(", ")}`,
    );
  }
  return t;
}

// ---------------------------------------------------------------------------
// Setup / teardown
// ---------------------------------------------------------------------------

beforeAll(async () => {
  capturedServer = await loadOrionServer();
});

afterAll(() => {
  capturedServer = null;
});

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  // No per-test DB to close — each handler invocation owns its own
  // short-lived connection via the openDb() stub.
});

// ---------------------------------------------------------------------------
// Happy paths — one per tool
// ---------------------------------------------------------------------------

describe("mcp__orion__list_sessions", () => {
  it("returns the 5 active sessions in lastActive DESC order, wrapped in the MCP envelope", async () => {
    const tool = findTool(capturedServer!, "list_sessions");

    const result = await tool.handler({ limit: 10 });

    // SDK CallToolResult envelope shape
    expect(result.isError).toBeUndefined();
    expect(result.content).toHaveLength(1);
    expect(result.content[0].type).toBe("text");

    // Body is JSON-encoded array of session rows (camelCase, sorted by lastActive)
    const parsed = JSON.parse(result.content[0].text) as Array<{
      id: string;
      conversationId: string;
      displayName: string;
      type: string;
      lastActive: string;
      messageCount: number;
      projectId: string | null;
    }>;

    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed).toHaveLength(5);
    expect(parsed[0].id).toBe("si_1");
    expect(parsed[1].id).toBe("si_2");
    expect(parsed[4].id).toBe("si_5");

    // Inactive session must not leak through the is_active=1 filter
    expect(parsed.find((row) => row.id === "si_inactive")).toBeUndefined();

    // camelCase contract
    expect(parsed[0]).toHaveProperty("conversationId");
    expect(parsed[0]).toHaveProperty("displayName");
    expect(parsed[0]).toHaveProperty("lastActive");
    expect(parsed[0]).not.toHaveProperty("conversation_id");
    expect(parsed[0]).not.toHaveProperty("display_name");

    // Type / project filters work via the Zod-validated input
    const filtered = await tool.handler({
      type: "project",
      projectId: "proj_alpha",
    });
    const filteredRows = JSON.parse(filtered.content[0].text) as Array<{
      id: string;
    }>;
    expect(filteredRows.map((r) => r.id)).toEqual(["si_1"]);
  });
});

describe("mcp__orion__session_transcript", () => {
  it("returns metadata + paginated messages for a known session, with secrets scrubbed", async () => {
    const tool = findTool(capturedServer!, "session_transcript");

    const result = await tool.handler({
      sessionId: "si_1",
      offset: 0,
      limit: 50,
    });

    expect(result.isError).toBeUndefined();
    expect(result.content).toHaveLength(1);
    expect(result.content[0].type).toBe("text");

    const parsed = JSON.parse(result.content[0].text) as {
      metadata: {
        id: string;
        displayName: string;
        type: string;
        conversationId: string;
      };
      messages: Array<{
        id: string | number;
        role: string;
        content: string;
        createdAt: string;
        toolCallCount: number;
      }>;
      totalMessages: number;
      hasMore: boolean;
      nextOffset: number;
    };

    // Frozen shape contract — these keys are what Claude's tool-choice
    // depends on. Drift here breaks the prompt teaching in 08-tools.md.
    expect(parsed).toMatchObject({
      metadata: expect.objectContaining({
        id: "si_1",
        type: "project",
        conversationId: "conv_1",
      }),
      totalMessages: 4,
      hasMore: false,
      nextOffset: 4,
    });

    expect(parsed.messages).toHaveLength(4);
    expect(parsed.messages[0]).toMatchObject({
      id: "m_1_1",
      role: "user",
      toolCallCount: 0,
    });
    expect(parsed.messages[1]).toMatchObject({
      id: "m_1_2",
      role: "assistant",
      toolCallCount: 2,
    });

    // scrubSecrets() must run on message content — the seeded fake API
    // key in m_1_1 should not appear verbatim in the response.
    expect(parsed.messages[0].content).not.toContain(
      "sk-ant-abcdefghij1234567890zzzz",
    );
  });

  it("honors caller-side clamping for offset + limit (smoke check the Zod boundary)", async () => {
    const tool = findTool(capturedServer!, "session_transcript");

    const result = await tool.handler({
      sessionId: "si_1",
      offset: 2,
      limit: 1,
    });
    const parsed = JSON.parse(result.content[0].text) as {
      messages: Array<{ id: string }>;
      totalMessages: number;
      hasMore: boolean;
      nextOffset: number;
    };

    expect(parsed.messages).toHaveLength(1);
    expect(parsed.messages[0].id).toBe("m_1_3");
    expect(parsed.totalMessages).toBe(4);
    expect(parsed.hasMore).toBe(true);
    expect(parsed.nextOffset).toBe(3);
  });
});

describe("mcp__orion__session_summary", () => {
  it("returns metadata + first/last user message + role counts + top tools", async () => {
    const tool = findTool(capturedServer!, "session_summary");

    const result = await tool.handler({ sessionId: "si_1" });

    expect(result.isError).toBeUndefined();
    expect(result.content).toHaveLength(1);

    const parsed = JSON.parse(result.content[0].text) as {
      metadata: { id: string };
      firstUserMessage: string | null;
      lastUserMessage: string | null;
      messageCount: number;
      userMessageCount: number;
      assistantMessageCount: number;
      topToolNames: string[];
    };

    expect(parsed.metadata.id).toBe("si_1");
    // Both user messages are present — first and last must differ
    expect(parsed.firstUserMessage).not.toBeNull();
    expect(parsed.lastUserMessage).not.toBeNull();
    expect(parsed.firstUserMessage).not.toBe(parsed.lastUserMessage);
    // Secrets scrubbed from firstUserMessage (it carried a fake API key)
    expect(parsed.firstUserMessage).not.toContain(
      "sk-ant-abcdefghij1234567890zzzz",
    );

    expect(parsed.userMessageCount).toBe(2);
    expect(parsed.assistantMessageCount).toBe(2);
    expect(parsed.messageCount).toBe(4);

    // Top tools sorted by frequency: Read appears 2x, Bash 1x → "Read (2x)"
    // is first, then "Bash (1x)".
    expect(parsed.topToolNames[0]).toMatch(/^Read \(\d+x\)$/);
    expect(parsed.topToolNames).toContain("Bash (1x)");
  });
});

// ---------------------------------------------------------------------------
// Error path — invalid sessionId returns a clean MCP error, not a crash
// ---------------------------------------------------------------------------

describe("mcp__orion__session_transcript — error path", () => {
  it('returns isError: true with a "Session not found" body when sessionId is unknown', async () => {
    const tool = findTool(capturedServer!, "session_transcript");

    const result = await tool.handler({ sessionId: "si_does_not_exist" });

    // The handler must NOT throw — it must surface the not-found case as
    // a structured MCP error (matches the SDK CallToolResult contract).
    expect(result.isError).toBe(true);
    expect(result.content).toHaveLength(1);
    expect(result.content[0].type).toBe("text");
    expect(result.content[0].text).toContain("Session not found");
    expect(result.content[0].text).toContain("si_does_not_exist");
  });

  it("also returns a clean error from session_summary for an unknown sessionId", async () => {
    // Symmetry check — both null-returning queries.mjs functions translate
    // into the same MCP error shape.
    const tool = findTool(capturedServer!, "session_summary");

    const result = await tool.handler({ sessionId: "definitely_missing" });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Session not found");
  });
});
