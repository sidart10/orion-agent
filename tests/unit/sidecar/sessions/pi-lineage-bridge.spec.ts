import { spawn } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const BRIDGE_URL = pathToFileURL(
  resolve(process.cwd(), "src-tauri/sidecar/sessions/pi-lineage-bridge.mjs"),
).href;
const CONTEXT_URL = pathToFileURL(
  resolve(process.cwd(), "src-tauri/sidecar/query/conversation-context.mjs"),
).href;
const CHILD_FIXTURE = resolve(
  process.cwd(),
  "tests/unit/sidecar/sessions/fixtures/pi-lineage-child.mjs",
);

let root: string;
let previousAppDataDir: string | undefined;
let previousBoundConversationId: string | undefined;
let previousProcessGeneration: string | undefined;

function sourceFile(conversationId: string): string {
  return join(root, "pi-sessions", conversationId, "source.jsonl");
}

function targetDir(conversationId: string): string {
  return join(root, "pi-sessions", conversationId);
}

function contextFile(conversationId: string): string {
  return join(root, "context", `${conversationId}.json`);
}

function claimFile(conversationId: string): string {
  return join(root, "pi-lineage", `${conversationId}.claim.json`);
}

function resultFile(conversationId: string): string {
  return join(root, "pi-lineage", `${conversationId}.result.json`);
}

function seedSnapshotFile(conversationId: string): string {
  return join(root, "pi-lineage", `${conversationId}.seed-snapshot.json`);
}

function cloneReservationFile(conversationId: string): string {
  return join(root, "pi-lineage", `${conversationId}.clone-reservation.json`);
}

function cloneConflictFile(conversationId: string): string {
  return join(root, "pi-lineage", `${conversationId}.clone-conflict.json`);
}

function cloneReceiptFile(conversationId: string): string {
  return join(targetDir(conversationId), ".orion-lineage-receipt.json");
}

function cloneReservationMarkerFile(conversationId: string): string {
  return join(targetDir(conversationId), ".orion-lineage-reservation.json");
}

function cloneStageNames(): string[] {
  const sessionsDir = join(root, "pi-sessions");
  return existsSync(sessionsDir)
    ? readdirSync(sessionsDir).filter((entry) => entry.startsWith(".lineage-"))
    : [];
}

function tempFiles(dir: string): string[] {
  return existsSync(dir)
    ? readdirSync(dir)
        .filter((entry) => entry.endsWith(".tmp"))
        .map((entry) => join(dir, entry))
    : [];
}

function baseInput(overrides: Record<string, unknown> = {}) {
  return {
    operationId: "lineage-operation",
    executionOwnerConversationId: "source-conversation",
    mode: "fork",
    sources: [
      {
        conversationId: "source-conversation",
        runtimeKind: "unknown",
        runtimeSessionId: null,
      },
    ],
    targetConversationId: "target-conversation",
    targetCwd: resolve(root, "target-cwd"),
    transcript: [
      { role: "user", content: "hello" },
      { role: "assistant", content: "hi" },
    ],
    ...overrides,
  };
}

async function bridge() {
  return import(BRIDGE_URL);
}

function writePiSource(conversationId: string, runtimeSessionId: string): string {
  const file = sourceFile(conversationId);
  mkdirSync(join(root, "pi-sessions", conversationId), { recursive: true });
  const entries = [
    {
      type: "session",
      version: 3,
      id: runtimeSessionId,
      timestamp: "2026-07-21T00:00:00.000Z",
      cwd: resolve(root, "source-cwd"),
    },
    {
      type: "message",
      id: "user-1",
      parentId: null,
      timestamp: "2026-07-21T00:00:01.000Z",
      message: { role: "user", content: [{ type: "text", text: "hello" }] },
    },
    {
      type: "message",
      id: "assistant-1",
      parentId: "user-1",
      timestamp: "2026-07-21T00:00:02.000Z",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "hi" }],
        stopReason: "stop",
      },
    },
  ];
  writeFileSync(file, `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
  return file;
}

function writeValidLookingCloneTarget(sourcePath: string, runtimeSessionId: string): string {
  const targetPath = join(targetDir("target-conversation"), "target.jsonl");
  mkdirSync(targetDir("target-conversation"), { recursive: true });
  const sourceEntries = readFileSync(sourcePath, "utf8")
    .trim()
    .split("\n")
    .slice(1)
    .map((line) => JSON.parse(line));
  writeFileSync(
    targetPath,
    `${[
      {
        type: "session",
        version: 3,
        id: runtimeSessionId,
        timestamp: "2026-07-21T00:00:03.000Z",
        cwd: resolve(root, "target-cwd"),
        parentSession: resolve(sourcePath),
      },
      ...sourceEntries,
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n")}\n`,
  );
  return targetPath;
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function runLineageChild(
  input: Record<string, unknown>,
  crashStage?: string,
  processGeneration = "17",
): Promise<{
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  payload: any;
}> {
  return new Promise((resolveChild, rejectChild) => {
    const encoded = Buffer.from(JSON.stringify(input)).toString("base64url");
    const child = spawn(process.execPath, [CHILD_FIXTURE, encoded, crashStage ?? ""], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        ORION_APP_DATA_DIR: root,
        ORION_BOUND_CONVERSATION_ID: String(input.executionOwnerConversationId),
        ORION_PROCESS_GENERATION: processGeneration,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", rejectChild);
    child.on("close", (code, signal) => {
      const line = stdout.trim().split("\n").filter(Boolean).at(-1);
      let payload = null;
      if (line) {
        try {
          payload = JSON.parse(line);
        } catch {
          payload = null;
        }
      }
      resolveChild({ code, signal, stdout, stderr, payload });
    });
  });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "orion-test-pi-lineage-"));
  previousAppDataDir = process.env.ORION_APP_DATA_DIR;
  previousBoundConversationId = process.env.ORION_BOUND_CONVERSATION_ID;
  previousProcessGeneration = process.env.ORION_PROCESS_GENERATION;
  process.env.ORION_APP_DATA_DIR = root;
  process.env.ORION_BOUND_CONVERSATION_ID = "source-conversation";
  process.env.ORION_PROCESS_GENERATION = "17";
});

afterEach(async () => {
  const context = await import(CONTEXT_URL);
  context._reset();
  if (previousAppDataDir === undefined) delete process.env.ORION_APP_DATA_DIR;
  else process.env.ORION_APP_DATA_DIR = previousAppDataDir;
  if (previousBoundConversationId === undefined) {
    delete process.env.ORION_BOUND_CONVERSATION_ID;
  } else {
    process.env.ORION_BOUND_CONVERSATION_ID = previousBoundConversationId;
  }
  if (previousProcessGeneration === undefined) {
    delete process.env.ORION_PROCESS_GENERATION;
  } else {
    process.env.ORION_PROCESS_GENERATION = previousProcessGeneration;
  }
  rmSync(root, { recursive: true, force: true });
});

