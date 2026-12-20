import { describe, it, expect } from "vitest";
import {
  generateTransactionId,
  injectTransactionId,
  parseTransactionId,
} from "../../../../src-tauri/sidecar/engine/transaction-id.mjs";

describe("generateTransactionId", () => {
  it("produces 1000 unique IDs on consecutive calls", () => {
    const ids = new Set(
      Array.from({ length: 1000 }, () => generateTransactionId()),
    );
    expect(ids.size).toBe(1000);
  });

  it("matches format /^txn-[\\w-]{12}$/ (exactly 16 chars)", () => {
    const id = generateTransactionId();
    expect(id).toMatch(/^txn-[\w-]{12}$/);
    expect(id).toHaveLength(16);
  });
});

describe("injectTransactionId", () => {
  it("prepends [TX-ID: <id>]\\n\\n before the prompt", () => {
    const id = generateTransactionId();
    const prompt = "Hello world";
    const result = injectTransactionId(prompt, id);
    expect(result).toBe(`[TX-ID: ${id}]\n\nHello world`);
  });

  it("result starts with the TX-ID marker followed by original prompt", () => {
    const id = generateTransactionId();
    const prompt = "Multi\nline\nprompt";
    const result = injectTransactionId(prompt, id);
    expect(result.startsWith(`[TX-ID: ${id}]\n\n`)).toBe(true);
    expect(result.endsWith(prompt)).toBe(true);
  });

  it("handles empty prompt", () => {
    const id = generateTransactionId();
    const result = injectTransactionId("", id);
    expect(result).toBe(`[TX-ID: ${id}]\n\n`);
  });
});

describe("parseTransactionId", () => {
  it("round-trips inject → parse on 100 random IDs", () => {
    const prompts = [
      "Check email",
      "Summarize notes",
      "Write a report",
      "Schedule meeting",
      "Review PR",
    ];
    for (let i = 0; i < 100; i++) {
      const id = generateTransactionId();
      const base = prompts[i % prompts.length];
      const injected = injectTransactionId(base, id);
      expect(parseTransactionId(injected)).toBe(id);
    }
  });

  it("returns null for prompt WITHOUT TX-ID marker", () => {
    expect(parseTransactionId("No marker here")).toBeNull();
    expect(parseTransactionId("")).toBeNull();
    expect(parseTransactionId("TX-ID without brackets")).toBeNull();
  });

  it("extracts TX-ID even when marker is not at start of string", () => {
    const id = generateTransactionId();
    const prompt = `Some prefix text\n[TX-ID: ${id}]\nsome suffix`;
    expect(parseTransactionId(prompt)).toBe(id);
  });
});
