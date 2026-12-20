/**
 * Phase-2 2a — ensureJunctionSchema (frontend, src/lib/para/queries/relations.ts).
 *
 * The frontend heal is COLUMN-only (it relies on migration 0013 to have created
 * the table): PRAGMA table_info → ALTER ADD COLUMN for any missing union column.
 * Idempotent + degrades on error. Test ID Convention: MIG-2A-FE-{SEQ}
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/db", () => ({ db: { select: vi.fn(), execute: vi.fn() } }));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), debug: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

import { db } from "@/db";
import { ensureJunctionSchema } from "@/lib/para/queries/relations";

const selectMock = vi.mocked(db.select);
const executeMock = vi.mocked(db.execute);

describe("ensureJunctionSchema (frontend, Phase-2 2a)", () => {
  beforeEach(() => {
    selectMock.mockReset();
    executeMock.mockReset();
    executeMock.mockResolvedValue(undefined as never);
  });

  // MIG-2A-FE-001 — heals a {relationship}-only table.
  it("ALTER-adds source + last_synced_at on a {relationship}-only table", async () => {
    selectMock.mockResolvedValue([
      { name: "resource_id" },
      { name: "project_id" },
      { name: "relationship" },
      { name: "created_at" },
    ] as never);

    await ensureJunctionSchema(true); // force — bypass the module-scoped guard

    const ddls = executeMock.mock.calls.map((c) => String(c[0]));
    expect(ddls.some((s) => /ADD COLUMN source\b/.test(s))).toBe(true);
    expect(ddls.some((s) => /ADD COLUMN last_synced_at\b/.test(s))).toBe(true);
    // relationship already present → never re-added
    expect(ddls.some((s) => /ADD COLUMN relationship\b/.test(s))).toBe(false);
  });

  // MIG-2A-FE-002 — no-op when all union columns already present.
  it("issues no ALTER when the table already has every union column", async () => {
    selectMock.mockResolvedValue([
      { name: "source" },
      { name: "last_synced_at" },
      { name: "relationship" },
    ] as never);

    await ensureJunctionSchema(true);

    expect(executeMock).not.toHaveBeenCalled();
  });

  // MIG-2A-FE-003 — degrades (no throw) on a PRAGMA error.
  it("swallows a per-table error and resolves", async () => {
    selectMock.mockRejectedValue(new Error("boom") as never);
    await expect(ensureJunctionSchema(true)).resolves.toBeUndefined();
  });
});
