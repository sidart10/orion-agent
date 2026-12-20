/**
 * taskRunActivityAdapter tests — Track C4 (VAL-C4-1).
 *
 * The headline test is ENGINE-AGNOSTIC PROOF: a Pi background run and a Claude
 * background run that encode the SAME B3-locked event vocabulary map to
 * byte-identical ActivityItem[] (modulo the runId baked into ids). This is the
 * acceptance payoff — "a Pi and a Claude run render identically" reduced to a
 * pure-data deep-equal.
 */

import { describe, test, expect } from "vitest";
import {
  taskRunMessagesToActivityItems,
  TASK_RUN_MESSAGE_TYPES,
} from "@/components/canvas/background-tasks/taskRunActivityAdapter";
import type { DedupedMessage } from "@/hooks/useDedupedMessages";
import type { ToolItem, ThinkingItem } from "@/components/chat/activity-types";

// ── Fixture builder ───────────────────────────────────────────────────────────

/**
 * Build a DedupedMessage[] for one run encoding the B3 vocabulary. The shape is
 * IDENTICAL for both engines — the only inputs that differ are `runId` and the
 * `createdAt` base. The work performed (tools, thinking, error) is the same.
 */
function buildRunFixture(runId: string, createdBaseMs: number): DedupedMessage[] {
  const at = (offsetMs: number) =>
    new Date(createdBaseMs + offsetMs).toISOString();
  let seq = 0;
  const next = () => ++seq;

  return [
    {
      id: `${runId}:m1`,
      taskRunId: runId,
      seq: next(),
      type: TASK_RUN_MESSAGE_TYPES.THINKING,
      tool: null,
      inputJson: null,
      outputJson: null,
      content: "Planning the polish pass",
      isError: false,
      createdAt: at(0),
    },
    {
      id: `${runId}:m2`,
      taskRunId: runId,
      seq: next(),
      type: TASK_RUN_MESSAGE_TYPES.TOOL_USE,
      tool: "Read",
      inputJson: JSON.stringify({ path: "README.md" }),
      outputJson: null,
      content: null,
      isError: false,
      createdAt: at(100),
    },
    {
      id: `${runId}:m3`,
      taskRunId: runId,
      seq: next(),
      type: TASK_RUN_MESSAGE_TYPES.TOOL_RESULT,
      tool: "Read",
      inputJson: null,
      outputJson: JSON.stringify({ bytes: 1280 }),
      content: null,
      isError: false,
      createdAt: at(600),
    },
    {
      id: `${runId}:m4`,
      taskRunId: runId,
      seq: next(),
      type: TASK_RUN_MESSAGE_TYPES.TOOL_USE,
      tool: "Write",
      inputJson: JSON.stringify({ path: "draft.html" }),
      outputJson: null,
      content: null,
      isError: false,
      createdAt: at(700),
    },
    {
      id: `${runId}:m5`,
      taskRunId: runId,
      seq: next(),
      type: TASK_RUN_MESSAGE_TYPES.TOOL_RESULT,
      tool: "Write",
      inputJson: null,
      outputJson: JSON.stringify({ ok: true }),
      content: null,
      isError: false,
      createdAt: at(2500),
    },
    // A text message — dropped by the adapter (prose belongs in chat).
    {
      id: `${runId}:m6`,
      taskRunId: runId,
      seq: next(),
      type: TASK_RUN_MESSAGE_TYPES.TEXT,
      tool: null,
      inputJson: null,
      outputJson: null,
      content: "I updated the draft.",
      isError: false,
      createdAt: at(2600),
    },
    // An errored tool result.
    {
      id: `${runId}:m7`,
      taskRunId: runId,
      seq: next(),
      type: TASK_RUN_MESSAGE_TYPES.TOOL_USE,
      tool: "Bash",
      inputJson: JSON.stringify({ cmd: "npm run lint" }),
      outputJson: null,
      content: null,
      isError: false,
      createdAt: at(2700),
    },
    {
      id: `${runId}:m8`,
      taskRunId: runId,
      seq: next(),
      type: TASK_RUN_MESSAGE_TYPES.TOOL_RESULT,
      tool: "Bash",
      inputJson: null,
      outputJson: JSON.stringify({ exitCode: 1 }),
      content: null,
      isError: true,
      createdAt: at(3200),
    },
  ];
}

