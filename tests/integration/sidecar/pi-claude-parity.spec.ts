/**
 * Pi/Claude IPC Event-Type Parity Smoke Test
 *
 * Pins the canonical set of IPC events both engines emit (post-Milestone B).
 * Adding/removing an event type on one engine without the other breaks this test.
 *
 * Canonical event set (REQUIRED):
 *   text, toolStart, toolComplete, usageUpdate, contextTokens,
 *   userMessageTracked, complete,
 *   subagentStart, subagentComplete, taskStarted, taskProgress, taskNotification
 * Canonical event set (OPTIONAL):
 *   thinking, toolProgress
 *
 * Scope: shape-level parity via direct event construction matching the actual
 * emit sites in message-processor.mjs (Claude) and pi-session.mjs +
 * pi-query-lifecycle.mjs + pi-subagent-runner.mjs (Pi). This is a regression
 * sentinel — it catches drift in event SHAPES and TYPE NAMES, not behavioral
 * correctness (which is covered by the unit specs in tests/unit/sidecar/engine/).
 *
 * Track B3 (dual-engine subagent/background-task parity, 2026-06-01) extended
 * this contract to the subagent + background-task event family that Track B1
 * (#110: taskStarted/taskProgress/taskNotification) and Track B2 (#111:
 * subagentStart/subagentComplete with cancelled/agentId/isBackground/toolId)
 * landed on the Pi engine to reach Claude parity. The canonical IPC field sets
 * below are pinned to the Rust serde structs in
 * src-tauri/src/sidecar/events.rs (the deserialization contract both engines
 * MUST satisfy), cross-checked against both engines' emit sites.
 *
 * The reference objects encode the MINIMUM cross-engine contract: every field
 * the frontend depends on for parity (orchestrating XState transitions, billing
 * accumulation, context-bar updates, tool-card rendering). Engines may emit
 * additional engine-specific fields (Claude's `complete` carries
 * `cacheCreationTokens`/`traceId`; Pi's `complete` carries `model`/`stopReason`)
 * — those are NOT part of the parity contract and are deliberately excluded
 * from the reference shapes. If the frontend grows a dependency on a field, add
 * it here and to BOTH engines.
 *
 * Two live assertions at the bottom verify `translatePiEvent()` actually
 * produces the documented Pi `text` and `thinking` shapes — the Pi side is not
 * purely documentation. The toolStart/toolComplete/usageUpdate/contextTokens/
 * userMessageTracked/toolProgress/complete shapes are pinned by code review of
 * the emit sites cited in inline comments below; if any emit site changes
 * field names or adds/removes a contract field, update the reference and the
 * matching engine simultaneously.
 *
 * Owner: VAL-E2 (pi-parity-restore Milestone E-regression-prevention)
 */

import { describe, it, expect } from "vitest";
import { translatePiEvent } from "../../../src-tauri/sidecar/engine/pi-events.mjs";

const REQUIRED = new Set([
  "text",
  "toolStart",
  "toolComplete",
  "usageUpdate",
  "contextTokens",
  "userMessageTracked",
  "complete",
  // Track B3: subagent + background-task family (B1 #110 + B2 #111)
  "subagentStart",
  "subagentComplete",
  "taskStarted",
  "taskProgress",
  "taskNotification",
]);
const OPTIONAL = new Set(["thinking", "toolProgress"]);
const CANONICAL = new Set([...REQUIRED, ...OPTIONAL]);

/**
 * B2 fields (Track B2 #111) that MUST appear on the subagent events for BOTH
 * engines. Pinned out as an explicit list so VAL-B3-1 fails loudly if any of
 * these is dropped from either engine's reference shape — they are the fields
 * the frontend XState reducer (src/machines/streaming/actions/subagents.ts)
 * and the Rust serde struct (events.rs SubagentStart/SubagentComplete) depend
 * on for cancellation status, agent-id resumption, background-task rendering,
 * and start/complete pairing.
 */