describe("preparePiLineage", () => {
  it("forks valid Pi persistence without mutating the source", async () => {
    const sourcePath = writePiSource("source-conversation", "source-runtime");
    const sourceBytes = readFileSync(sourcePath);
    const { preparePiLineage } = await import(BRIDGE_URL);

    const result = await preparePiLineage({
      operationId: "fork-operation",
      executionOwnerConversationId: "source-conversation",
      mode: "fork",
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
      targetConversationId: "target-conversation",
      targetCwd: resolve(root, "target-cwd"),
      transcript: [
        { role: "user", content: "hello" },
        { role: "assistant", content: "hi" },
      ],
    });

    expect(result).toMatchObject({ action: "cloned", runtimeKind: "pi" });
    expect(result.runtimeSessionId).toEqual(expect.any(String));
    expect(result.runtimeSessionId).not.toBe("source-runtime");
    expect(readFileSync(sourcePath)).toEqual(sourceBytes);

    const targetFiles = readdirSync(targetDir("target-conversation")).filter((file) =>
      file.endsWith(".jsonl"),
    );
    expect(targetFiles).toHaveLength(1);
    const targetLines = readFileSync(
      join(targetDir("target-conversation"), targetFiles[0]),
      "utf8",
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(targetLines[0]).toMatchObject({
      type: "session",
      id: result.runtimeSessionId,
      cwd: resolve(root, "target-cwd"),
      parentSession: resolve(sourcePath),
    });
    expect(targetLines.slice(1)).toEqual(
      readFileSync(sourcePath, "utf8")
        .trim()
        .split("\n")
        .slice(1)
        .map((line) => JSON.parse(line)),
    );
    expect(JSON.parse(readFileSync(cloneReceiptFile("target-conversation"), "utf8"))).toMatchObject({
      schema: "orion.pi-lineage.clone-receipt",
      version: 2,
      inputDigest: result.inputDigest,
      executionOwnerConversationId: "source-conversation",
      processGeneration: "17",
      source: {
        conversationId: "source-conversation",
        runtimeSessionId: "source-runtime",
        path: resolve(sourcePath),
      },
      target: {
        conversationId: "target-conversation",
        runtimeSessionId: result.runtimeSessionId,
        jsonlFilename: targetFiles[0],
        parentSession: resolve(sourcePath),
      },
    });
  });

  it("uses valid Pi persistence for a converted legacy parent without touching legacy bytes", async () => {
    writePiSource("source-conversation", "source-runtime");
    const legacyDir = join(root, "sdk-sessions");
    const legacyPath = join(legacyDir, "legacy-runtime.jsonl");
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(legacyPath, "legacy-source-bytes\n");
    const legacyBytes = readFileSync(legacyPath);
    const { preparePiLineage } = await bridge();

    const result = await preparePiLineage(
      baseInput({
        sources: [
          {
            conversationId: "source-conversation",
            runtimeKind: "legacy",
            runtimeSessionId: "source-runtime",
          },
        ],
      }),
    );

    expect(result.action).toBe("cloned");
    expect(result.runtimeKind).toBe("pi");
    expect(readFileSync(legacyPath)).toEqual(legacyBytes);
  });

  it("atomically seeds bounded context when Pi persistence is missing", async () => {
    const { preparePiLineage } = await bridge();
    const result = await preparePiLineage(baseInput());

    expect(result).toMatchObject({
      action: "seeded",
      runtimeKind: "unknown",
      runtimeSessionId: null,
    });
    expect(JSON.parse(readFileSync(contextFile("target-conversation"), "utf8"))).toMatchObject({
      turns: [
        { role: "user", content: "hello" },
        { role: "assistant", content: "hi" },
      ],
      lineageReceipt: {
        schema: "orion.pi-lineage.seed-receipt",
        version: 2,
        inputDigest: result.inputDigest,
        executionOwnerConversationId: "source-conversation",
        processGeneration: "17",
        targetConversationId: "target-conversation",
      },
    });
    expect(existsSync(targetDir("target-conversation"))).toBe(false);
  });

  it("always seeds the ordered transcript for a true multi-source merge", async () => {
    process.env.ORION_BOUND_CONVERSATION_ID = "source-one";
    writePiSource("source-one", "runtime-one");
    writePiSource("source-two", "runtime-two");
    const transcript = [
      { role: "user", content: "from source one" },
      { role: "assistant", content: "source one answer" },
      { role: "user", content: "from source two" },
      { role: "assistant", content: "source two answer" },
    ];
    const { preparePiLineage } = await bridge();
    const result = await preparePiLineage(
      baseInput({
        executionOwnerConversationId: "source-one",
        mode: "merge",
        sources: [
          {
            conversationId: "source-one",
            runtimeKind: "pi",
            runtimeSessionId: "runtime-one",
          },
          {
            conversationId: "source-two",
            runtimeKind: "pi",
            runtimeSessionId: "runtime-two",
          },
        ],
        transcript,
      }),
    );

    expect(result).toMatchObject({ action: "seeded", runtimeKind: "unknown" });
    expect(JSON.parse(readFileSync(contextFile("target-conversation"), "utf8"))).toMatchObject({
      turns: transcript,
      lineageReceipt: {
        schema: "orion.pi-lineage.seed-receipt",
        executionOwnerConversationId: "source-one",
        processGeneration: "17",
      },
    });
    expect(existsSync(targetDir("target-conversation"))).toBe(false);
  });

  it.each([
    {
      name: "missing bound owner",
      configure() {
        delete process.env.ORION_BOUND_CONVERSATION_ID;
      },
      expectedCode: "LINEAGE_OWNER_MISMATCH",
    },
    {
      name: "mismatched command owner",
      configure() {},
      input: { executionOwnerConversationId: "different-owner" },
      expectedCode: "LINEAGE_OWNER_MISMATCH",
    },
    {
      name: "owner different from source zero",
      configure() {
        process.env.ORION_BOUND_CONVERSATION_ID = "different-owner";
      },
      input: { executionOwnerConversationId: "different-owner" },
      expectedCode: "LINEAGE_OWNER_MISMATCH",
    },
    {
      name: "missing process generation",
      configure() {
        delete process.env.ORION_PROCESS_GENERATION;
      },
      expectedCode: "LINEAGE_PROCESS_GENERATION_MISSING",
    },
    {
      name: "invalid process generation",
      configure() {
        process.env.ORION_PROCESS_GENERATION = "not-a-generation";
      },
      expectedCode: "LINEAGE_PROCESS_GENERATION_MISSING",
    },
  ])("rejects $name before any lineage side effect", async ({ configure, input, expectedCode }) => {
    configure();
    const withLocks = vi.fn();
    const evictSource = vi.fn();
    const { preparePiLineage } = await bridge();

    await expect(
      preparePiLineage(baseInput(input), { withLocks, evictSource }),
    ).rejects.toMatchObject({ code: expectedCode });
    expect(withLocks).not.toHaveBeenCalled();
    expect(evictSource).not.toHaveBeenCalled();
    expect(existsSync(join(root, "pi-lineage"))).toBe(false);
    expect(existsSync(join(root, "context"))).toBe(false);
    expect(existsSync(join(root, "pi-sessions"))).toBe(false);
  });

  it.each([
    ["operationId", "lineage\0operation"],
    ["operationId", "lineage:operation"],
    ["operationId", "lineage-café"],
    ["operationId", "x".repeat(129)],
    ["targetConversationId", "target/conversation"],
    ["targetConversationId", "target conversation"],
    ["targetConversationId", "target\0conversation"],
    ["targetConversationId", "target-café"],
    ["targetConversationId", "x".repeat(129)],
  ])("rejects unsafe durable $0 before filesystem or lock effects", async (field, value) => {
    const withLocks = vi.fn();
    const evictSource = vi.fn();
    const { preparePiLineage } = await bridge();

    await expect(
      preparePiLineage(baseInput({ [field]: value }), { withLocks, evictSource }),
    ).rejects.toMatchObject({ code: "INVALID_LINEAGE_INPUT" });
    expect(withLocks).not.toHaveBeenCalled();
    expect(evictSource).not.toHaveBeenCalled();
    expect(existsSync(join(root, "pi-lineage"))).toBe(false);
    expect(existsSync(join(root, "context"))).toBe(false);
    expect(existsSync(join(root, "pi-sessions"))).toBe(false);
  });

  it.each(["source/conversation", "source conversation", "source\0conversation", "source-café", "x".repeat(129)])(
    "rejects unsafe durable source ID before filesystem or lock effects: %o",
    async (conversationId) => {
      const withLocks = vi.fn();
      const evictSource = vi.fn();
      const { preparePiLineage } = await bridge();

      await expect(
        preparePiLineage(
          baseInput({
            sources: [{ conversationId, runtimeKind: "unknown", runtimeSessionId: null }],
          }),
          { withLocks, evictSource },
        ),
      ).rejects.toMatchObject({ code: "INVALID_LINEAGE_INPUT" });
      expect(withLocks).not.toHaveBeenCalled();
      expect(evictSource).not.toHaveBeenCalled();
      expect(existsSync(join(root, "pi-lineage"))).toBe(false);
      expect(existsSync(join(root, "context"))).toBe(false);
      expect(existsSync(join(root, "pi-sessions"))).toBe(false);
    },
  );

  it("accepts the 128-byte durable ID boundary", async () => {
    const { preparePiLineage } = await bridge();
    const result = await preparePiLineage(
      baseInput({
        operationId: `o${"a".repeat(127)}`,
        targetConversationId: `t${"b".repeat(127)}`,
      }),
    );

    expect(result).toMatchObject({ action: "seeded", runtimeKind: "unknown" });
  });

  it("bounds transcript content to 2000 UTF-16 units without splitting an astral scalar", async () => {
    const exactBoundary = `${"😀".repeat(999)}ab`;
    const oversized = "😀".repeat(1_001);
    const { preparePiLineage } = await bridge();
    await preparePiLineage(
      baseInput({
        transcript: [
          { role: "user", content: exactBoundary },
          { role: "assistant", content: oversized },
        ],
      }),
    );

    const context = JSON.parse(readFileSync(contextFile("target-conversation"), "utf8"));
    expect(context.turns[0].content).toBe(exactBoundary);
    expect(context.turns[0].content.length).toBe(2_000);
    expect(context.turns[1].content.length).toBeLessThanOrEqual(2_000);
    expect(context.turns[1].content).toMatch(/\.\.\. \[truncated\]$/);
    expect(
      Array.from(context.turns[1].content).every((scalar) => {
        const codePoint = scalar.codePointAt(0)!;
        return codePoint < 0xd800 || codePoint > 0xdfff;
      }),
    ).toBe(true);
  });

  it("true multi-source merge never probes, locks, or evicts source Pi state", async () => {
    process.env.ORION_BOUND_CONVERSATION_ID = "source-one";
    mkdirSync(targetDir("source-one"), { recursive: true });
    mkdirSync(targetDir("source-two"), { recursive: true });
    writeFileSync(sourceFile("source-one"), "corrupt while merge snapshot stays valid\n");
    writeFileSync(sourceFile("source-two"), "also corrupt\n");
    const locked: string[][] = [];
    const evicted: string[] = [];
    const transcript = [
      { role: "user", content: "database snapshot one" },
      { role: "assistant", content: "database snapshot two" },
    ];
    const { preparePiLineage } = await bridge();

    const result = await preparePiLineage(
      baseInput({
        executionOwnerConversationId: "source-one",
        mode: "merge",
        sources: [
          { conversationId: "source-one", runtimeKind: "pi", runtimeSessionId: "one" },
          { conversationId: "source-two", runtimeKind: "pi", runtimeSessionId: "two" },
        ],
        transcript,
      }),
      {
        async withLocks(ids: string[], operation: () => Promise<unknown>) {
          locked.push(ids);
          return operation();
        },
        evictSource(conversationId: string) {
          evicted.push(conversationId);
        },
      },
    );

    expect(result).toMatchObject({ action: "seeded", runtimeKind: "unknown" });
    expect(locked).toEqual([["target-conversation"]]);
    expect(evicted).toEqual([]);
    expect(JSON.parse(readFileSync(contextFile("target-conversation"), "utf8"))).toMatchObject({
      turns: transcript,
    });
  });

  it("returns the same runtime identity as existing on an identical retry", async () => {
    writePiSource("source-conversation", "source-runtime");
    const { preparePiLineage } = await bridge();
    const input = baseInput({
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
    });
    const first = await preparePiLineage(input);
    const second = await preparePiLineage(input);

    expect(second).toEqual({ ...first, action: "existing" });
    expect(readdirSync(targetDir("target-conversation")).filter((file) => file.endsWith(".jsonl"))).toHaveLength(1);
  });

  it("uses the shared source/target lock scope and evicts the source before cloning", async () => {
    writePiSource("source-conversation", "source-runtime");
    const locked: string[][] = [];
    const evicted: string[] = [];
    const { preparePiLineage } = await bridge();

    await preparePiLineage(
      baseInput({
        sources: [
          {
            conversationId: "source-conversation",
            runtimeKind: "pi",
            runtimeSessionId: "source-runtime",
          },
        ],
      }),
      {
        async withLocks(ids: string[], operation: () => Promise<unknown>) {
          locked.push(ids);
          return operation();
        },
        evictSource(conversationId: string) {
          evicted.push(conversationId);
        },
      },
    );

    expect(locked).toEqual([["source-conversation", "target-conversation"]]);
    expect(evicted).toEqual(["source-conversation"]);
  });

  it("keeps a missing-source seed in one source/target lock with one eviction/probe", async () => {
    const locked: string[][] = [];
    const evicted: string[] = [];
    const { preparePiLineage } = await bridge();

    await preparePiLineage(baseInput(), {
      async withLocks(ids: string[], operation: () => Promise<unknown>) {
        locked.push(ids);
        return operation();
      },
      evictSource(conversationId: string) {
        evicted.push(conversationId);
      },
    });

    expect(locked).toEqual([["source-conversation", "target-conversation"]]);
    expect(evicted).toEqual(["source-conversation"]);
  });

  it("waits behind the real live-turn source lock before eviction and clone probing", async () => {
    const sourcePath = writePiSource("source-conversation", "source-runtime");
    const { preparePiLineage } = await bridge();
    const { withPiConversationLocks } = await import(
      "../../../../src-tauri/sidecar/engine/pi-session-host.mjs"
    );
    const held = deferred();
    const release = deferred();
    const evictSource = vi.fn();
    const liveTurn = withPiConversationLocks(["source-conversation"], async () => {
      held.resolve();
      await release.promise;
    });
    await held.promise;

    const preparation = preparePiLineage(
      baseInput({
        sources: [
          {
            conversationId: "source-conversation",
            runtimeKind: "pi",
            runtimeSessionId: "source-runtime",
          },
        ],
      }),
      { evictSource },
    );
    await new Promise((done) => setTimeout(done, 25));
    expect(evictSource).not.toHaveBeenCalled();
    writeFileSync(
      sourcePath,
      `${readFileSync(sourcePath, "utf8")}${JSON.stringify({
        type: "message",
        id: "guarded-append",
        parentId: "assistant-1",
        timestamp: "2026-07-21T00:00:03.000Z",
        message: { role: "user", content: [{ type: "text", text: "guarded" }] },
      })}\n`,
    );
    release.resolve();
    await liveTurn;
    await expect(preparation).resolves.toMatchObject({ action: "cloned" });
    expect(evictSource).toHaveBeenCalledTimes(1);
  });

  it("serializes same-process identical seed races to one first action", async () => {
    const { preparePiLineage } = await bridge();
    const input = baseInput();
    const results = await Promise.all(
      Array.from({ length: 8 }, () => preparePiLineage(input)),
    );

    expect(results.filter((result) => result.action === "seeded")).toHaveLength(1);
    expect(results.filter((result) => result.action === "existing")).toHaveLength(7);
  });

  it("serializes same-process identical clone races to one first action", async () => {
    writePiSource("source-conversation", "source-runtime");
    const { preparePiLineage } = await bridge();
    const input = baseInput({
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
    });
    const results = await Promise.all(
      Array.from({ length: 6 }, () => preparePiLineage(input)),
    );

    expect(results.filter((result) => result.action === "cloned")).toHaveLength(1);
    expect(results.filter((result) => result.action === "existing")).toHaveLength(5);
    expect(new Set(results.map((result) => result.runtimeSessionId)).size).toBe(1);
  });

  it("does not follow or remove a hostile pre-created clone stage symlink", async () => {
    writePiSource("source-conversation", "source-runtime");
    const hostileRoot = join(root, "hostile-stage-target");
    mkdirSync(hostileRoot, { recursive: true });
    const sentinel = join(hostileRoot, "sentinel.txt");
    writeFileSync(sentinel, "untouched\n");
    mkdirSync(join(root, "pi-sessions"), { recursive: true });
    symlinkSync(
      hostileRoot,
      join(root, "pi-sessions", ".lineage-target-conversation-hostile-attempt"),
    );
    const { preparePiLineage } = await bridge();

    await expect(
      preparePiLineage(
        baseInput({
          sources: [
            {
              conversationId: "source-conversation",
              runtimeKind: "pi",
              runtimeSessionId: "source-runtime",
            },
          ],
        }),
        { attemptId: "hostile-attempt" },
      ),
    ).rejects.toMatchObject({ code: "LINEAGE_STAGE_UNAVAILABLE" });
    expect(readFileSync(sentinel, "utf8")).toBe("untouched\n");
    expect(existsSync(hostileRoot)).toBe(true);
  });

  it("serializes separate-process identical seed races to one first action", async () => {
    const input = baseInput();
    const children = await Promise.all(
      Array.from({ length: 4 }, () => runLineageChild(input)),
    );
    expect(children.map((child) => child.code)).toEqual([0, 0, 0, 0]);
    const results = children.map((child) => child.payload?.result);
    expect(results.filter((result) => result?.action === "seeded")).toHaveLength(1);
    expect(results.filter((result) => result?.action === "existing")).toHaveLength(3);
  }, 60_000);

  it("serializes separate-process identical clone races to one first action", async () => {
    const sourcePath = writePiSource("source-conversation", "source-runtime");
    const sourceBytes = readFileSync(sourcePath);
    const input = baseInput({
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
    });
    const children = await Promise.all(
      Array.from({ length: 3 }, () => runLineageChild(input)),
    );
    expect(children.filter((child) => child.code !== 0)).toEqual([]);
    const results = children.map((child) => child.payload?.result);
    expect(results.filter((result) => result?.action === "cloned")).toHaveLength(1);
    expect(results.filter((result) => result?.action === "existing")).toHaveLength(2);
    expect(new Set(results.map((result) => result?.runtimeSessionId)).size).toBe(1);
    expect(readFileSync(sourcePath)).toEqual(sourceBytes);
  }, 60_000);

  it("never overwrites or adopts a conflicting separate-process race", async () => {
    const firstInput = baseInput({
      transcript: [{ role: "user", content: "candidate-one" }],
    });
    const secondInput = baseInput({
      transcript: [{ role: "user", content: "candidate-two" }],
    });
    const children = await Promise.all([
      runLineageChild(firstInput),
      runLineageChild(secondInput),
    ]);
    const successes = children.filter((child) => child.payload?.ok === true);
    const conflicts = children.filter(
      (child) => child.payload?.error?.code === "LINEAGE_TARGET_CONFLICT",
    );
    expect(successes).toHaveLength(1);
    expect(conflicts).toHaveLength(1);
    const persisted = JSON.parse(readFileSync(contextFile("target-conversation"), "utf8"));
    expect(["candidate-one", "candidate-two"]).toContain(persisted.turns[0].content);
  }, 60_000);

  it.each([
    {
      stage: "claimTempFlushed",
      clone: false,
      expectedRetryAction: "seeded",
      finalClaimAfterCrash: false,
      finalArtifactAfterCrash: false,
      finalSnapshotAfterCrash: false,
      finalResultAfterCrash: false,
      staleTempDir: "lineage",
    },
    {
      stage: "claimPublished",
      clone: false,
      expectedRetryAction: "seeded",
      finalClaimAfterCrash: true,
      finalArtifactAfterCrash: false,
      finalSnapshotAfterCrash: false,
      finalResultAfterCrash: false,
      staleTempDir: "lineage",
    },
    {
      stage: "seedSnapshotTempFlushed",
      clone: false,
      expectedRetryAction: "seeded",
      finalClaimAfterCrash: true,
      finalArtifactAfterCrash: false,
      finalSnapshotAfterCrash: false,
      finalResultAfterCrash: false,
      staleTempDir: "lineage",
    },
    {
      stage: "seedSnapshotPublished",
      clone: false,
      expectedRetryAction: "existing",
      finalClaimAfterCrash: true,
      finalArtifactAfterCrash: false,
      finalSnapshotAfterCrash: true,
      finalResultAfterCrash: false,
      staleTempDir: "lineage",
    },
    {
      stage: "seedStaged",
      clone: false,
      expectedRetryAction: "existing",
      finalClaimAfterCrash: true,
      finalArtifactAfterCrash: false,
      finalSnapshotAfterCrash: true,
      finalResultAfterCrash: false,
      staleTempDir: "context",
    },
    {
      stage: "seedArtifactPublished",
      clone: false,
      expectedRetryAction: "existing",
      finalClaimAfterCrash: true,
      finalArtifactAfterCrash: true,
      finalSnapshotAfterCrash: true,
      finalResultAfterCrash: false,
      staleTempDir: "context",
    },
    {
      stage: "cloneArtifactPublished",
      clone: true,
      expectedRetryAction: "existing",
      finalClaimAfterCrash: true,
      finalArtifactAfterCrash: true,
      finalSnapshotAfterCrash: false,
      finalResultAfterCrash: false,
      staleTempDir: null,
    },
    {
      stage: "cloneReservationPublished",
      clone: true,
      expectedRetryAction: "existing",
      finalClaimAfterCrash: true,
      finalArtifactAfterCrash: false,
      finalSnapshotAfterCrash: false,
      finalResultAfterCrash: false,
      staleTempDir: "lineage",
    },
    {
      stage: "cloneTargetDirectoryCreated",
      clone: true,
      expectedRetryAction: "existing",
      finalClaimAfterCrash: true,
      finalArtifactAfterCrash: false,
      finalSnapshotAfterCrash: false,
      finalResultAfterCrash: false,
      staleTempDir: null,
    },
    {
      stage: "cloneTargetReserved",
      clone: true,
      expectedRetryAction: "existing",
      finalClaimAfterCrash: true,
      finalArtifactAfterCrash: false,
      finalSnapshotAfterCrash: false,
      finalResultAfterCrash: false,
      staleTempDir: null,
    },
    {
      stage: "cloneJsonlPublished",
      clone: true,
      expectedRetryAction: "existing",
      finalClaimAfterCrash: true,
      finalArtifactAfterCrash: false,
      finalSnapshotAfterCrash: false,
      finalResultAfterCrash: false,
      staleTempDir: null,
    },
    {
      stage: "resultTempFlushed",
      clone: false,
      expectedRetryAction: "existing",
      finalClaimAfterCrash: true,
      finalArtifactAfterCrash: true,
      finalSnapshotAfterCrash: true,
      finalResultAfterCrash: false,
      staleTempDir: "lineage",
    },
    {
      stage: "resultPublished",
      clone: false,
      expectedRetryAction: "existing",
      finalClaimAfterCrash: true,
      finalArtifactAfterCrash: true,
      finalSnapshotAfterCrash: true,
      finalResultAfterCrash: true,
      staleTempDir: "lineage",
    },
  ])(
    "recovers after child death at $stage without exposing partial final state",
    async ({
      stage,
      clone,
      expectedRetryAction,
      finalClaimAfterCrash,
      finalArtifactAfterCrash,
      finalSnapshotAfterCrash,
      finalResultAfterCrash,
      staleTempDir,
    }) => {
      if (clone) writePiSource("source-conversation", "source-runtime");
      const input = baseInput(
        clone
          ? {
              sources: [
                {
                  conversationId: "source-conversation",
                  runtimeKind: "pi",
                  runtimeSessionId: "source-runtime",
                },
              ],
            }
          : {},
      );
      const child = await runLineageChild(input, stage);
      expect(child.code).toBe(86);
      expect(existsSync(claimFile("target-conversation"))).toBe(finalClaimAfterCrash);
      expect(
        existsSync(
          clone
            ? cloneReceiptFile("target-conversation")
            : contextFile("target-conversation"),
        ),
      ).toBe(finalArtifactAfterCrash);
      expect(existsSync(seedSnapshotFile("target-conversation"))).toBe(
        finalSnapshotAfterCrash,
      );
      expect(existsSync(resultFile("target-conversation"))).toBe(finalResultAfterCrash);
      const staleTemps =
        staleTempDir === "lineage"
          ? tempFiles(join(root, "pi-lineage"))
          : staleTempDir === "context"
            ? tempFiles(join(root, "context"))
            : [];
      if (staleTempDir) expect(staleTemps).toHaveLength(1);
      if (clone) {
        expect(existsSync(cloneReservationFile("target-conversation"))).toBe(true);
        expect(cloneStageNames()).toHaveLength(1);
        if (stage === "cloneReservationPublished") {
          expect(existsSync(targetDir("target-conversation"))).toBe(false);
        } else if (stage === "cloneTargetDirectoryCreated") {
          expect(existsSync(cloneReservationMarkerFile("target-conversation"))).toBe(
            false,
          );
          expect(readdirSync(targetDir("target-conversation"))).toEqual([]);
        } else {
          expect(existsSync(cloneReservationMarkerFile("target-conversation"))).toBe(
            true,
          );
          const entries = readdirSync(targetDir("target-conversation"));
          expect(entries).toContain(".orion-lineage-reservation.json");
          expect(entries.some((entry) => entry.endsWith(".jsonl"))).toBe(
            stage !== "cloneTargetReserved",
          );
          expect(entries.includes(".orion-lineage-receipt.json")).toBe(
            stage === "cloneArtifactPublished",
          );
        }
      }
      if (finalClaimAfterCrash) {
        expect(() => JSON.parse(readFileSync(claimFile("target-conversation"), "utf8"))).not.toThrow();
      }
      if (finalResultAfterCrash) {
        expect(() => JSON.parse(readFileSync(resultFile("target-conversation"), "utf8"))).not.toThrow();
      }

      const { preparePiLineage } = await bridge();
      await expect(preparePiLineage(input)).resolves.toMatchObject({
        action: expectedRetryAction,
      });
      expect(() => JSON.parse(readFileSync(claimFile("target-conversation"), "utf8"))).not.toThrow();
      expect(() => JSON.parse(readFileSync(resultFile("target-conversation"), "utf8"))).not.toThrow();
      for (const staleTemp of staleTemps) expect(existsSync(staleTemp)).toBe(false);
      if (clone) {
        expect(existsSync(cloneReservationFile("target-conversation"))).toBe(false);
        expect(existsSync(cloneReservationMarkerFile("target-conversation"))).toBe(false);
        expect(cloneStageNames()).toEqual([]);
        const targetEntries = readdirSync(targetDir("target-conversation"));
        expect(targetEntries.filter((entry) => entry.endsWith(".jsonl"))).toHaveLength(1);
        expect(targetEntries).toContain(".orion-lineage-receipt.json");
        expect(targetEntries).toHaveLength(2);
      }
    },
    60_000,
  );

  it("recovers a prior generation's receipted seed from a newly attested source process", async () => {
    const input = baseInput();
    const child = await runLineageChild(input, "seedArtifactPublished", "17");
    expect(child.code).toBe(86);
    process.env.ORION_PROCESS_GENERATION = "18";
    const { preparePiLineageEvent } = await bridge();

    await expect(
      preparePiLineageEvent({ ...input, id: "generation-recovery" }),
    ).resolves.toMatchObject({
      type: "sessionLineagePrepared",
      success: true,
      action: "existing",
      executionOwnerConversationId: "source-conversation",
      processGeneration: "18",
    });
    expect(JSON.parse(readFileSync(claimFile("target-conversation"), "utf8"))).toMatchObject({
      processGeneration: "17",
    });
    expect(
      JSON.parse(readFileSync(contextFile("target-conversation"), "utf8")).lineageReceipt,
    ).toMatchObject({ processGeneration: "17" });
  }, 60_000);

  it("recovers a prior generation's clone reservation while attesting the live generation", async () => {
    writePiSource("source-conversation", "source-runtime");
    const input = baseInput({
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
    });
    const child = await runLineageChild(
      input,
      "cloneReservationPublished",
      "17",
    );
    expect(child.code).toBe(86);
    process.env.ORION_PROCESS_GENERATION = "18";
    const { preparePiLineageEvent } = await bridge();

    await expect(
      preparePiLineageEvent({ ...input, id: "clone-generation-recovery" }),
    ).resolves.toMatchObject({
      type: "sessionLineagePrepared",
      success: true,
      action: "existing",
      executionOwnerConversationId: "source-conversation",
      processGeneration: "18",
    });
    expect(JSON.parse(readFileSync(claimFile("target-conversation"), "utf8"))).toMatchObject({
      processGeneration: "17",
    });
    expect(JSON.parse(readFileSync(cloneReceiptFile("target-conversation"), "utf8"))).toMatchObject({
      processGeneration: "17",
    });
    expect(existsSync(cloneReservationFile("target-conversation"))).toBe(false);
    expect(existsSync(cloneReservationMarkerFile("target-conversation"))).toBe(false);
    expect(cloneStageNames()).toEqual([]);
  }, 60_000);

  it("finishes a durable clone reservation after its source persistence disappears", async () => {
    writePiSource("source-conversation", "source-runtime");
    const input = baseInput({
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
    });
    const child = await runLineageChild(input, "cloneReservationPublished");
    expect(child.code).toBe(86);
    rmSync(targetDir("source-conversation"), { recursive: true, force: true });
    const { preparePiLineage } = await bridge();
    const evictSource = vi.fn();
    const acquiredLocks: string[][] = [];

    await expect(
      preparePiLineage(input, {
        evictSource,
        async withLocks(ids: string[], fn: () => Promise<unknown>) {
          acquiredLocks.push([...ids]);
          return fn();
        },
      }),
    ).resolves.toMatchObject({ action: "existing", runtimeKind: "pi" });
    expect(evictSource).not.toHaveBeenCalled();
    expect(
      acquiredLocks.every((ids) => !ids.includes("source-conversation")),
    ).toBe(true);
    expect(existsSync(contextFile("target-conversation"))).toBe(false);
    expect(existsSync(seedSnapshotFile("target-conversation"))).toBe(false);
    expect(existsSync(cloneReceiptFile("target-conversation"))).toBe(true);
  }, 60_000);

  it("finishes a partially published clone after its source persistence disappears", async () => {
    writePiSource("source-conversation", "source-runtime");
    const input = baseInput({
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
    });
    const child = await runLineageChild(input, "cloneJsonlPublished");
    expect(child.code).toBe(86);
    rmSync(targetDir("source-conversation"), { recursive: true, force: true });
    const { preparePiLineage } = await bridge();
    const evictSource = vi.fn();

    await expect(preparePiLineage(input, { evictSource })).resolves.toMatchObject({
      action: "existing",
      runtimeKind: "pi",
    });
    expect(evictSource).not.toHaveBeenCalled();
    expect(existsSync(contextFile("target-conversation"))).toBe(false);
    expect(existsSync(seedSnapshotFile("target-conversation"))).toBe(false);
  }, 60_000);

  it("finishes a durable seed snapshot when source persistence appears later", async () => {
    const input = baseInput();
    const child = await runLineageChild(input, "seedArtifactPublished");
    expect(child.code).toBe(86);
    writePiSource("source-conversation", "source-runtime");
    const { preparePiLineage } = await bridge();
    const evictSource = vi.fn();
    const acquiredLocks: string[][] = [];

    await expect(
      preparePiLineage(input, {
        evictSource,
        async withLocks(ids: string[], fn: () => Promise<unknown>) {
          acquiredLocks.push([...ids]);
          return fn();
        },
      }),
    ).resolves.toMatchObject({
      action: "existing",
      runtimeKind: "unknown",
      runtimeSessionId: null,
    });
    expect(evictSource).not.toHaveBeenCalled();
    expect(
      acquiredLocks.every((ids) => !ids.includes("source-conversation")),
    ).toBe(true);
    expect(existsSync(seedSnapshotFile("target-conversation"))).toBe(true);
    expect(existsSync(targetDir("target-conversation"))).toBe(false);
  }, 60_000);

  it.each(["removed", "replaced"])(
    "keeps a completed clone deterministic when its source is %s",
    async (sourceChange) => {
      writePiSource("source-conversation", "source-runtime");
      const { preparePiLineage } = await bridge();
      const input = baseInput({
        sources: [
          {
            conversationId: "source-conversation",
            runtimeKind: "pi",
            runtimeSessionId: "source-runtime",
          },
        ],
      });
      const first = await preparePiLineage(input);
      rmSync(targetDir("source-conversation"), { recursive: true, force: true });
      if (sourceChange === "replaced") {
        writePiSource("source-conversation", "different-runtime");
      }
      const evictSource = vi.fn();
      const acquiredLocks: string[][] = [];

      await expect(
        preparePiLineage(input, {
          evictSource,
          async withLocks(ids: string[], fn: () => Promise<unknown>) {
            acquiredLocks.push([...ids]);
            return fn();
          },
        }),
      ).resolves.toEqual({ ...first, action: "existing" });
      expect(evictSource).not.toHaveBeenCalled();
      expect(
        acquiredLocks.every((ids) => !ids.includes("source-conversation")),
      ).toBe(true);
    },
    60_000,
  );

  it("keeps a completed seed deterministic when valid source persistence appears", async () => {
    const { preparePiLineage } = await bridge();
    const input = baseInput();
    const first = await preparePiLineage(input);
    writePiSource("source-conversation", "source-runtime");
    const evictSource = vi.fn();
    const acquiredLocks: string[][] = [];

    await expect(
      preparePiLineage(input, {
        evictSource,
        async withLocks(ids: string[], fn: () => Promise<unknown>) {
          acquiredLocks.push([...ids]);
          return fn();
        },
      }),
    ).resolves.toEqual({ ...first, action: "existing" });
    expect(evictSource).not.toHaveBeenCalled();
    expect(
      acquiredLocks.every((ids) => !ids.includes("source-conversation")),
    ).toBe(true);
    expect(existsSync(targetDir("target-conversation"))).toBe(false);
  });

  it("fails closed when clone reservation state is mixed with a seed snapshot", async () => {
    writePiSource("source-conversation", "source-runtime");
    const input = baseInput({
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
    });
    const child = await runLineageChild(input, "cloneReservationPublished");
    expect(child.code).toBe(86);
    writeFileSync(seedSnapshotFile("target-conversation"), "{}\n");
    const { preparePiLineage } = await bridge();

    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "CORRUPT_LINEAGE_TARGET",
    });
    expect(existsSync(resultFile("target-conversation"))).toBe(false);
  }, 60_000);

  it("fails closed when seed snapshot state is mixed with a clone target", async () => {
    const input = baseInput();
    const child = await runLineageChild(input, "seedArtifactPublished");
    expect(child.code).toBe(86);
    mkdirSync(targetDir("target-conversation"), { recursive: true });
    const sentinel = join(targetDir("target-conversation"), "sentinel");
    writeFileSync(sentinel, "hostile\n");
    const { preparePiLineage } = await bridge();

    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "CORRUPT_LINEAGE_TARGET",
    });
    expect(readFileSync(sentinel, "utf8")).toBe("hostile\n");
    expect(existsSync(resultFile("target-conversation"))).toBe(false);
  }, 60_000);

  it("fails closed when a completed clone is mixed with a seed snapshot", async () => {
    writePiSource("source-conversation", "source-runtime");
    const { preparePiLineage } = await bridge();
    const input = baseInput({
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
    });
    await preparePiLineage(input);
    writeFileSync(seedSnapshotFile("target-conversation"), "{}\n");

    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "CORRUPT_LINEAGE_TARGET",
    });
  });

  it("fails closed when a completed seed is mixed with a clone target", async () => {
    const { preparePiLineage } = await bridge();
    const input = baseInput();
    await preparePiLineage(input);
    mkdirSync(targetDir("target-conversation"), { recursive: true });
    const sentinel = join(targetDir("target-conversation"), "sentinel");
    writeFileSync(sentinel, "hostile\n");

    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "CORRUPT_LINEAGE_TARGET",
    });
    expect(readFileSync(sentinel, "utf8")).toBe("hostile\n");
  });

  it("rejects a pre-operation empty clone target on every retry without touching it", async () => {
    writePiSource("source-conversation", "source-runtime");
    mkdirSync(targetDir("target-conversation"));
    const hostileIdentity = lstatSync(targetDir("target-conversation"));
    const { preparePiLineage } = await bridge();
    const input = baseInput({
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
    });

    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "CORRUPT_LINEAGE_TARGET",
    });
    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "CORRUPT_LINEAGE_TARGET",
    });

    const afterRetryIdentity = lstatSync(targetDir("target-conversation"));
    expect({ dev: afterRetryIdentity.dev, ino: afterRetryIdentity.ino }).toEqual({
      dev: hostileIdentity.dev,
      ino: hostileIdentity.ino,
    });
    expect(readdirSync(targetDir("target-conversation"))).toEqual([]);
    expect(existsSync(claimFile("target-conversation"))).toBe(false);
    expect(existsSync(resultFile("target-conversation"))).toBe(false);
  });

  it("durably rejects an empty hostile target observed by the live first attempt", async () => {
    writePiSource("source-conversation", "source-runtime");
    const { preparePiLineage } = await bridge();
    const input = baseInput({
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
    });

    await expect(
      preparePiLineage(input, {
        onStage(stage: string) {
          if (stage === "cloneReservationPublished") {
            mkdirSync(targetDir("target-conversation"));
          }
        },
      }),
    ).rejects.toMatchObject({ code: "CORRUPT_LINEAGE_TARGET" });

    const hostileIdentity = lstatSync(targetDir("target-conversation"));
    expect(readdirSync(targetDir("target-conversation"))).toEqual([]);
    expect(existsSync(cloneConflictFile("target-conversation"))).toBe(true);
    const reservationIdentity = lstatSync(cloneReservationFile("target-conversation"));
    const conflictIdentity = lstatSync(cloneConflictFile("target-conversation"));
    expect({ dev: conflictIdentity.dev, ino: conflictIdentity.ino }).toEqual({
      dev: reservationIdentity.dev,
      ino: reservationIdentity.ino,
    });
    rmSync(targetDir("source-conversation"), { recursive: true, force: true });
    const evictSource = vi.fn();
    const acquiredLocks: string[][] = [];

    await expect(
      preparePiLineage(input, {
        evictSource,
        async withLocks(ids: string[], fn: () => Promise<unknown>) {
          acquiredLocks.push([...ids]);
          return fn();
        },
      }),
    ).rejects.toMatchObject({ code: "CORRUPT_LINEAGE_TARGET" });
    expect(evictSource).not.toHaveBeenCalled();
    expect(
      acquiredLocks.every((ids) => !ids.includes("source-conversation")),
    ).toBe(true);
    expect(existsSync(contextFile("target-conversation"))).toBe(false);
    expect(existsSync(seedSnapshotFile("target-conversation"))).toBe(false);

    const afterRetryIdentity = lstatSync(targetDir("target-conversation"));
    expect({ dev: afterRetryIdentity.dev, ino: afterRetryIdentity.ino }).toEqual({
      dev: hostileIdentity.dev,
      ino: hostileIdentity.ino,
    });
    expect(readdirSync(targetDir("target-conversation"))).toEqual([]);
    expect(existsSync(resultFile("target-conversation"))).toBe(false);
  });

  it("does not remove a nonempty target encountered while recovering a reservation", async () => {
    writePiSource("source-conversation", "source-runtime");
    const input = baseInput({
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
    });
    const child = await runLineageChild(input, "cloneReservationPublished");
    expect(child.code).toBe(86);
    mkdirSync(targetDir("target-conversation"));
    const sentinelPath = join(targetDir("target-conversation"), "sentinel");
    writeFileSync(sentinelPath, "hostile-bytes");
    const { preparePiLineage } = await bridge();

    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "CORRUPT_LINEAGE_TARGET",
    });

    expect(readFileSync(sentinelPath, "utf8")).toBe("hostile-bytes");
    expect(existsSync(resultFile("target-conversation"))).toBe(false);
  }, 60_000);

  it("does not follow a symlink target encountered while recovering a reservation", async () => {
    writePiSource("source-conversation", "source-runtime");
    const input = baseInput({
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
    });
    const child = await runLineageChild(input, "cloneReservationPublished");
    expect(child.code).toBe(86);
    const hostileDir = join(root, "hostile-clone-target");
    const sentinelPath = join(hostileDir, "sentinel");
    mkdirSync(hostileDir);
    writeFileSync(sentinelPath, "hostile-bytes");
    symlinkSync(hostileDir, targetDir("target-conversation"), "dir");
    const { preparePiLineage } = await bridge();

    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "CORRUPT_LINEAGE_TARGET",
    });

    expect(readFileSync(sentinelPath, "utf8")).toBe("hostile-bytes");
    expect(lstatSync(targetDir("target-conversation")).isSymbolicLink()).toBe(true);
    expect(existsSync(resultFile("target-conversation"))).toBe(false);
  }, 60_000);

  it("rejects a reservation marker whose inode was replaced during recovery", async () => {
    writePiSource("source-conversation", "source-runtime");
    const input = baseInput({
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
    });
    const child = await runLineageChild(input, "cloneTargetReserved");
    expect(child.code).toBe(86);
    const markerPath = cloneReservationMarkerFile("target-conversation");
    const markerBytes = readFileSync(markerPath);
    rmSync(markerPath);
    writeFileSync(markerPath, markerBytes);
    const replacementIdentity = lstatSync(markerPath);
    const { preparePiLineage } = await bridge();

    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "CORRUPT_LINEAGE_TARGET",
    });

    const afterRetryIdentity = lstatSync(markerPath);
    expect({ dev: afterRetryIdentity.dev, ino: afterRetryIdentity.ino }).toEqual({
      dev: replacementIdentity.dev,
      ino: replacementIdentity.ino,
    });
    expect(readFileSync(markerPath)).toEqual(markerBytes);
    expect(existsSync(resultFile("target-conversation"))).toBe(false);
  }, 60_000);

  it("fails closed when staged clone bytes change after JSONL publication", async () => {
    writePiSource("source-conversation", "source-runtime");
    const { preparePiLineage } = await bridge();
    const input = baseInput({
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
    });

    await expect(
      preparePiLineage(input, {
        onStage(stage: string, details?: { targetJsonlPath?: string }) {
          if (stage === "cloneJsonlPublished") {
            writeFileSync(
              details!.targetJsonlPath!,
              `${readFileSync(details!.targetJsonlPath!, "utf8")}tampered\n`,
            );
          }
        },
      }),
    ).rejects.toMatchObject({ code: "CORRUPT_LINEAGE_TARGET" });

    expect(existsSync(resultFile("target-conversation"))).toBe(false);
  });

  it("returns a stable typed error when a reserved clone stage disappears", async () => {
    writePiSource("source-conversation", "source-runtime");
    const input = baseInput({
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
    });
    const child = await runLineageChild(input, "cloneReservationPublished");
    expect(child.code).toBe(86);
    const reservation = JSON.parse(
      readFileSync(cloneReservationFile("target-conversation"), "utf8"),
    );
    rmSync(join(root, "pi-sessions", reservation.stageDirName), {
      recursive: true,
      force: true,
    });
    const { preparePiLineage } = await bridge();

    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "LINEAGE_STAGE_UNAVAILABLE",
    });
    expect(existsSync(resultFile("target-conversation"))).toBe(false);
  }, 60_000);

  it("rejects conflicting target reuse without overwriting the first result", async () => {
    writePiSource("source-conversation", "source-runtime");
    const { preparePiLineage } = await bridge();
    const input = baseInput({
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
    });
    const first = await preparePiLineage(input);

    await expect(
      preparePiLineage({ ...input, transcript: [{ role: "user", content: "different" }] }),
    ).rejects.toMatchObject({ code: "LINEAGE_TARGET_CONFLICT" });
    const retry = await preparePiLineage(input);
    expect(retry.runtimeSessionId).toBe(first.runtimeSessionId);
  });

  it("fails closed for corrupt or runtime-mismatched Pi sources", async () => {
    const corruptPath = sourceFile("source-conversation");
    mkdirSync(join(root, "pi-sessions", "source-conversation"), { recursive: true });
    writeFileSync(corruptPath, "not-json\n");
    const { preparePiLineage } = await bridge();

    await expect(
      preparePiLineage(
        baseInput({
          sources: [
            {
              conversationId: "source-conversation",
              runtimeKind: "pi",
              runtimeSessionId: "source-runtime",
            },
          ],
        }),
      ),
    ).rejects.toMatchObject({ code: "CORRUPT_PI_SOURCE" });
    expect(existsSync(contextFile("target-conversation"))).toBe(false);

    rmSync(join(root, "pi-lineage"), { recursive: true, force: true });
    writePiSource("source-conversation", "real-runtime");
    await expect(
      preparePiLineage(
        baseInput({
          sources: [
            {
              conversationId: "source-conversation",
              runtimeKind: "pi",
              runtimeSessionId: "wrong-runtime",
            },
          ],
        }),
      ),
    ).rejects.toMatchObject({ code: "PI_RUNTIME_ID_MISMATCH" });
  });

  it("fails closed when unclaimed target persistence is corrupt", async () => {
    writePiSource("source-conversation", "source-runtime");
    mkdirSync(targetDir("target-conversation"), { recursive: true });
    const hostilePath = join(targetDir("target-conversation"), "target.jsonl");
    writeFileSync(hostilePath, "broken\n");
    const hostileBytes = readFileSync(hostilePath);
    const { preparePiLineage } = await bridge();

    await expect(
      preparePiLineage(
        baseInput({
          sources: [
            {
              conversationId: "source-conversation",
              runtimeKind: "pi",
              runtimeSessionId: "source-runtime",
            },
          ],
        }),
      ),
    ).rejects.toMatchObject({ code: "CORRUPT_LINEAGE_TARGET" });
    expect(readFileSync(hostilePath)).toEqual(hostileBytes);
  });

  it("never launders an unreceipted pre-existing clone through an identical retry", async () => {
    const sourcePath = writePiSource("source-conversation", "source-runtime");
    writeValidLookingCloneTarget(sourcePath, "preexisting-runtime");
    const { preparePiLineage } = await bridge();
    const input = baseInput({
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
    });

    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "CORRUPT_LINEAGE_TARGET",
    });
    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "CORRUPT_LINEAGE_TARGET",
    });
    expect(existsSync(resultFile("target-conversation"))).toBe(false);
  });

  it("never launders an unreceipted pre-existing context through an identical retry", async () => {
    mkdirSync(join(root, "context"), { recursive: true });
    writeFileSync(
      contextFile("target-conversation"),
      `${JSON.stringify({ turns: baseInput().transcript })}\n`,
    );
    const { preparePiLineage } = await bridge();
    const input = baseInput();

    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "CORRUPT_LINEAGE_TARGET",
    });
    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "CORRUPT_LINEAGE_TARGET",
    });
    expect(existsSync(resultFile("target-conversation"))).toBe(false);
  });

  it("never treats mutable context alone as a durable seeded strategy", async () => {
    const { preparePiLineage } = await bridge();
    const input = baseInput();
    await preparePiLineage(input);
    rmSync(resultFile("target-conversation"), { force: true });
    rmSync(seedSnapshotFile("target-conversation"), { force: true });

    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "CORRUPT_LINEAGE_TARGET",
    });
    expect(existsSync(resultFile("target-conversation"))).toBe(false);
  });

  it("fails closed when a completed clone target becomes corrupt", async () => {
    writePiSource("source-conversation", "source-runtime");
    const { preparePiLineage } = await bridge();
    const input = baseInput({
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
    });
    await preparePiLineage(input);
    const targetFile = readdirSync(targetDir("target-conversation")).find((file) =>
      file.endsWith(".jsonl"),
    );
    writeFileSync(join(targetDir("target-conversation"), targetFile!), "broken\n");

    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "CORRUPT_LINEAGE_TARGET",
    });
  });

  it("fails closed when a completed clone parent is substituted", async () => {
    writePiSource("source-conversation", "source-runtime");
    const { preparePiLineage } = await bridge();
    const input = baseInput({
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
    });
    await preparePiLineage(input);
    const targetPath = join(
      targetDir("target-conversation"),
      readdirSync(targetDir("target-conversation")).find((file) => file.endsWith(".jsonl"))!,
    );
    const entries = readFileSync(targetPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    entries[0].parentSession = resolve(root, "different-source.jsonl");
    writeFileSync(targetPath, `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`);

    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "CORRUPT_LINEAGE_TARGET",
    });
  });

  it("fails closed when completed clone history is substituted under the same runtime id", async () => {
    writePiSource("source-conversation", "source-runtime");
    const { preparePiLineage } = await bridge();
    const input = baseInput({
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
    });
    await preparePiLineage(input);
    const targetPath = join(
      targetDir("target-conversation"),
      readdirSync(targetDir("target-conversation")).find((file) => file.endsWith(".jsonl"))!,
    );
    const entries = readFileSync(targetPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    entries[1].message.content[0].text = "substituted history";
    writeFileSync(targetPath, `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`);

    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "CORRUPT_LINEAGE_TARGET",
    });
  });

  it("fails closed when a completed clone JSONL is substituted under the same runtime id", async () => {
    writePiSource("source-conversation", "source-runtime");
    const { preparePiLineage } = await bridge();
    const input = baseInput({
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
    });
    const first = await preparePiLineage(input);
    const original = readdirSync(targetDir("target-conversation")).find((file) =>
      file.endsWith(".jsonl"),
    )!;
    const substituted = "substituted.jsonl";
    writeFileSync(
      join(targetDir("target-conversation"), substituted),
      readFileSync(join(targetDir("target-conversation"), original)),
    );
    rmSync(join(targetDir("target-conversation"), original));

    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "CORRUPT_LINEAGE_TARGET",
    });
    expect(first.runtimeSessionId).toEqual(expect.any(String));
  });

  it("fails closed for a forged clone receipt", async () => {
    writePiSource("source-conversation", "source-runtime");
    const { preparePiLineage } = await bridge();
    const input = baseInput({
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
    });
    await preparePiLineage(input);
    const receipt = JSON.parse(readFileSync(cloneReceiptFile("target-conversation"), "utf8"));
    receipt.executionOwnerConversationId = "forged-owner";
    writeFileSync(cloneReceiptFile("target-conversation"), `${JSON.stringify(receipt)}\n`);

    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "CORRUPT_LINEAGE_TARGET",
    });
  });

  it("allows child turns appended after a clone's recorded immutable prefix", async () => {
    writePiSource("source-conversation", "source-runtime");
    const { preparePiLineage } = await bridge();
    const input = baseInput({
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
    });
    const first = await preparePiLineage(input);
    const targetPath = join(
      targetDir("target-conversation"),
      readdirSync(targetDir("target-conversation")).find((file) => file.endsWith(".jsonl"))!,
    );
    writeFileSync(
      targetPath,
      `${readFileSync(targetPath, "utf8")}${JSON.stringify({
        type: "message",
        id: "later-child",
        parentId: null,
        timestamp: "2026-07-21T01:00:00.000Z",
        message: { role: "user", content: [{ type: "text", text: "later" }] },
      })}\n`,
    );

    await expect(preparePiLineage(input)).resolves.toEqual({ ...first, action: "existing" });
  });

  it("allows a completed clone to acquire ordinary rolling context", async () => {
    const context = await import(
      "../../../../src-tauri/sidecar/query/conversation-context.mjs"
    );
    context._reset();
    context._configure({ contextDir: join(root, "context"), debounceMs: 60_000 });
    try {
      writePiSource("source-conversation", "source-runtime");
      const { preparePiLineage } = await bridge();
      const input = baseInput({
        sources: [
          {
            conversationId: "source-conversation",
            runtimeKind: "pi",
            runtimeSessionId: "source-runtime",
          },
        ],
      });
      const first = await preparePiLineage(input);
      context.recordUserMessage("target-conversation", "ordinary child turn");
      context.flushAll();

      await expect(preparePiLineage(input)).resolves.toEqual({
        ...first,
        action: "existing",
      });
      expect(existsSync(seedSnapshotFile("target-conversation"))).toBe(false);
    } finally {
      context._reset();
    }
  });

  it("keeps seed proof immutable after normal context append, trim, and flush", async () => {
    const context = await import(
      "../../../../src-tauri/sidecar/query/conversation-context.mjs"
    );
    context._configure({ contextDir: join(root, "context"), debounceMs: 60_000 });
    try {
      const { preparePiLineage } = await bridge();
      const input = baseInput();
      const first = await preparePiLineage(input);
      const snapshotBytes = readFileSync(seedSnapshotFile("target-conversation"));
      for (let index = 0; index < 21; index += 1) {
        context.recordUserMessage("target-conversation", `later-user-${index}`);
        context.recordAssistantMessage(
          "target-conversation",
          `later-assistant-${index}`,
        );
      }
      context.flushAll();
      const rolling = JSON.parse(
        readFileSync(contextFile("target-conversation"), "utf8"),
      );
      expect(rolling.turns).toHaveLength(40);
      expect(rolling.piTransition).toEqual({
        schemaVersion: 2,
        fromOwner: "lineage",
        baseTurnCount: 0,
        committedRequests: [],
        retainedLineageTurnCount: 0,
      });
      expect(rolling.turns.some((turn: { content?: string }) => turn.content === "hello")).toBe(
        false,
      );

      await expect(preparePiLineage(input)).resolves.toEqual({
        ...first,
        action: "existing",
      });
      expect(readFileSync(seedSnapshotFile("target-conversation"))).toEqual(
        snapshotBytes,
      );
    } finally {
      context._reset();
    }
  });

  it("accepts completed retries for a strict lineage mirror and its later Pi transition", async () => {
    const context = await import(
      "../../../../src-tauri/sidecar/query/conversation-context.mjs"
    );
    const { preparePiLineage } = await bridge();
    const input = baseInput();
    const first = await preparePiLineage(input);
    const immutableSeed = readFileSync(seedSnapshotFile("target-conversation"));
    const immutableClaim = readFileSync(claimFile("target-conversation"));
    const immutableResult = readFileSync(resultFile("target-conversation"));
    context._configure({ contextDir: join(root, "context"), debounceMs: 60_000 });
    try {
      context.recordPiCompletedTurn({
        conversationId: "target-conversation",
        requestId: "lineage-pi-request",
        runtimeSessionId: "lineage-pi-runtime",
        userContent: "Pi child user",
        assistantContent: "Pi child assistant",
      });
      context.flushAll();
      expect(JSON.parse(readFileSync(contextFile("target-conversation"), "utf8"))).toMatchObject({
        piMirror: {
          owner: "pi",
          retainedLineageTurnCount: 2,
          committedRequests: [
            expect.objectContaining({ requestId: "lineage-pi-request" }),
          ],
        },
      });

      context._reset();
      await expect(preparePiLineage(input)).resolves.toEqual({
        ...first,
        action: "existing",
      });

      context._configure({ contextDir: join(root, "context"), debounceMs: 60_000 });
      context.recordUserMessage("target-conversation", "legacy child user");
      context.flushAll();
      const transitioned = JSON.parse(
        readFileSync(contextFile("target-conversation"), "utf8"),
      );
      expect(transitioned.piTransition).toMatchObject({
        schemaVersion: 2,
        fromOwner: "pi",
        baseTurnCount: 4,
        retainedLineageTurnCount: 2,
        committedRequests: [
          expect.objectContaining({ requestId: "lineage-pi-request" }),
        ],
      });
      expect(transitioned.turns.at(-1)).toMatchObject({
        role: "user",
        content: "legacy child user",
      });

      context._reset();
      await expect(preparePiLineage(input)).resolves.toEqual({
        ...first,
        action: "existing",
      });
      expect(readFileSync(seedSnapshotFile("target-conversation"))).toEqual(immutableSeed);
      expect(readFileSync(claimFile("target-conversation"))).toEqual(immutableClaim);
      expect(readFileSync(resultFile("target-conversation"))).toEqual(immutableResult);
    } finally {
      context._reset();
    }
  });

  it.each([
    {
      name: "unexpected top-level field",
      mutate(value: any) {
        value.unexpected = true;
      },
    },
    {
      name: "null mirror marker",
      mutate(value: any) {
        value.piMirror = null;
      },
    },
    {
      name: "false transition marker",
      mutate(value: any) {
        delete value.piMirror;
        value.piTransition = false;
      },
    },
    {
      name: "stale transition schema",
      mutate(value: any) {
        delete value.piMirror;
        value.piTransition = { schemaVersion: 1, fromOwner: "pi" };
      },
    },
    {
      name: "invalid retained lineage count",
      mutate(value: any) {
        value.piMirror.retainedLineageTurnCount = 3;
      },
    },
    {
      name: "unrelated retained lineage bytes",
      mutate(value: any) {
        value.turns[0].content = "substituted seed";
      },
    },
    {
      name: "mutated rolling receipt",
      mutate(value: any) {
        value.lineageReceipt.prefixSha256 = "0".repeat(64);
      },
    },
    {
      name: "bad committed pair hash",
      mutate(value: any) {
        value.piMirror.committedRequests[0].pairSha256 = "0".repeat(64);
      },
    },
    {
      name: "unexpected mirror field",
      mutate(value: any) {
        value.piMirror.unexpected = true;
      },
    },
  ])("rejects a completed mutable lineage retry with $name", async ({ mutate }) => {
    const context = await import(
      "../../../../src-tauri/sidecar/query/conversation-context.mjs"
    );
    const { preparePiLineage } = await bridge();
    const input = baseInput();
    await preparePiLineage(input);
    const immutableSeed = readFileSync(seedSnapshotFile("target-conversation"));
    const immutableClaim = readFileSync(claimFile("target-conversation"));
    const immutableResult = readFileSync(resultFile("target-conversation"));
    context._configure({ contextDir: join(root, "context"), debounceMs: 60_000 });
    try {
      context.recordPiCompletedTurn({
        conversationId: "target-conversation",
        requestId: "lineage-invalid-request",
        runtimeSessionId: "lineage-invalid-runtime",
        userContent: "Pi user",
        assistantContent: "Pi assistant",
      });
      context.flushAll();
      const rolling = JSON.parse(readFileSync(contextFile("target-conversation"), "utf8"));
      mutate(rolling);
      writeFileSync(contextFile("target-conversation"), `${JSON.stringify(rolling)}\n`);
      context._reset();

      await expect(preparePiLineage(input)).rejects.toMatchObject({
        code: "CORRUPT_LINEAGE_TARGET",
      });
      expect(readFileSync(seedSnapshotFile("target-conversation"))).toEqual(immutableSeed);
      expect(readFileSync(claimFile("target-conversation"))).toEqual(immutableClaim);
      expect(readFileSync(resultFile("target-conversation"))).toEqual(immutableResult);
    } finally {
      context._reset();
    }
  });

  it("rejects an unmarked rolling transcript that reuses only a seed suffix and copied receipt", async () => {
    const context = await import(
      "../../../../src-tauri/sidecar/query/conversation-context.mjs"
    );
    const { preparePiLineage } = await bridge();
    const input = baseInput();
    await preparePiLineage(input);
    const rolling = JSON.parse(readFileSync(contextFile("target-conversation"), "utf8"));
    rolling.turns = [
      rolling.turns.at(-1),
      { role: "user", content: "unproven user", timestamp: 1 },
      { role: "assistant", content: "unproven assistant", timestamp: 2 },
    ];
    writeFileSync(contextFile("target-conversation"), `${JSON.stringify(rolling)}\n`);
    context._reset();

    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "CORRUPT_LINEAGE_TARGET",
    });
  });

  it("fails closed when a completed seeded context becomes corrupt", async () => {
    const { preparePiLineage } = await bridge();
    const input = baseInput();
    await preparePiLineage(input);
    writeFileSync(contextFile("target-conversation"), "broken\n");

    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "CORRUPT_LINEAGE_TARGET",
    });
  });

  it("fails closed for a forged or corrupt seed receipt", async () => {
    const { preparePiLineage } = await bridge();
    const input = baseInput();
    await preparePiLineage(input);
    const snapshot = JSON.parse(
      readFileSync(seedSnapshotFile("target-conversation"), "utf8"),
    );
    snapshot.lineageReceipt.inputDigest = "0".repeat(64);
    writeFileSync(
      seedSnapshotFile("target-conversation"),
      `${JSON.stringify(snapshot)}\n`,
    );

    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "CORRUPT_LINEAGE_TARGET",
    });
  });

  it.each([
    {
      name: "mutated original turn",
      mutate(snapshot: any) {
        snapshot.turns[0].content = "mutated";
      },
    },
    {
      name: "truncated original turns",
      mutate(snapshot: any) {
        snapshot.turns.pop();
      },
    },
    {
      name: "reordered original turns",
      mutate(snapshot: any) {
        snapshot.turns.reverse();
      },
    },
    {
      name: "forged prefix fingerprint",
      mutate(snapshot: any) {
        snapshot.lineageReceipt.prefixSha256 = "0".repeat(64);
      },
    },
    {
      name: "forged prefix turn count",
      mutate(snapshot: any) {
        snapshot.lineageReceipt.prefixTurnCount += 1;
      },
    },
    {
      name: "unexpected schema field",
      mutate(snapshot: any) {
        snapshot.unexpected = true;
      },
    },
  ])("fails closed for a seed snapshot with $name", async ({ mutate }) => {
    const { preparePiLineage } = await bridge();
    const input = baseInput();
    await preparePiLineage(input);
    const snapshot = JSON.parse(
      readFileSync(seedSnapshotFile("target-conversation"), "utf8"),
    );
    mutate(snapshot);
    writeFileSync(
      seedSnapshotFile("target-conversation"),
      `${JSON.stringify(snapshot)}\n`,
    );

    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "CORRUPT_LINEAGE_TARGET",
    });
  });

  it("keeps a completed seed deterministic when missing source persistence later becomes corrupt", async () => {
    const { preparePiLineage } = await bridge();
    const input = baseInput();
    const first = await preparePiLineage(input);
    mkdirSync(targetDir("source-conversation"), { recursive: true });
    writeFileSync(sourceFile("source-conversation"), "later-corrupt-source\n");
    const evictSource = vi.fn();

    await expect(preparePiLineage(input, { evictSource })).resolves.toEqual({
      ...first,
      action: "existing",
    });
    expect(evictSource).not.toHaveBeenCalled();
  });

  it("does not publish an invalid empty clone runtime identity on the first attempt", async () => {
    writePiSource("source-conversation", "source-runtime");
    const { preparePiLineage } = await bridge();
    const input = baseInput({
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
    });

    await expect(
      preparePiLineage(input, {
        forkFrom(_sourcePath: string, targetCwd: string, stageDir: string) {
          const stagedPath = join(stageDir, "empty-runtime.jsonl");
          writeFileSync(
            stagedPath,
            `${JSON.stringify({
              type: "session",
              version: 3,
              id: "",
              timestamp: "2026-07-21T00:00:03.000Z",
              cwd: targetCwd,
              parentSession: sourceFile("source-conversation"),
            })}\n`,
          );
          return {
            getSessionFile: () => stagedPath,
            getSessionId: () => "",
          };
        },
      }),
    ).rejects.toMatchObject({ code: "LINEAGE_CLONE_FAILED" });
    expect(existsSync(resultFile("target-conversation"))).toBe(false);
  });

  it("does not publish a clone whose header cwd differs from the target cwd", async () => {
    writePiSource("source-conversation", "source-runtime");
    const { preparePiLineage } = await bridge();
    const input = baseInput({
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
    });

    await expect(
      preparePiLineage(input, {
        forkFrom(_sourcePath: string, _targetCwd: string, stageDir: string) {
          const stagedPath = join(stageDir, "wrong-cwd.jsonl");
          writeFileSync(
            stagedPath,
            `${JSON.stringify({
              type: "session",
              version: 3,
              id: "wrong-cwd-runtime",
              timestamp: "2026-07-21T00:00:03.000Z",
              cwd: resolve(root, "different-cwd"),
              parentSession: sourceFile("source-conversation"),
            })}\n`,
          );
          return {
            getSessionFile: () => stagedPath,
            getSessionId: () => "wrong-cwd-runtime",
          };
        },
      }),
    ).rejects.toMatchObject({ code: "LINEAGE_CLONE_FAILED" });
    expect(existsSync(resultFile("target-conversation"))).toBe(false);
  });

  it("recreates mutable seed context after stale cleanup and explicit clear", async () => {
    const { preparePiLineage } = await bridge();
    const input = baseInput();
    const first = await preparePiLineage(input);
    const snapshotBytes = readFileSync(seedSnapshotFile("target-conversation"));
    const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    utimesSync(contextFile("target-conversation"), old, old);
    const context = await import(
      "../../../../src-tauri/sidecar/query/conversation-context.mjs"
    );
    context._configure({ contextDir: join(root, "context") });
    try {
      context.cleanupStaleFiles();
      expect(existsSync(contextFile("target-conversation"))).toBe(false);
      expect(readFileSync(seedSnapshotFile("target-conversation"))).toEqual(
        snapshotBytes,
      );
      await expect(preparePiLineage(input)).resolves.toEqual({
        ...first,
        action: "existing",
      });
      expect(existsSync(contextFile("target-conversation"))).toBe(true);
      context.clearContext("target-conversation");
      expect(existsSync(contextFile("target-conversation"))).toBe(false);
      expect(readFileSync(seedSnapshotFile("target-conversation"))).toEqual(
        snapshotBytes,
      );
      await expect(preparePiLineage(input)).resolves.toEqual({
        ...first,
        action: "existing",
      });
      expect(existsSync(contextFile("target-conversation"))).toBe(true);
    } finally {
      context._reset();
    }
  });

  it("does not exempt an orphaned receipt-shaped seed context from stale cleanup", async () => {
    const { preparePiLineage } = await bridge();
    await preparePiLineage(baseInput());
    rmSync(claimFile("target-conversation"), { force: true });
    rmSync(resultFile("target-conversation"), { force: true });
    const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    utimesSync(contextFile("target-conversation"), old, old);
    const context = await import(
      "../../../../src-tauri/sidecar/query/conversation-context.mjs"
    );
    context._configure({ contextDir: join(root, "context") });
    try {
      context.cleanupStaleFiles();
      expect(existsSync(contextFile("target-conversation"))).toBe(false);
    } finally {
      context._reset();
    }
  });

  it("strictly rejects a forged completed result action/runtime shape", async () => {
    const { preparePiLineage } = await bridge();
    const input = baseInput();
    await preparePiLineage(input);
    const manifest = JSON.parse(readFileSync(resultFile("target-conversation"), "utf8"));
    manifest.result.action = "forged";
    manifest.result.runtimeKind = "unknown";
    manifest.result.runtimeSessionId = "forged-runtime";
    writeFileSync(resultFile("target-conversation"), `${JSON.stringify(manifest)}\n`);

    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "CORRUPT_LINEAGE_TARGET",
    });
  });

  it("rejects a seeded result shape that contradicts a completed clone", async () => {
    writePiSource("source-conversation", "source-runtime");
    const { preparePiLineage } = await bridge();
    const input = baseInput({
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
    });
    await preparePiLineage(input);
    const manifest = JSON.parse(readFileSync(resultFile("target-conversation"), "utf8"));
    manifest.result = {
      action: "seeded",
      runtimeKind: "unknown",
      runtimeSessionId: null,
      inputDigest: manifest.inputDigest,
    };
    writeFileSync(resultFile("target-conversation"), `${JSON.stringify(manifest)}\n`);

    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "CORRUPT_LINEAGE_TARGET",
    });
  });

  it("rejects a cloned result shape that contradicts a completed seed", async () => {
    const { preparePiLineage } = await bridge();
    const input = baseInput();
    await preparePiLineage(input);
    const manifest = JSON.parse(readFileSync(resultFile("target-conversation"), "utf8"));
    manifest.result = {
      action: "cloned",
      runtimeKind: "pi",
      runtimeSessionId: "forged-runtime",
      inputDigest: manifest.inputDigest,
    };
    writeFileSync(resultFile("target-conversation"), `${JSON.stringify(manifest)}\n`);

    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "CORRUPT_LINEAGE_TARGET",
    });
  });

  it("revalidates the immutable seed snapshot inside the result commit boundary", async () => {
    const { preparePiLineage } = await bridge();
    await expect(
      preparePiLineage(baseInput(), {
        onStage(stage: string) {
          if (stage === "resultTempFlushed") {
            writeFileSync(seedSnapshotFile("target-conversation"), "mutated\n");
          }
        },
      }),
    ).rejects.toMatchObject({ code: "CORRUPT_LINEAGE_TARGET" });

    expect(existsSync(resultFile("target-conversation"))).toBe(false);
  });

  it("revalidates a cloned artifact inside the result commit boundary", async () => {
    writePiSource("source-conversation", "source-runtime");
    const { preparePiLineage } = await bridge();
    const input = baseInput({
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
    });

    await expect(
      preparePiLineage(input, {
        onStage(stage: string) {
          if (stage !== "resultTempFlushed") return;
          const jsonl = readdirSync(targetDir("target-conversation")).find((entry) =>
            entry.endsWith(".jsonl"),
          );
          writeFileSync(join(targetDir("target-conversation"), jsonl!), "mutated\n");
        },
      }),
    ).rejects.toMatchObject({ code: "CORRUPT_LINEAGE_TARGET" });

    expect(existsSync(resultFile("target-conversation"))).toBe(false);
  });

  it("revalidates the immutable seed snapshot after result publication before success", async () => {
    const { preparePiLineage } = await bridge();
    const input = baseInput();
    await expect(
      preparePiLineage(input, {
        onStage(stage: string) {
          if (stage === "resultPublished") {
            writeFileSync(seedSnapshotFile("target-conversation"), "mutated\n");
          }
        },
      }),
    ).rejects.toMatchObject({ code: "CORRUPT_LINEAGE_TARGET" });

    expect(existsSync(resultFile("target-conversation"))).toBe(true);
    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "CORRUPT_LINEAGE_TARGET",
    });
  });

  it("rejects an empty continuity source without completing the target", async () => {
    const { preparePiLineage } = await bridge();
    const input = baseInput({ transcript: [] });
    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "NO_CONTINUITY_SOURCE",
    });
    expect(existsSync(targetDir("target-conversation"))).toBe(false);
    expect(existsSync(contextFile("target-conversation"))).toBe(false);
    expect(existsSync(join(root, "pi-lineage", "target-conversation.result.json"))).toBe(false);
  });

  it("fails closed when an empty-input claim gains an injected seed snapshot", async () => {
    const { preparePiLineage } = await bridge();
    const input = baseInput({ transcript: [] });
    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "NO_CONTINUITY_SOURCE",
    });
    writeFileSync(seedSnapshotFile("target-conversation"), "{}\n");
    await expect(preparePiLineage(input)).rejects.toMatchObject({
      code: "CORRUPT_LINEAGE_TARGET",
    });
  });

  it("rejects unsafe conversation identities before claiming persistence paths", async () => {
    const { preparePiLineage } = await bridge();

    await expect(
      preparePiLineage(baseInput({ targetConversationId: "../escaped-target" })),
    ).rejects.toMatchObject({ code: "INVALID_LINEAGE_INPUT" });
    expect(existsSync(join(root, "escaped-target.claim.json"))).toBe(false);
  });

  it("cleans only its clone stage after failure and succeeds on identical retry", async () => {
    writePiSource("source-conversation", "source-runtime");
    const { preparePiLineage } = await bridge();
    const input = baseInput({
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
    });

    await expect(
      preparePiLineage(input, {
        onStage(stage: string) {
          if (stage === "cloneStaged") throw new Error("injected clone failure");
        },
      }),
    ).rejects.toThrow("injected clone failure");
    expect(
      readdirSync(join(root, "pi-sessions")).filter((file) => file.startsWith(".lineage-")),
    ).toEqual([]);

    await expect(preparePiLineage(input)).resolves.toMatchObject({ action: "cloned" });
  });

  it("cleans only its seed temp after failure and succeeds on identical retry", async () => {
    const { preparePiLineage } = await bridge();
    const input = baseInput();
    await expect(
      preparePiLineage(input, {
        onStage(stage: string) {
          if (stage === "seedStaged") throw new Error("injected seed failure");
        },
      }),
    ).rejects.toThrow("injected seed failure");
    expect(existsSync(contextFile("target-conversation"))).toBe(false);
    expect(existsSync(join(root, "context"))).toBe(true);
    expect(readdirSync(join(root, "context"))).toEqual([]);
    expect(existsSync(seedSnapshotFile("target-conversation"))).toBe(true);

    await expect(preparePiLineage(input)).resolves.toMatchObject({ action: "existing" });
  });

  it("never exposes a partial final claim and recovers on identical retry", async () => {
    const { preparePiLineage } = await bridge();
    const input = baseInput();
    let faultObserved = false;

    await expect(
      preparePiLineage(input, {
        onStage(stage: string, details?: { tempPath?: string }) {
          if (stage !== "claimTempFlushed") return;
          faultObserved = true;
          writeFileSync(details!.tempPath!, '{"partial"');
          throw new Error("injected partial claim crash");
        },
      }),
    ).rejects.toThrow("injected partial claim crash");

    expect(faultObserved).toBe(true);
    expect(existsSync(claimFile("target-conversation"))).toBe(false);
    expect(existsSync(resultFile("target-conversation"))).toBe(false);
    await expect(preparePiLineage(input)).resolves.toMatchObject({ action: "seeded" });
  });

  it("cleans only valid stale claim and seed temps after process death", async () => {
    const lineageDir = join(root, "pi-lineage");
    const contextDir = join(root, "context");
    const sentinelPath = join(root, "stale-temp-sentinel");
    writeFileSync(sentinelPath, "sentinel-bytes");

    const claimInput = baseInput({
      operationId: "claim-temp-operation",
      targetConversationId: "claim-temp-target",
    });
    const claimChild = await runLineageChild(claimInput, "claimTempFlushed");
    expect(claimChild.code).toBe(86);
    const staleClaimTemps = tempFiles(lineageDir);
    expect(staleClaimTemps).toHaveLength(1);
    const malformedClaimTemp = join(
      lineageDir,
      ".claim-temp-target.claim.json.2147483647.unrelated.claim.tmp",
    );
    const symlinkClaimTemp = join(
      lineageDir,
      ".claim-temp-target.claim.json.2147483647.symlink.claim.tmp",
    );
    writeFileSync(malformedClaimTemp, "not-json\n");
    symlinkSync(sentinelPath, symlinkClaimTemp);

    const { preparePiLineage } = await bridge();
    await expect(preparePiLineage(claimInput)).resolves.toMatchObject({
      action: "seeded",
    });

    for (const staleTemp of staleClaimTemps) expect(existsSync(staleTemp)).toBe(false);
    expect(readFileSync(malformedClaimTemp, "utf8")).toBe("not-json\n");
    expect(lstatSync(symlinkClaimTemp).isSymbolicLink()).toBe(true);

    const seedInput = baseInput({
      operationId: "seed-temp-operation",
      targetConversationId: "seed-temp-target",
    });
    const seedChild = await runLineageChild(seedInput, "seedStaged");
    expect(seedChild.code).toBe(86);
    const staleSeedTemps = tempFiles(contextDir).filter((path) =>
      path.includes("seed-temp-target"),
    );
    expect(staleSeedTemps).toHaveLength(1);
    const malformedSeedTemp = join(
      contextDir,
      ".seed-temp-target.2147483647.unrelated.seed.tmp",
    );
    const symlinkSeedTemp = join(
      contextDir,
      ".seed-temp-target.2147483647.symlink.seed.tmp",
    );
    writeFileSync(malformedSeedTemp, "not-json\n");
    symlinkSync(sentinelPath, symlinkSeedTemp);

    await expect(preparePiLineage(seedInput)).resolves.toMatchObject({
      action: "existing",
    });

    for (const staleTemp of staleSeedTemps) expect(existsSync(staleTemp)).toBe(false);
    expect(readFileSync(malformedSeedTemp, "utf8")).toBe("not-json\n");
    expect(lstatSync(symlinkSeedTemp).isSymbolicLink()).toBe(true);
    expect(readFileSync(sentinelPath, "utf8")).toBe("sentinel-bytes");
  }, 60_000);

  it("does not publish or remove through a swapped claim temp pathname", async () => {
    const { preparePiLineage } = await bridge();
    const sentinelPath = join(root, "claim-swap-sentinel");
    writeFileSync(sentinelPath, "sentinel-bytes");

    await expect(
      preparePiLineage(baseInput(), {
        onStage(stage: string, details?: { tempPath?: string }) {
          if (stage !== "claimTempFlushed") return;
          rmSync(details!.tempPath!, { force: true });
          symlinkSync(sentinelPath, details!.tempPath!);
        },
      }),
    ).rejects.toMatchObject({ code: "CORRUPT_LINEAGE_TARGET" });

    expect(readFileSync(sentinelPath, "utf8")).toBe("sentinel-bytes");
    expect(existsSync(claimFile("target-conversation"))).toBe(false);
    expect(existsSync(resultFile("target-conversation"))).toBe(false);
  });

  it("does not publish or recursively clean through a swapped clone stage", async () => {
    writePiSource("source-conversation", "source-runtime");
    const { preparePiLineage } = await bridge();
    const hostileDir = join(root, "hostile-clone-stage");
    const sentinelPath = join(hostileDir, "sentinel");
    mkdirSync(hostileDir);
    writeFileSync(sentinelPath, "sentinel-bytes");
    const input = baseInput({
      sources: [
        {
          conversationId: "source-conversation",
          runtimeKind: "pi",
          runtimeSessionId: "source-runtime",
        },
      ],
    });

    await expect(
      preparePiLineage(input, {
        onStage(stage: string, details?: { stageDir?: string }) {
          if (stage !== "cloneStaged") return;
          rmSync(details!.stageDir!, { recursive: true, force: true });
          symlinkSync(hostileDir, details!.stageDir!, "dir");
        },
      }),
    ).rejects.toMatchObject({ code: "LINEAGE_STAGE_UNAVAILABLE" });

    expect(readFileSync(sentinelPath, "utf8")).toBe("sentinel-bytes");
    expect(existsSync(targetDir("target-conversation"))).toBe(false);
    expect(existsSync(resultFile("target-conversation"))).toBe(false);
  });

  it("does not publish or remove through a swapped seed temp pathname", async () => {
    const { preparePiLineage } = await bridge();
    const sentinelPath = join(root, "seed-swap-sentinel");
    writeFileSync(sentinelPath, "sentinel-bytes");

    await expect(
      preparePiLineage(baseInput(), {
        onStage(stage: string, details?: { tempPath?: string }) {
          if (stage !== "seedStaged") return;
          rmSync(details!.tempPath!, { force: true });
          symlinkSync(sentinelPath, details!.tempPath!);
        },
      }),
    ).rejects.toMatchObject({ code: "CORRUPT_LINEAGE_TARGET" });

    expect(readFileSync(sentinelPath, "utf8")).toBe("sentinel-bytes");
    expect(existsSync(contextFile("target-conversation"))).toBe(false);
    expect(existsSync(resultFile("target-conversation"))).toBe(false);
  });

  it("adopts a receipted artifact after a partial result temp without exposing a final result", async () => {
    const { preparePiLineage } = await bridge();
    const input = baseInput();
    let faultObserved = false;

    await expect(
      preparePiLineage(input, {
        onStage(stage: string, details?: { tempPath?: string }) {
          if (stage !== "resultTempFlushed") return;
          faultObserved = true;
          writeFileSync(details!.tempPath!, '{"partial"');
          throw new Error("injected partial result crash");
        },
      }),
    ).rejects.toThrow("injected partial result crash");

    expect(faultObserved).toBe(true);
    expect(existsSync(claimFile("target-conversation"))).toBe(true);
    expect(existsSync(contextFile("target-conversation"))).toBe(true);
    expect(existsSync(resultFile("target-conversation"))).toBe(false);
    await expect(preparePiLineage(input)).resolves.toMatchObject({ action: "existing" });
  });

  it("scrubs native coded errors from the sidecar response", async () => {
    const { preparePiLineageEvent } = await bridge();
    const nativeError = Object.assign(
      new Error(`EACCES: /private/secret/path contained transcript hello`),
      { code: "EACCES" },
    );
    const event = await preparePiLineageEvent(
      { ...baseInput(), id: "request-native-error" },
      async () => {
        throw nativeError;
      },
    );

    expect(event).toEqual({
      type: "sessionLineagePrepared",
      id: "request-native-error",
      success: false,
      code: "LINEAGE_PREPARATION_FAILED",
      message: "Pi lineage preparation failed unexpectedly",
      executionOwnerConversationId: "source-conversation",
      processGeneration: "17",
    });
    expect(JSON.stringify(event)).not.toContain("/private/secret/path");
    expect(JSON.stringify(event)).not.toContain("transcript hello");
    expect(JSON.stringify(event)).not.toContain("EACCES");
  });

  it("preserves only a typed Pi lineage error's safe code and message", async () => {
    const { PiLineageError, preparePiLineageEvent } = await bridge();
    const event = await preparePiLineageEvent(
      { ...baseInput(), id: "request-typed-error" },
      async () => {
        throw new PiLineageError("CORRUPT_PI_SOURCE", "Pi lineage source is corrupt");
      },
    );

    expect(event).toEqual({
      type: "sessionLineagePrepared",
      id: "request-typed-error",
      success: false,
      code: "CORRUPT_PI_SOURCE",
      message: "Pi lineage source is corrupt",
      executionOwnerConversationId: "source-conversation",
      processGeneration: "17",
    });
  });

  it("attests owner and process generation in a successful sidecar response", async () => {
    const { preparePiLineageEvent } = await bridge();
    const event = await preparePiLineageEvent(
      { ...baseInput(), id: "request-success" },
      async () => ({
        action: "seeded",
        runtimeKind: "unknown",
        runtimeSessionId: null,
        inputDigest: "a".repeat(64),
      }),
    );

    expect(event).toMatchObject({
      type: "sessionLineagePrepared",
      id: "request-success",
      success: true,
      executionOwnerConversationId: "source-conversation",
      processGeneration: "17",
    });
  });
});