/** Strip the runId-derived ids so two runs can be compared modulo runId. */
function stripIds(items: ToolItem[] | ThinkingItem[]): unknown[] {
  return (items as Array<{ id: string }>).map((item) => {
    const { id, ...rest } = item;
    void id;
    return rest;
  });
}

// ── Engine-agnostic proof (VAL-C4-1) ───────────────────────────────────────────

describe("taskRunActivityAdapter — engine-agnostic proof (VAL-C4-1)", () => {
  test("a Pi run and a Claude run map to byte-identical ActivityItems (modulo runId)", () => {
    const piRunFixture = buildRunFixture("pi-run-1", 1_700_000_000_000);
    const claudeRunFixture = buildRunFixture(
      "claude-run-1",
      1_700_000_000_000,
    );

    const piItems = taskRunMessagesToActivityItems(piRunFixture, "pi-run-1");
    const claudeItems = taskRunMessagesToActivityItems(
      claudeRunFixture,
      "claude-run-1",
    );

    // Same number of rendered rows.
    expect(piItems.length).toBe(claudeItems.length);

    // Deep-equal modulo the runId baked into each item id. This LITERALLY
    // proves the render input is engine-independent.
    expect(stripIds(piItems as ToolItem[])).toEqual(
      stripIds(claudeItems as ToolItem[]),
    );

    // And the only difference is the runId prefix on the ids.
    for (let i = 0; i < piItems.length; i++) {
      expect(piItems[i].id.startsWith("pi-run-1:")).toBe(true);
      expect(claudeItems[i].id.startsWith("claude-run-1:")).toBe(true);
      expect(piItems[i].id.replace("pi-run-1:", "")).toBe(
        claudeItems[i].id.replace("claude-run-1:", ""),
      );
    }
  });

  test("the adapter has zero provider/engine branching (only neutral fields read)", () => {
    // Same fixture, two arbitrary runIds — identical structure proves the
    // mapping never consults the engine. (Belt-and-braces over the deep-equal.)
    const a = taskRunMessagesToActivityItems(
      buildRunFixture("a", 0),
      "a",
    );
    const b = taskRunMessagesToActivityItems(
      buildRunFixture("b", 0),
      "b",
    );
    expect(stripIds(a as ToolItem[])).toEqual(stripIds(b as ToolItem[]));
  });
});

// ── Mapping rules ───────────────────────────────────────────────────────────