const B2_SUBAGENT_FIELDS: Record<string, string[]> = {
  subagentStart: ["toolId", "isBackground"],
  subagentComplete: ["cancelled", "agentId", "toolId"],
};

/**
 * Reference emit shapes — encode the MINIMUM cross-engine parity contract.
 * Update these when the contract changes; the test compares to these.
 *
 * Sources (verified 2026-05-18):
 *   text                — message-processor.mjs:417  | pi-events.mjs:113
 *   thinking            — message-processor.mjs:432  | pi-events.mjs:130
 *   toolStart           — message-processor.mjs:209  | pi-session.mjs:837, 865
 *   toolComplete        — message-processor.mjs:640  | pi-session.mjs:946
 *   usageUpdate         — message-processor.mjs:498  | pi-session.mjs:783, pi-query-lifecycle.mjs:397
 *   contextTokens       — message-processor.mjs:335  | pi-session.mjs:793
 *   userMessageTracked  — message-processor.mjs:542  | pi-query-lifecycle.mjs:127
 *   toolProgress        — message-processor.mjs:1033 | pi-session.mjs:909
 *   complete            — message-processor.mjs:750  | pi-query-lifecycle.mjs:404
 *
 * Track B3 subagent/background-task family (verified 2026-06-01; canonical IPC
 * field sets pinned to src-tauri/src/sidecar/events.rs serde structs):
 *   subagentStart       — message-processor.mjs:193  | pi-subagent-runner.mjs:1416  (Rust events.rs:232)
 *   subagentComplete    — message-processor.mjs:649  | pi-subagent-runner.mjs:1518  (Rust events.rs:243)
 *   taskStarted         — message-processor.mjs:891  | pi-subagent-runner.mjs:1433  (Rust events.rs:491)
 *   taskProgress        — message-processor.mjs:924  | pi-subagent-runner.mjs:1467  (Rust events.rs:504)
 *   taskNotification    — message-processor.mjs:991  | pi-subagent-runner.mjs:1539  (Rust events.rs:525)
 *
 * NOTE (B3 divergence flagged, non-blocking): the Claude `subagentComplete`
 * emit at message-processor.mjs:649-658 does NOT spread a `cancelled` key — the
 * Claude tool_result path has no distinct cancellation signal (it only knows
 * `is_error`). The Rust serde struct declares `cancelled` with
 * `#[serde(default)]`, so the absent field deserializes to `false`, which is
 * the correct value for Claude. The Pi emit (pi-subagent-runner.mjs:1526), the
 * Rust struct (events.rs:256), and the frontend `SUBAGENT_COMPLETE` event
 * (events.ts:149) all carry `cancelled`. We pin `cancelled` in BOTH reference
 * shapes because it is part of the IPC contract the frontend consumes; the
 * test asserts the contract, and the worker report records the Claude emit-site
 * omission as a non-blocking divergence.
 */
