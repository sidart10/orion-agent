/**
 * agents/archive-cache.mjs — unit tests
 *
 * WFS-agent-folder-unification IMPL-007.
 *
 * Locked invariants under test:
 *   - 5s TTL: cache hits within window do not re-query DB
 *   - TTL expiry forces re-read
 *   - invalidate(slug) clears a single entry
 *   - invalidateAll() clears every entry (called on agentsReloaded)
 *   - Built-in archived agents and vault archived agents behave identically
 *     (the cache is layer-agnostic — both flow through the same DB column)
 *   - AgentArchivedError carries code='AGENT_ARCHIVED'
 *   - Unknown slug or absent DB returns false (does not throw, does not cache)
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "module";
import { mkdtempSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";

const require_ = createRequire(import.meta.url);

import {
  isArchived,
  invalidate,
  invalidateAll,
  AgentArchivedError,
  __setTtlForTest,
  __cacheSize,
} from "../../../../src-tauri/sidecar/agents/archive-cache.mjs";

// ---------------------------------------------------------------------------
// Fixture helpers
// ---------------------------------------------------------------------------

interface DbCtx {
  dbPath: string;
  setArchived: (slug: string, archived: boolean) => void;
  insertAgent: (
    slug: string,
    archived: boolean,
    sourceLayer?: "builtin" | "vault",
  ) => void;
}

function setupTempDb(tmpRoot: string): DbCtx {
  const { DatabaseSync } = require_("node:sqlite");
  const dbPath = join(tmpRoot, "test.db");
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE agents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      avatar_emoji TEXT,
      source_path TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'claude_sdk',
      model TEXT,
      custom_env TEXT,
      custom_args TEXT,
      mcp_config TEXT,
      max_concurrent_runs INTEGER NOT NULL DEFAULT 1,
      is_archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  return {
    dbPath,
    insertAgent: (slug, archived, sourceLayer = "builtin") => {
      const writeDb = new DatabaseSync(dbPath);
      try {
        const sourcePath =
          sourceLayer === "builtin"
            ? `/orion/prompts/agents/${slug}`
            : `/vault/agents/${slug}`;
        writeDb
          .prepare(
            `INSERT INTO agents (id, name, slug, description, source_path, is_archived)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(
            `agent_${slug}`,
            slug,
            slug,
            "test agent",
            sourcePath,
            archived ? 1 : 0,
          );
      } finally {
        writeDb.close();
      }
    },
    setArchived: (slug, archived) => {
      const writeDb = new DatabaseSync(dbPath);
      try {
        writeDb
          .prepare("UPDATE agents SET is_archived = ? WHERE slug = ?")
          .run(archived ? 1 : 0, slug);
      } finally {
        writeDb.close();
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe("agents/archive-cache", () => {
  let tmpRoot: string;
  let ctx: DbCtx;
  let originalDbPath: string | undefined;

  beforeEach(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), "orion-test-archive-cache-"));
    ctx = setupTempDb(tmpRoot);
    originalDbPath = process.env.ORION_DB_PATH;
    process.env.ORION_DB_PATH = ctx.dbPath;
    invalidateAll();
  });

  afterEach(() => {
    if (originalDbPath === undefined) delete process.env.ORION_DB_PATH;
    else process.env.ORION_DB_PATH = originalDbPath;
    invalidateAll();
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  // -------------------------------------------------------------------------
  // ARC-001: AgentArchivedError carries the right shape
  // -------------------------------------------------------------------------

  it("ARC-001: AgentArchivedError has code='AGENT_ARCHIVED' and slug", () => {
    const err = new AgentArchivedError(
      "Agent 'foo' is archived. Restore via Settings → Agents.",
      "foo",
    );
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("AgentArchivedError");
    expect(err.code).toBe("AGENT_ARCHIVED");
    expect(err.slug).toBe("foo");
    expect(err.message).toContain("archived");
  });

  // -------------------------------------------------------------------------
  // ARC-010: archived flag round-trips from DB
  // -------------------------------------------------------------------------

  it("ARC-010: returns true for archived row, false for active row", () => {
    ctx.insertAgent("alpha", true);
    ctx.insertAgent("beta", false);
    expect(isArchived("alpha")).toBe(true);
    expect(isArchived("beta")).toBe(false);
  });

  // -------------------------------------------------------------------------
  // ARC-020: cache hit within TTL does NOT re-read DB
  // -------------------------------------------------------------------------

  it("ARC-020: cache hit within TTL stays stale even after DB mutation", () => {
    ctx.insertAgent("gamma", true);
    expect(isArchived("gamma")).toBe(true);
    // Mutate behind the cache's back.
    ctx.setArchived("gamma", false);
    // Within TTL: cached value still wins.
    expect(isArchived("gamma")).toBe(true);
  });

  // -------------------------------------------------------------------------
  // ARC-021: TTL expiry forces re-read
  // -------------------------------------------------------------------------

  it("ARC-021: cache miss after TTL expiry re-reads DB", () => {
    ctx.insertAgent("delta", true);
    // Use injected `now` so the test does not depend on real time.
    const t0 = 1_000_000;
    expect(isArchived("delta", { now: t0 })).toBe(true);
    // Behind the cache's back: unarchive.
    ctx.setArchived("delta", false);
    // Still within 5s window — cached `true` returned.
    expect(isArchived("delta", { now: t0 + 4_999 })).toBe(true);
    // Advance past TTL — re-read sees the fresh DB value.
    expect(isArchived("delta", { now: t0 + 5_001 })).toBe(false);
  });

  // -------------------------------------------------------------------------
  // ARC-030: invalidate(slug) forces re-read on next call
  // -------------------------------------------------------------------------

  it("ARC-030: invalidate(slug) forces an immediate re-read for that slug only", () => {
    ctx.insertAgent("epsilon", true);
    ctx.insertAgent("zeta", true);
    expect(isArchived("epsilon")).toBe(true);
    expect(isArchived("zeta")).toBe(true);

    // Mutate both behind the cache.
    ctx.setArchived("epsilon", false);
    ctx.setArchived("zeta", false);

    // Invalidate only one.
    invalidate("epsilon");

    // epsilon re-reads → false. zeta still cached → true.
    expect(isArchived("epsilon")).toBe(false);
    expect(isArchived("zeta")).toBe(true);
  });

  // -------------------------------------------------------------------------
  // ARC-031: invalidateAll() clears every entry (agents_reload path)
  // -------------------------------------------------------------------------

  it("ARC-031: invalidateAll() clears every entry — primary refresh trigger", () => {
    ctx.insertAgent("eta", true);
    ctx.insertAgent("theta", true);
    expect(isArchived("eta")).toBe(true);
    expect(isArchived("theta")).toBe(true);
    expect(__cacheSize()).toBe(2);

    invalidateAll();
    expect(__cacheSize()).toBe(0);

    // After invalidation, fresh DB values flow through.
    ctx.setArchived("eta", false);
    expect(isArchived("eta")).toBe(false);
  });

  // -------------------------------------------------------------------------
  // ARC-040: built-in archived behaves identically to vault archived
  // -------------------------------------------------------------------------

  it("ARC-040: built-in archived agent and vault archived agent both reject identically", () => {
    ctx.insertAgent("builtin-foo", true, "builtin");
    ctx.insertAgent("vault-foo", true, "vault");

    // The cache is layer-agnostic — both DB rows have is_archived=1.
    expect(isArchived("builtin-foo")).toBe(true);
    expect(isArchived("vault-foo")).toBe(true);

    // And both produce the same error shape when wrapped.
    const e1 = new AgentArchivedError(
      "Agent 'builtin-foo' is archived. Restore via Settings → Agents.",
      "builtin-foo",
    );
    const e2 = new AgentArchivedError(
      "Agent 'vault-foo' is archived. Restore via Settings → Agents.",
      "vault-foo",
    );
    expect(e1.code).toBe(e2.code);
    expect(e1.code).toBe("AGENT_ARCHIVED");
  });

  // -------------------------------------------------------------------------
  // ARC-050: unknown slug returns false (and does NOT pollute cache)
  // -------------------------------------------------------------------------

  it("ARC-050: unknown slug returns false without populating cache", () => {
    expect(isArchived("does-not-exist")).toBe(false);
    expect(__cacheSize()).toBe(0);

    // Now insert it as archived — should immediately reflect on next call,
    // because the negative result was NOT cached.
    ctx.insertAgent("does-not-exist", true);
    expect(isArchived("does-not-exist")).toBe(true);
  });

  // -------------------------------------------------------------------------
  // ARC-051: empty/invalid slug returns false (defensive)
  // -------------------------------------------------------------------------

  it("ARC-051: empty / non-string slug returns false without DB hit", () => {
    expect(isArchived("")).toBe(false);
    // @ts-expect-error — defensive runtime check
    expect(isArchived(undefined)).toBe(false);
    // @ts-expect-error — defensive runtime check
    expect(isArchived(null)).toBe(false);
    expect(__cacheSize()).toBe(0);
  });

  // -------------------------------------------------------------------------
  // ARC-060: missing ORION_DB_PATH does not throw
  // -------------------------------------------------------------------------

  it("ARC-060: missing DB path returns false (no throw)", () => {
    delete process.env.ORION_DB_PATH;
    expect(isArchived("alpha")).toBe(false);
    // No partial state cached.
    expect(__cacheSize()).toBe(0);
  });

  // -------------------------------------------------------------------------
  // ARC-070: __setTtlForTest tightens TTL window for fast tests
  // -------------------------------------------------------------------------

  it("ARC-070: __setTtlForTest scopes TTL override and restores cleanly", () => {
    const restore = __setTtlForTest(0);
    try {
      ctx.insertAgent("kappa", true);
      const t0 = 1_000_000;
      expect(isArchived("kappa", { now: t0 })).toBe(true);
      ctx.setArchived("kappa", false);
      // With TTL=0, even t0 is already expired → re-read on next call.
      expect(isArchived("kappa", { now: t0 + 1 })).toBe(false);
    } finally {
      restore();
    }
  });
});