describe("taskRunActivityAdapter — mapping rules", () => {
  const runId = "run-x";

  test("tool_use + matching tool_result → one complete ToolItem", () => {
    const msgs = buildRunFixture(runId, 0);
    const items = taskRunMessagesToActivityItems(msgs, runId);

    const read = items.find(
      (i) => i.type === "tool" && i.name === "Read",
    ) as ToolItem;
    expect(read).toBeDefined();
    expect(read.status).toBe("complete");
    expect(read.isError).toBe(false);
    expect(read.startedAt).toBeDefined();
    expect(read.completedAt).toBeDefined();
    expect(read.completedAt! - read.startedAt!).toBe(500);
    expect(read.result).toEqual({ bytes: 1280 });
    expect(read.rawInput).toEqual({ path: "README.md" });
  });

  test("tool_result.isError → errored ToolItem", () => {
    const items = taskRunMessagesToActivityItems(buildRunFixture(runId, 0), runId);
    const bash = items.find(
      (i) => i.type === "tool" && i.name === "Bash",
    ) as ToolItem;
    expect(bash.status).toBe("error");
    expect(bash.isError).toBe(true);
  });

  test("text messages are dropped (prose belongs in chat)", () => {
    const items = taskRunMessagesToActivityItems(buildRunFixture(runId, 0), runId);
    expect(items.some((i) => i.type === "text")).toBe(false);
  });

  test("thinking → ThinkingItem; latest streams only while run is live", () => {
    const items = taskRunMessagesToActivityItems(buildRunFixture(runId, 0), runId, {
      runActive: true,
    });
    const thinking = items.find((i) => i.type === "thinking") as ThinkingItem;
    expect(thinking).toBeDefined();
    expect(thinking.content).toBe("Planning the polish pass");
    // Only the latest thinking streams; it is the latest here, run is live.
    expect(thinking.isStreaming).toBe(true);

    const frozen = taskRunMessagesToActivityItems(buildRunFixture(runId, 0), runId, {
      runActive: false,
    });
    const frozenThinking = frozen.find(
      (i) => i.type === "thinking",
    ) as ThinkingItem;
    expect(frozenThinking.isStreaming).toBe(false);
  });

  test("unmatched tool_use stays running while live (R2)", () => {
    const msgs: DedupedMessage[] = [
      {
        id: null,
        taskRunId: runId,
        seq: 1,
        type: TASK_RUN_MESSAGE_TYPES.TOOL_USE,
        tool: "WebFetch",
        inputJson: JSON.stringify({ url: "https://x.dev" }),
        outputJson: null,
        content: null,
        isError: false,
        createdAt: new Date(0).toISOString(),
      },
    ];
    const live = taskRunMessagesToActivityItems(msgs, runId, { runActive: true });
    expect((live[0] as ToolItem).status).toBe("running");

    // Terminal run → an unclosed tool is cancelled, not perpetually running.
    const terminal = taskRunMessagesToActivityItems(msgs, runId, {
      runActive: false,
    });
    expect((terminal[0] as ToolItem).status).toBe("cancelled");
  });

  test("seq-adjacency pairs the nearest same-name tool_use (R2)", () => {
    // Two interleaved Read tool_uses, then two results — FIFO per name.
    const t = (s: number): DedupedMessage => ({
      id: null,
      taskRunId: runId,
      seq: s,
      type: TASK_RUN_MESSAGE_TYPES.TOOL_USE,
      tool: "Read",
      inputJson: JSON.stringify({ n: s }),
      outputJson: null,
      content: null,
      isError: false,
      createdAt: new Date(s).toISOString(),
    });
    const r = (s: number, err: boolean): DedupedMessage => ({
      id: null,
      taskRunId: runId,
      seq: s,
      type: TASK_RUN_MESSAGE_TYPES.TOOL_RESULT,
      tool: "Read",
      inputJson: null,
      outputJson: JSON.stringify({ for: s }),
      content: null,
      isError: err,
      createdAt: new Date(s).toISOString(),
    });
    const msgs = [t(1), t(2), r(3, false), r(4, true)];
    const items = taskRunMessagesToActivityItems(msgs, runId);

    const tools = items.filter((i) => i.type === "tool") as ToolItem[];
    expect(tools).toHaveLength(2);
    // First-opened tool_use closed by first result (complete), second by error.
    expect(tools[0].status).toBe("complete");
    expect(tools[1].status).toBe("error");
  });

  test("ids are stable `${runId}:${seq}` of the opening message", () => {
    const items = taskRunMessagesToActivityItems(buildRunFixture(runId, 0), runId);
    const read = items.find(
      (i) => i.type === "tool" && i.name === "Read",
    ) as ToolItem;
    // Read tool_use is seq 2 in the fixture.
    expect(read.id).toBe(`${runId}:2`);
  });

  test("empty stream → empty items", () => {
    expect(taskRunMessagesToActivityItems([], runId)).toEqual([]);
  });

  test("seq-gap input is still ordered + mapped (R4 — gaps healed upstream)", () => {
    // useDedupedMessages self-heals gaps; the adapter must at minimum sort and
    // not throw if it ever receives an out-of-order / gapped slice.
    const msgs: DedupedMessage[] = [
      {
        id: null,
        taskRunId: runId,
        seq: 5,
        type: TASK_RUN_MESSAGE_TYPES.TOOL_RESULT,
        tool: "Read",
        inputJson: null,
        outputJson: JSON.stringify({ ok: true }),
        content: null,
        isError: false,
        createdAt: new Date(500).toISOString(),
      },
      {
        id: null,
        taskRunId: runId,
        seq: 2,
        type: TASK_RUN_MESSAGE_TYPES.TOOL_USE,
        tool: "Read",
        inputJson: null,
        outputJson: null,
        content: null,
        isError: false,
        createdAt: new Date(0).toISOString(),
      },
    ];
    const items = taskRunMessagesToActivityItems(msgs, runId);
    const tool = items.find((i) => i.type === "tool") as ToolItem;
    expect(tool.status).toBe("complete");
    expect(tool.id).toBe(`${runId}:2`);
  });
});