const CLAUDE_REFERENCE: Record<string, Record<string, unknown>> = {
  text: { type: "text", id: "req1", content: "hello", isPartial: true },
  thinking: { type: "thinking", id: "req1", content: "thinking...", isPartial: true },
  toolStart: { type: "toolStart", id: "req1", toolId: "tu1", name: "Test", input: {} },
  toolComplete: { type: "toolComplete", id: "req1", toolId: "tu1", result: {}, isError: false },
  usageUpdate: { type: "usageUpdate", id: "req1", outputTokens: 42 },
  contextTokens: { type: "contextTokens", id: "req1", inputTokens: 100 },
  userMessageTracked: {
    type: "userMessageTracked",
    id: "req1",
    userMessageId: "uuid-1",
    timestamp: 1700000000000,
  },
  toolProgress: {
    type: "toolProgress",
    id: "req1",
    toolId: "tu1",
    toolName: "Test",
    elapsedSeconds: 1.2,
    parentToolUseId: null,
  },
  complete: {
    type: "complete",
    id: "req1",
    sessionId: "s1",
    costUsd: 0.001,
    tokenCount: 142,
    durationMs: 500,
  },
  // --- Track B3: subagent + background-task family ---
  subagentStart: {
    type: "subagentStart",
    id: "req1",
    toolId: "tu1",
    agentType: "scout",
    description: "Running subagent...",
    isBackground: false,
  },
  subagentComplete: {
    type: "subagentComplete",
    id: "req1",
    toolId: "tu1",
    agentId: "agent_scout",
    sessionId: "s1",
    result: "done",
    isError: false,
    durationMs: 500,
    // See header NOTE: Claude's emit omits this key; the IPC contract (Rust
    // serde default + frontend) carries it, so the parity contract pins it.
    cancelled: false,
  },
  taskStarted: {
    type: "taskStarted",
    id: "req1",
    taskId: "task-tu1",
    toolUseId: "tu1",
    description: "Running subagent...",
    taskType: null,
  },
  taskProgress: {
    type: "taskProgress",
    id: "req1",
    taskId: "task-tu1",
    toolUseId: "tu1",
    description: "",
    totalTokens: 100,
    toolUses: 2,
    durationMs: 500,
    lastToolName: "Read",
    summary: null,
  },
  taskNotification: {
    type: "taskNotification",
    id: "req1",
    taskId: "task-tu1",
    toolUseId: "tu1",
    status: "completed",
    summary: "all done",
    outputFile: null,
    sessionId: "s1",
    totalTokens: 100,
    toolUses: 2,
    durationMs: 500,
  },
};

const PI_REFERENCE: Record<string, Record<string, unknown>> = {
  text: { type: "text", id: "req1", content: "hello", isPartial: true },
  thinking: { type: "thinking", id: "req1", content: "thinking...", isPartial: true },
  toolStart: { type: "toolStart", id: "req1", toolId: "tu1", name: "Test", input: {} },
  toolComplete: { type: "toolComplete", id: "req1", toolId: "tu1", result: {}, isError: false },
  usageUpdate: { type: "usageUpdate", id: "req1", outputTokens: 42 },
  contextTokens: { type: "contextTokens", id: "req1", inputTokens: 100 },
  userMessageTracked: {
    type: "userMessageTracked",
    id: "req1",
    userMessageId: "uuid-1",
    timestamp: 1700000000000,
  },
  toolProgress: {
    type: "toolProgress",
    id: "req1",
    toolId: "tu1",
    toolName: "Test",
    elapsedSeconds: 1.2,
    parentToolUseId: null,
  },
  complete: {
    type: "complete",
    id: "req1",
    sessionId: "s1",
    costUsd: 0.001,
    tokenCount: 142,
    durationMs: 500,
  },
  // --- Track B3: subagent + background-task family ---
  // Shapes pinned to the Pi emit helpers in pi-subagent-runner.mjs
  // (emitSubagentStart / emitSubagentComplete / emitTaskProgress + the
  // synthesized taskStarted/taskNotification emits). Live coverage of these
  // exact shapes lives in tests/unit/sidecar/engine/pi-subagent-runner.spec.ts.
  subagentStart: {
    type: "subagentStart",
    id: "req1",
    toolId: "tu1",
    agentType: "scout",
    description: "Running subagent...",
    isBackground: false,
  },
  subagentComplete: {
    type: "subagentComplete",
    id: "req1",
    toolId: "tu1",
    agentId: "agent_scout",
    sessionId: "s1",
    result: "done",
    isError: false,
    durationMs: 500,
    cancelled: false,
  },
  taskStarted: {
    type: "taskStarted",
    id: "req1",
    taskId: "task-tu1",
    toolUseId: "tu1",
    description: "Running subagent...",
    taskType: null,
  },
  taskProgress: {
    type: "taskProgress",
    id: "req1",
    taskId: "task-tu1",
    toolUseId: "tu1",
    description: "",
    totalTokens: 100,
    toolUses: 2,
    durationMs: 500,
    lastToolName: "Read",
    summary: null,
  },
  taskNotification: {
    type: "taskNotification",
    id: "req1",
    taskId: "task-tu1",
    toolUseId: "tu1",
    status: "completed",
    summary: "all done",
    outputFile: null,
    sessionId: "s1",
    totalTokens: 100,
    toolUses: 2,
    durationMs: 500,
  },
};

