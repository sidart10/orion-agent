/**
 * Tests for R3 transaction ID injection logic in handler.mjs.
 *
 * We test the extracted `maybeInjectTxnId` helper directly rather than
 * mocking the full handleQueryInternal, which avoids heavyweight sidecar
 * dependency setup.
 */
import { describe, it, expect, beforeEach } from "vitest";
import {
  maybeInjectTxnId,
  generateTransactionId,
  parseTransactionId,
} from "../../../../src-tauri/sidecar/engine/transaction-id.mjs";

// ---------------------------------------------------------------------------
// maybeInjectTxnId — pure helper
// ---------------------------------------------------------------------------

describe("maybeInjectTxnId", () => {
  const PROMPT = "Hello, world!";
  let txnId: string;

  beforeEach(() => {
    txnId = generateTransactionId();
  });

  it("does NOT inject when ORION_TXN_ID_INJECT is unset", () => {
    const env = {} as Record<string, string | undefined>;
    const result = maybeInjectTxnId(PROMPT, txnId, {}, env);
    expect(result).toBe(PROMPT);
    expect(parseTransactionId(result)).toBeNull();
  });

  it("does NOT inject when ORION_TXN_ID_INJECT=false", () => {
    const env = { ORION_TXN_ID_INJECT: "false" };
    const result = maybeInjectTxnId(PROMPT, txnId, {}, env);
    expect(result).toBe(PROMPT);
  });

  it("injects when ORION_TXN_ID_INJECT=true", () => {
    const env = { ORION_TXN_ID_INJECT: "true" };
    const result = maybeInjectTxnId(PROMPT, txnId, {}, env);
    expect(result).toMatch(/^\[TX-ID: txn-[\w-]{12}\]\n\n/);
    expect(parseTransactionId(result)).toBe(txnId);
    // Original prompt content preserved
    expect(result).toContain(PROMPT);
  });

  it("does NOT inject when reviewMode=true even if env is true", () => {
    const env = { ORION_TXN_ID_INJECT: "true" };
    const command = { reviewMode: true };
    const result = maybeInjectTxnId(PROMPT, txnId, command, env);
    expect(result).toBe(PROMPT);
  });

  it("does NOT inject when target is set (inline-edit carve-out)", () => {
    const env = { ORION_TXN_ID_INJECT: "true" };
    const command = { target: "inline-edit" };
    const result = maybeInjectTxnId(PROMPT, txnId, command, env);
    expect(result).toBe(PROMPT);
  });

  it("does NOT inject when target is any non-null value", () => {
    const env = { ORION_TXN_ID_INJECT: "true" };
    const command = { target: 42 };
    const result = maybeInjectTxnId(PROMPT, txnId, command, env);
    expect(result).toBe(PROMPT);
  });
});

// ---------------------------------------------------------------------------
// generateTransactionId — format validation
// ---------------------------------------------------------------------------

describe("generateTransactionId", () => {
  it("matches /^txn-[\\w-]{12}$/", () => {
    const id = generateTransactionId();
    expect(id).toMatch(/^txn-[\w-]{12}$/);
  });

  it("produces distinct IDs across multiple calls", () => {
    const ids = new Set(
      Array.from({ length: 20 }, () => generateTransactionId()),
    );
    expect(ids.size).toBe(20);
  });
});
