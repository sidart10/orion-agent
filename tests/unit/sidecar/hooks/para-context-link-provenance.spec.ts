/**
 * Phase-2 2d — provenance fix for the hook edge-writer (`linkKnowledgeGraphDirect`).
 *
 * The auto co-reference path now passes `source: 'inferred'`; an explicit link
 * defaults to `'agent'`. Critically, an `inferred` write must NEVER downgrade an
 * existing explicit (`user`/`agent`) or structural (`yaml_sync`) edge — the
 * ON CONFLICT update is WHERE-gated for that case.
 *
 * These are DB-level assertions (the auto-edges spec mocks mcpInvoke), driven
 * through a temp `node:sqlite` DB via ORION_DB_PATH.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
// The hook writes via its own `node:sqlite` (runtime require); the test creates +
// reads the same SQLite file with better-sqlite3 (vite cannot bundle the built-in
// `node:sqlite` from a spec). Same on-disk file → fully compatible.
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { linkKnowledgeGraphDirect } from "../../../../src-tauri/sidecar/hooks/para-context-hook.mjs";

const EDGES_DDL = `CREATE TABLE IF NOT EXISTS memory_edges (
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  edge_type TEXT NOT NULL,
  strength REAL NOT NULL DEFAULT 0.5,
  source TEXT NOT NULL DEFAULT 'user',
  conversation_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (from_id, to_id, edge_type)
)`;

describe("linkKnowledgeGraphDirect provenance (2d)", () => {
  let tmp: string;
  let dbPath: string;
  let prevDbPath: string | undefined;

  beforeAll(() => {
    prevDbPath = process.env.ORION_DB_PATH;
  });
  afterAll(() => {
    if (prevDbPath === undefined) delete process.env.ORION_DB_PATH;
    else process.env.ORION_DB_PATH = prevDbPath;
  });

  // Fresh DB per test.
  let setup: () => void;
  afterEach(() => {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  });
  setup = () => {
    tmp = mkdtempSync(join(tmpdir(), "orion-2d-"));
    dbPath = join(tmp, "orion.db");
    process.env.ORION_DB_PATH = dbPath;
    const db = new Database(dbPath);
    db.exec(EDGES_DDL);
    db.close();
  };

  const sourceOf = (from: string, to: string, type: string): string | undefined => {
    const db = new Database(dbPath, { readonly: true });
    const row = db
      .prepare("SELECT source FROM memory_edges WHERE from_id=? AND to_id=? AND edge_type=?")
      .get(from, to, type) as { source?: string } | undefined;
    db.close();
    return row?.source;
  };

  it("an explicit link with no source defaults to 'agent'", async () => {
    setup();
    const res = await linkKnowledgeGraphDirect({
      from_id: "proj_a",
      to_id: "res_b",
      edge_type: "related_to",
      strength: 0.5,
    });
    expect(res.edge.source).toBe("agent");
    expect(sourceOf("proj_a", "res_b", "related_to")).toBe("agent");
  });

  it("an auto co-ref writes source='inferred' on a fresh edge", async () => {
    setup();
    await linkKnowledgeGraphDirect({
      from_id: "proj_a",
      to_id: "res_b",
      edge_type: "related_to",
      strength: 0.4,
      source: "inferred",
    });
    expect(sourceOf("proj_a", "res_b", "related_to")).toBe("inferred");
  });

  it("an 'inferred' write does NOT downgrade an existing 'agent' edge", async () => {
    setup();
    // Pre-existing explicit agent edge.
    const db = new Database(dbPath);
    db.prepare(
      "INSERT INTO memory_edges (from_id,to_id,edge_type,strength,source) VALUES (?,?,?,?,?)",
    ).run("proj_a", "res_b", "related_to", 0.9, "agent");
    db.close();

    // Auto co-ref tries to (re)link the same pair as 'inferred'.
    await linkKnowledgeGraphDirect({
      from_id: "proj_a",
      to_id: "res_b",
      edge_type: "related_to",
      strength: 0.4,
      source: "inferred",
    });

    // Provenance preserved — NOT downgraded to inferred.
    expect(sourceOf("proj_a", "res_b", "related_to")).toBe("agent");
  });

  it("an explicit 'agent' write DOES upgrade an existing 'inferred' edge", async () => {
    setup();
    const db = new Database(dbPath);
    db.prepare(
      "INSERT INTO memory_edges (from_id,to_id,edge_type,strength,source) VALUES (?,?,?,?,?)",
    ).run("proj_a", "res_b", "related_to", 0.4, "inferred");
    db.close();

    await linkKnowledgeGraphDirect({
      from_id: "proj_a",
      to_id: "res_b",
      edge_type: "related_to",
      strength: 0.5,
      source: "agent",
    });

    expect(sourceOf("proj_a", "res_b", "related_to")).toBe("agent");
  });
});