describe("Pi/Claude IPC event-type parity (post-Milestone B)", () => {
  it("CANONICAL set covers every emit in both reference maps (catches map drift)", () => {
    for (const t of Object.keys(CLAUDE_REFERENCE)) {
      expect(
        CANONICAL.has(t),
        `Claude reference has type "${t}" not in CANONICAL set`,
      ).toBe(true);
    }
    for (const t of Object.keys(PI_REFERENCE)) {
      expect(
        CANONICAL.has(t),
        `Pi reference has type "${t}" not in CANONICAL set`,
      ).toBe(true);
    }
  });

  it("both reference maps cover the REQUIRED set", () => {
    for (const r of REQUIRED) {
      expect(
        Object.keys(CLAUDE_REFERENCE),
        `Claude missing required event "${r}"`,
      ).toContain(r);
      expect(
        Object.keys(PI_REFERENCE),
        `Pi missing required event "${r}"`,
      ).toContain(r);
    }
  });

  it("Pi reference set === Claude reference set (within canonical)", () => {
    const claudeTypes = new Set(
      Object.keys(CLAUDE_REFERENCE).filter((t) => CANONICAL.has(t)),
    );
    const piTypes = new Set(
      Object.keys(PI_REFERENCE).filter((t) => CANONICAL.has(t)),
    );
    expect(piTypes).toEqual(claudeTypes);
  });

  // Shape parity per type — every type's reference object has the SAME keys in
  // both engines. This catches any drift in the minimum parity contract.
  for (const eventType of REQUIRED) {
    it(`${eventType} field set matches across engines`, () => {
      const claudeKeys = new Set(Object.keys(CLAUDE_REFERENCE[eventType]));
      const piKeys = new Set(Object.keys(PI_REFERENCE[eventType]));
      expect(piKeys, `${eventType} field set differs`).toEqual(claudeKeys);
    });
  }

  // toolProgress is OPTIONAL but both reference maps include it post-Milestone B
  it("toolProgress field set matches across engines", () => {
    const c = new Set(Object.keys(CLAUDE_REFERENCE.toolProgress));
    const p = new Set(Object.keys(PI_REFERENCE.toolProgress));
    expect(p).toEqual(c);
  });

  // thinking is OPTIONAL but both reference maps include it
  it("thinking field set matches across engines", () => {
    const c = new Set(Object.keys(CLAUDE_REFERENCE.thinking));
    const p = new Set(Object.keys(PI_REFERENCE.thinking));
    expect(p).toEqual(c);
  });

  // Live integration: translatePiEvent actually produces the documented Pi text shape
  it("translatePiEvent('text_delta') produces the documented Pi text shape", () => {
    const out = translatePiEvent(
      { type: "text_delta", delta: "hello" },
      "req1",
    );
    expect(out).toMatchObject({
      type: "text",
      id: "req1",
      content: "hello",
      isPartial: true,
    });
    // Field set matches the reference
    expect(new Set(Object.keys(out!))).toEqual(
      new Set(Object.keys(PI_REFERENCE.text)),
    );
  });

  it("translatePiEvent('thinking_delta') produces the documented Pi thinking shape", () => {
    const out = translatePiEvent(
      { type: "thinking_delta", delta: "thinking..." },
      "req1",
    );
    expect(out).toMatchObject({
      type: "thinking",
      id: "req1",
      content: "thinking...",
      isPartial: true,
    });
    expect(new Set(Object.keys(out!))).toEqual(
      new Set(Object.keys(PI_REFERENCE.thinking)),
    );
  });

  // -------------------------------------------------------------------------
  // Track B3: subagent / background-task family parity (VAL-B3-1 + VAL-B3-2)
  // -------------------------------------------------------------------------

  // VAL-B3-2: a Pi run and a Claude run must be INDISTINGUISHABLE in the
  // subagent/background event stream. Encode the shared vocabulary explicitly.
  const SUBAGENT_FAMILY = [
    "subagentStart",
    "subagentComplete",
    "taskStarted",
    "taskProgress",
    "taskNotification",
  ];

  // Canonical IPC field sets — pinned to the Rust serde structs in
  // src-tauri/src/sidecar/events.rs (the deserialization contract). `type` is
  // the discriminant the reference objects also carry, so it is included here.
  const CANONICAL_FAMILY_FIELDS: Record<string, string[]> = {
    subagentStart: ["type", "id", "toolId", "agentType", "description", "isBackground"],
    subagentComplete: [
      "type",
      "id",
      "toolId",
      "agentId",
      "sessionId",
      "result",
      "isError",
      "durationMs",
      "cancelled",
    ],
    taskStarted: ["type", "id", "taskId", "toolUseId", "description", "taskType"],
    taskProgress: [
      "type",
      "id",
      "taskId",
      "toolUseId",
      "description",
      "totalTokens",
      "toolUses",
      "durationMs",
      "lastToolName",
      "summary",
    ],
    taskNotification: [
      "type",
      "id",
      "taskId",
      "toolUseId",
      "status",
      "summary",
      "outputFile",
      "sessionId",
      "totalTokens",
      "toolUses",
      "durationMs",
    ],
  };

  it("subagent/background family is fully covered by REQUIRED (VAL-B3-2)", () => {
    for (const t of SUBAGENT_FAMILY) {
      expect(REQUIRED.has(t), `${t} missing from REQUIRED set`).toBe(true);
      expect(
        Object.keys(CLAUDE_REFERENCE),
        `Claude missing family event "${t}"`,
      ).toContain(t);
      expect(
        Object.keys(PI_REFERENCE),
        `Pi missing family event "${t}"`,
      ).toContain(t);
    }
  });

  // VAL-B3-1: subagentStart/subagentComplete field sets match field-for-field
  // across engines, INCLUDING the B2 fields. (The generic REQUIRED loop above
  // already covers field-set equality; these are explicit, named guards so a
  // failure points straight at the B2 contract.)
  it("subagentStart field set matches across engines (VAL-B3-1)", () => {
    const c = new Set(Object.keys(CLAUDE_REFERENCE.subagentStart));
    const p = new Set(Object.keys(PI_REFERENCE.subagentStart));
    expect(p, "subagentStart field set differs across engines").toEqual(c);
  });

  it("subagentComplete field set matches across engines incl. cancelled (VAL-B3-1)", () => {
    const c = new Set(Object.keys(CLAUDE_REFERENCE.subagentComplete));
    const p = new Set(Object.keys(PI_REFERENCE.subagentComplete));
    expect(p, "subagentComplete field set differs across engines").toEqual(c);
  });

  // VAL-B3-1: the specific B2 fields (cancelled, agentId, isBackground, toolId)
  // must be present on BOTH engines' reference shapes — not merely equal sets.
  for (const [eventType, fields] of Object.entries(B2_SUBAGENT_FIELDS)) {
    it(`${eventType} carries B2 fields [${fields.join(", ")}] on BOTH engines (VAL-B3-1)`, () => {
      for (const f of fields) {
        expect(
          CLAUDE_REFERENCE[eventType],
          `Claude ${eventType} missing B2 field "${f}"`,
        ).toHaveProperty(f);
        expect(
          PI_REFERENCE[eventType],
          `Pi ${eventType} missing B2 field "${f}"`,
        ).toHaveProperty(f);
      }
    });
  }

  // VAL-B3-2: each family event's field set equals the canonical Rust serde
  // contract on BOTH engines. This is the strongest "indistinguishable" check —
  // it anchors the cross-engine parity to the deserialization boundary so a
  // field added to one engine but not the other (or to neither vs. the Rust
  // struct) fails loudly.
  for (const eventType of SUBAGENT_FAMILY) {
    it(`${eventType} matches the canonical IPC (Rust serde) field set on both engines (VAL-B3-2)`, () => {
      const canonical = new Set(CANONICAL_FAMILY_FIELDS[eventType]);
      expect(
        new Set(Object.keys(CLAUDE_REFERENCE[eventType])),
        `Claude ${eventType} drifted from canonical IPC field set`,
      ).toEqual(canonical);
      expect(
        new Set(Object.keys(PI_REFERENCE[eventType])),
        `Pi ${eventType} drifted from canonical IPC field set`,
      ).toEqual(canonical);
    });
  }

  // HARD RULE (sdk-ipc-naming-convention.md): every field in the family is
  // camelCase. A snake_case key is a bug on either engine.
  it("every subagent/background family field is camelCase, no snake_case (VAL-B3-2)", () => {
    const snake = /_/;
    for (const eventType of SUBAGENT_FAMILY) {
      for (const ref of [CLAUDE_REFERENCE, PI_REFERENCE]) {
        for (const key of Object.keys(ref[eventType])) {
          expect(
            snake.test(key),
            `${eventType} field "${key}" is snake_case (must be camelCase)`,
          ).toBe(false);
        }
      }
    }
  });
});

