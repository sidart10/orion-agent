/**
 * SubagentJsonlWriter Tests
 *
 * Tests: monotonic sequence, rotation threshold, keep-last-3,
 * vault-null guard, and parent/child correlation.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  readdirSync,
  mkdirSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import { tmpdir } from "os";

let tmpVault: string;
let WriterClass: typeof import("../../../../src-tauri/sidecar/subagent/jsonl-writer.mjs").SubagentJsonlWriter;

beforeEach(async () => {
  vi.resetModules();
  tmpVault = mkdtempSync(join(tmpdir(), "subagent-writer-test-"));
  process.env.ORION_VAULT_ROOT = tmpVault;
  const mod =
    await import("../../../../src-tauri/sidecar/subagent/jsonl-writer.mjs");
  WriterClass = mod.SubagentJsonlWriter;
});

afterEach(() => {
  delete process.env.ORION_VAULT_ROOT;
  try {
    rmSync(tmpVault, { recursive: true, force: true });
  } catch {
    // best-effort
  }
});

// ── helpers ──────────────────────────────────────────────────────────────────

function readRecords(dir: string): Record<string, unknown>[] {
  const file = join(dir, "events.jsonl");
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function convDir(conversationId: string): string {
  return join(tmpVault, ".orion", "subagent-events", conversationId);
}

// ── 1. 100 sequential appends, monotonic sequence ────────────────────────────

describe("sequential appends", () => {
  it("produces 100 lines with monotonic sequence 0..99", () => {
    const writer = new WriterClass("conv-test-1");

    for (let i = 0; i < 100; i++) {
      const ok = writer.append({ type: "text", text: `hi ${i}` });
      expect(ok).toBe(true);
    }

    const dir = convDir("conv-test-1");
    const records = readRecords(dir);

    expect(records).toHaveLength(100);
    for (let i = 0; i < 100; i++) {
      expect(records[i].sequence).toBe(i);
      expect(records[i].rootConversationId).toBe("conv-test-1");
      expect(typeof records[i].appendedAt).toBe("string");
    }
  });
});

// ── 2. Rotation at small threshold ───────────────────────────────────────────

describe("rotation", () => {
  it("rotates events.jsonl when file exceeds rotateAtBytes=1024", () => {
    // Use a small threshold so rotation fires within a reasonable append count.
    // SIZE_CHECK_INTERVAL is 100 — rotation check runs after every 100 appends.
    // Each record is ~80-100 bytes. After 100 appends we'll be at ~9KB > 1KB threshold.
    const writer = new WriterClass("conv-rotate-1", { rotateAtBytes: 1024 });

    for (let i = 0; i < 150; i++) {
      writer.append({
        type: "text",
        text: `event-${i}`,
        subagentSessionId: "sa-1",
      });
    }

    const dir = convDir("conv-rotate-1");
    const all = readdirSync(dir);
    const rotated = all.filter(
      (n) => n.startsWith("events-") && n.endsWith(".jsonl"),
    );

    // Rotation must have fired at least once
    expect(rotated.length).toBeGreaterThanOrEqual(1);
    // Current active file must still exist (subsequent appends recreate it)
    expect(all).toContain("events.jsonl");
  });
});

// ── 3. Keep-last-3 after 4+ rotations ────────────────────────────────────────

describe("keep-last-3 cleanup", () => {
  it("deletes oldest rotated files, keeping exactly 3", () => {
    // Pre-seed 5 rotated files with ascending ISO timestamps
    const dir = convDir("conv-rotate-3");
    mkdirSync(dir, { recursive: true });

    const seeds = [
      "events-2026-01-01T00-00-00-000Z.jsonl",
      "events-2026-01-02T00-00-00-000Z.jsonl",
      "events-2026-01-03T00-00-00-000Z.jsonl",
      "events-2026-01-04T00-00-00-000Z.jsonl",
      "events-2026-01-05T00-00-00-000Z.jsonl",
    ];
    for (const name of seeds) {
      writeFileSync(join(dir, name), "x".repeat(1024) + "\n");
    }

    // Trigger one more rotation by filling events.jsonl past the 1-byte threshold
    // Use rotateAtBytes=1 so every size check triggers
    const writer = new WriterClass("conv-rotate-3", { rotateAtBytes: 1 });

    // Need to reach SIZE_CHECK_INTERVAL (100) appends to trigger the check
    for (let i = 0; i < 100; i++) {
      writer.append({ type: "ping", i });
    }

    const all = readdirSync(dir);
    const rotated = all
      .filter((n) => n.startsWith("events-") && n.endsWith(".jsonl"))
      .sort();

    // Exactly 3 rotated files must remain (oldest purged)
    expect(rotated).toHaveLength(3);

    // The 2 oldest seeds must be gone
    expect(rotated).not.toContain(seeds[0]);
    expect(rotated).not.toContain(seeds[1]);
  });
});

// ── 4. Vault-null guard ───────────────────────────────────────────────────────

describe("vault-null guard", () => {
  it("returns false and creates no files when ORION_VAULT_ROOT is unset", async () => {
    // Must reload module without the env var so requireVaultRoot returns null
    vi.resetModules();
    delete process.env.ORION_VAULT_ROOT;
    const mod =
      await import("../../../../src-tauri/sidecar/subagent/jsonl-writer.mjs");
    const writer = new mod.SubagentJsonlWriter("conv-no-vault");

    const result = writer.append({ type: "text", text: "hello" });

    expect(result).toBe(false);

    // No directory should have been created in tmpVault (it's still set from outer scope
    // only at OS level — requireVaultRoot reads the live env var at call time)
    const eventsDir = join(
      tmpVault,
      ".orion",
      "subagent-events",
      "conv-no-vault",
    );
    let exists = false;
    try {
      readdirSync(eventsDir);
      exists = true;
    } catch {
      exists = false;
    }
    expect(exists).toBe(false);
  });
});

// ── 5. Parent/child correlation ───────────────────────────────────────────────

describe("parent/child correlation", () => {
  it("two writers with same rootConversationId write to the same file; sequences are independent", () => {
    const writer1 = new WriterClass("conv-root-1");
    const writer2 = new WriterClass("conv-root-1");

    for (let i = 0; i < 5; i++) {
      writer1.append({ type: "text", subagentSessionId: "sa-parent", i });
      writer2.append({ type: "tool", subagentSessionId: "sa-child", i });
    }

    const dir = convDir("conv-root-1");
    const records = readRecords(dir);

    // Both writers contributed — 10 total records
    expect(records).toHaveLength(10);

    // Each writer's sequences are independently 0..4
    const parent = records.filter((r) => r.subagentSessionId === "sa-parent");
    const child = records.filter((r) => r.subagentSessionId === "sa-child");

    expect(parent).toHaveLength(5);
    expect(child).toHaveLength(5);

    const parentSeqs = parent
      .map((r) => r.sequence as number)
      .sort((a, b) => a - b);
    const childSeqs = child
      .map((r) => r.sequence as number)
      .sort((a, b) => a - b);

    expect(parentSeqs).toEqual([0, 1, 2, 3, 4]);
    expect(childSeqs).toEqual([0, 1, 2, 3, 4]);

    // All records have rootConversationId set
    for (const r of records) {
      expect(r.rootConversationId).toBe("conv-root-1");
    }
  });
});
