/**
 * Tests for resumeByTransactionId in session-manager.ts.
 *
 * Mocks @tauri-apps/api/core invoke to isolate from Rust command availability.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock invoke before importing the module under test
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

import { invoke } from "@tauri-apps/api/core";
import { resumeByTransactionId } from "@/lib/sdk/session-manager";

const mockInvoke = vi.mocked(invoke);

describe("resumeByTransactionId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("calls invoke with the correct command and txnId argument", async () => {
    mockInvoke.mockResolvedValueOnce(null);
    await resumeByTransactionId("txn-abc12345678");
    expect(mockInvoke).toHaveBeenCalledWith("resume_by_transaction_id", {
      txnId: "txn-abc12345678",
    });
  });

  it("returns the Conversation object when invoke resolves with one", async () => {
    const fakeConv = {
      id: "conv-1",
      type: "chat",
      title: "Test",
      message_count: 3,
    };
    mockInvoke.mockResolvedValueOnce(fakeConv);
    const result = await resumeByTransactionId("txn-abc12345678");
    expect(result).toEqual(fakeConv);
  });

  it("returns null when invoke resolves with null (no matching session)", async () => {
    mockInvoke.mockResolvedValueOnce(null);
    const result = await resumeByTransactionId("txn-notfound0000");
    expect(result).toBeNull();
  });

  it("returns null (non-fatal) when invoke throws", async () => {
    mockInvoke.mockRejectedValueOnce(new Error("command not found"));
    const result = await resumeByTransactionId("txn-abc12345678");
    expect(result).toBeNull();
  });
});