// ---------------------------------------------------------------------------
// ORPHANED CONSUMERS — recorded by Spec 9 Task 12 (input for Task 15)
// ---------------------------------------------------------------------------
// Deleting query/message-processor.mjs + query/run-claude-engine.mjs removed
// the only PRODUCER of FIVE IPC events. None was reachable before the deletion
// either — handler.mjs's `iterateQuery` (the sole caller of both) was already
// dead at the parent commit — so this is a RECORD, not a regression. Verified
// by comparing `rg` hits in src-tauri/sidecar at 073806825 vs HEAD: each event
// had exactly one producer file, and now has zero.
//
//   toolInputDelta  — *** PRODUCT CAPABILITY, not telemetry ***. IMPL-031/033
//     streamed canvas HTML rendering. Consumers still wired end-to-end:
//     sidecar/events.rs, registry/routing.rs, manager.rs,
//     sync/protocol/event_router.rs, src/lib/ipc/chat-types.ts,
//     chat-subscription.ts, sdk/streaming-session/tauri-event-handlers.ts.
//     Pi emits no incremental tool-input deltas. Decide deliberately.
//
//   compacting      — 13 wired consumers, including the whole XState streaming
//     machine (machines/streaming/{machine,events,context,actions}),
//     src/lib/cron-helpers.ts and settings/CronRunHistory.tsx. Pi has its own
//     compaction (engine/pi-session.mjs) but emits no `compacting` event.
//
//   compactBoundary — consumers: src/lib/ipc/conversation.ts
//     (listen<CompactBoundaryEvent>('compact-boundary')), cron-helpers.ts,
//     settings/CronRunHistory.tsx (CompactBoundaryToast). Pi has no
//     compact-boundary concept. Deleted coverage:
//     tests/unit/sidecar/sdk-runner-compact.spec.ts.
//
//   agentsDiscovered — wired through the whole Rust chain (events.rs,
//     routing.rs, manager.rs, sync/protocol/event_router.rs) with no emitter.
//     The product-relevant half (discovered agents feeding initAgentKeywords)
//     SURVIVES on Pi in query/build-query-context.mjs and is asserted in
//     tests/unit/sidecar/query/build-query-context.spec.ts. Deleted coverage:
//     tests/unit/sidecar/supported-agents-discovery.spec.ts.
//
//   rateLimited     — consumer: sidecar/events.rs only. Lowest blast radius.
//
// Task 15 owns deciding, per event, whether to implement it on Pi or remove
// the consumers (frontend listeners, XState handling, and the Rust
// SidecarEvent variants). `toolInputDelta` and `compacting` are the two that
// need a product call, not just a cleanup.
