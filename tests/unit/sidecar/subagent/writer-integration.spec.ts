/**
 * IMPL-016: SubagentJsonlWriter wiring on the Pi tool surface — createOrionTools
 * accepts a subagentWriter and threads it into spawn_subagent without throwing.
 *
 * Spec 9 Task 12 removed the Claude (message-processor) half; the writer
 * BEHAVIOUR assertions it carried were ported to
 * tests/unit/sidecar/engine/pi-subagent-runner.spec.ts (search IMPL-016).
 */

import { describe, it, expect, vi } from "vitest";

// ---------------------------------------------------------------------------
// Top-level module mocks (hoisted — factory bodies can only use vi.fn(), not
// outer variables, because vi.mock() is hoisted above all declarations).
// ---------------------------------------------------------------------------

vi.mock("../../../../src-tauri/sidecar/protocol/emit.mjs", () => ({
  emit: vi.fn(),
  log: vi.fn(),
}));

vi.mock("../../../../src-tauri/sidecar/para-sync-handler.mjs", () => ({
  handleToolCompleteWithParaSync: vi.fn(() => Promise.resolve()),
}));

vi.mock("../../../../src-tauri/sidecar/memory/embed-after-store.mjs", () => ({
  isKnowledgeStoreCommand: vi.fn(() => false),
  triggerEmbedPending: vi.fn(),
}));

vi.mock("../../../../src-tauri/sidecar/tool-naming.mjs", () => ({
  isBuiltinToolName: vi.fn(() => false),
  parseMcpToolName: vi.fn(() => null),
}));

vi.mock(
  "../../../../src-tauri/sidecar/observability/langfuse-helpers.mjs",
  () => ({
    extractFilePath: vi.fn(() => null),
    trackFileTouched: vi.fn(),
    sanitizeResultData: vi.fn((x: unknown) => x),
  }),
);

vi.mock("../../../../src-tauri/sidecar/query/conversation-context.mjs", () => ({
  recordUserMessage: vi.fn(),
  recordAssistantMessage: vi.fn(),
  recordToolResult: vi.fn(),
}));

vi.mock("../../../../src-tauri/sidecar/tasks/message-log.mjs", () => ({
  appendMessage: vi.fn(),
}));

vi.mock("../../../../src-tauri/sidecar/subagent/detection.mjs", () => ({
  isTaskTool: vi.fn(() => false),
  inferAgentType: vi.fn(() => "general"),
  extractAgentIdFromResult: vi.fn(() => null),
}));

// ---------------------------------------------------------------------------
// Claude path REMOVED (Spec 9 Task 12)
// ---------------------------------------------------------------------------
// The three message-processor tests (N events -> N writer.append with
// parentToolUseId + spawnedBy; root event -> writer untouched; null writer ->
// emit still fires) were PORTED, not dropped: see the IMPL-016 tests in
// tests/unit/sidecar/engine/pi-subagent-runner.spec.ts, which drive the same
// invariants through the Pi forwarding path.

// ---------------------------------------------------------------------------
// Tests — Pi path (createOrionTools accepts subagentWriter without throwing)
// ---------------------------------------------------------------------------

vi.mock("../../../../src-tauri/sidecar/engine/pi-subagent-runner.mjs", () => ({
  runSubagent: vi.fn(() =>
    Promise.resolve({
      text: "ok",
      usage: { input: 1, output: 1 },
      error: null,
      model: "test",
    }),
  ),
}));

vi.mock("../../../../src-tauri/sidecar/engine/pi-agent-loader.mjs", () => ({
  loadAgentDef: vi.fn(() => null),
}));

import { createOrionTools } from "../../../../src-tauri/sidecar/engine/pi-tools.mjs";

describe("Pi path (pi-tools subagentWriter threading)", () => {
  const baseRoute = {
    engine: "pi" as const,
    provider: "google",
    modelId: "gemini-2.5-flash",
  };

  it("createOrionTools with subagentWriter does not throw", () => {
    const mockWriter = { append: vi.fn(() => true) };

    expect(() => {
      createOrionTools({
        invoke: null,
        log: () => {},
        mcpToolDefs: [],
        cwd: "/tmp",
        route: baseRoute,
        effort: "low",
        agentsDir: "/tmp/agents",
        emit: () => {},
        getRequestId: () => "req-pi-1",
        getConversationId: () => "conv-pi-1",
        mcpManager: null,
        capabilities: {},
        subagentWriter: mockWriter,
      });
    }).not.toThrow();
  });

  it("createOrionTools without subagentWriter (null default) does not throw", () => {
    expect(() => {
      createOrionTools({
        invoke: null,
        log: () => {},
        mcpToolDefs: [],
        cwd: "/tmp",
        route: baseRoute,
        effort: "low",
        agentsDir: "/tmp/agents",
        emit: () => {},
        getRequestId: () => "req-pi-2",
        getConversationId: () => "conv-pi-2",
        mcpManager: null,
        capabilities: {},
        // subagentWriter omitted — should default to null
      });
    }).not.toThrow();
  });

  it("does not advertise spawn_subagent without trusted host authority", () => {
    const mockWriter = { append: vi.fn(() => true) };
    const { tools } = createOrionTools({
      invoke: null,
      log: () => {},
      mcpToolDefs: [],
      cwd: "/tmp",
      route: baseRoute,
      effort: "low",
      agentsDir: "/tmp/agents",
      emit: () => {},
      getRequestId: () => "req-pi-3",
      getConversationId: () => "conv-pi-3",
      mcpManager: null,
      capabilities: {},
      subagentWriter: mockWriter,
    });

    const spawnTool = tools.find((t: { name?: string }) => t.name === "spawn_subagent");
    expect(spawnTool).toBeUndefined();
  });
});
