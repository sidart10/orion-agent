/**
 * Nightly Stale-Detection Sweep tests — F-005 Archive (IMPL-015, C2 routing).
 *
 * Covers:
 *  - suggest-mode rule writes autopilot_runs proposed rows + archive_entity_*
 *  - the AI-WITH-YOU invariant: ZERO file moves (the sweep only inserts rows)
 *  - C2 routing: candidates are autopilot_runs rows — no stale_candidates table
 *  - dedup: a dismissed candidate is NOT re-suggested until the item changes
 *  - sessions-from-archived-parent-projects auto exception
 *  - the idle-threshold boundary (active items are not flagged)
 *  - ORION_VAULT_ROOT unset → no-op with a warning
 *  - perf: <30s with 1000 active items
 *  - log output includes rules evaluated / candidates written / items auto-archived
 *
 * Uses a real in-process node:sqlite DB on a tempdir vault, mirroring
 * tests/unit/sidecar/autopilot/runner.spec.ts.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "module";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, utimesSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";

const require_ = createRequire(import.meta.url);

import {
  runStaleDetection,
  executeStaleDetection,
} from "../../../../src-tauri/sidecar/cron/stale-detection.mjs";

let tempDir: string;
let vaultRoot: string;
let dbPath: string;
let prevVaultRoot: string | undefined;
let prevDbPath: string | undefined;

const MS_PER_DAY = 86_400_000;

/**
 * Minimum viable schema slice — agents + autopilots + autopilot_runs +
 * session_index + conversations, all with the migration-0051 archive
 * extensions (kind / archive_category / archive_days_idle / archive_entity_*
 * / is_archived).
 */
function setupSchema(db: any): void {
  db.exec(`
    CREATE TABLE agents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      source_path TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'claude_sdk'
    );

    CREATE TABLE autopilots (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      project_id TEXT,
      task_title_template TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 3,
      status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'paused', 'archived')),
      acceptance_mode TEXT NOT NULL DEFAULT 'suggest'
        CHECK (acceptance_mode IN ('suggest', 'auto')),
      kind TEXT NOT NULL DEFAULT 'task',
      archive_category TEXT,
      archive_days_idle INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE para_tasks (id TEXT PRIMARY KEY);
    CREATE TABLE para_task_runs (id TEXT PRIMARY KEY);

    CREATE TABLE conversations (
      id TEXT PRIMARY KEY,
      project_id TEXT,
      type TEXT,
      is_archived INTEGER NOT NULL DEFAULT 0,
      archived_at TEXT
    );

    CREATE TABLE session_index (
      id TEXT PRIMARY KEY,
      conversation_id TEXT,
      type TEXT,
      display_name TEXT,
      is_archived INTEGER NOT NULL DEFAULT 0,
      archived_at TEXT
    );

    CREATE TABLE autopilot_runs (
      id TEXT PRIMARY KEY,
      autopilot_id TEXT NOT NULL REFERENCES autopilots(id) ON DELETE CASCADE,
      trigger_id TEXT,
      source TEXT NOT NULL CHECK (source IN ('schedule', 'manual', 'webhook', 'api', 'mention')),
      status TEXT NOT NULL DEFAULT 'proposed'
        CHECK (status IN ('proposed', 'accepted', 'dismissed', 'auto_enqueued', 'running', 'completed', 'failed', 'skipped')),
      proposed_title TEXT NOT NULL,
      proposed_notes TEXT,
      task_id TEXT,
      task_run_id TEXT,
      triggered_at TEXT NOT NULL DEFAULT (datetime('now')),
      decided_at TEXT,
      completed_at TEXT,
      error TEXT,
      archive_entity_id TEXT,
      archive_entity_type TEXT,
      archive_reason TEXT
    );
  `);
}

/** Insert an archive autopilot (kind='archive'). */
function insertArchiveRule(
  db: any,
  id: string,
  fields: Partial<{
    name: string;
    archive_category: string;
    archive_days_idle: number;
    acceptance_mode: "suggest" | "auto";
    status: "active" | "paused" | "archived";
  }> = {},
): void {
  const f = {
    name: "Archive stale projects",
    archive_category: "project",
    archive_days_idle: 90,
    acceptance_mode: "suggest" as "suggest" | "auto",
    status: "active" as "active" | "paused" | "archived",
    ...fields,
  };
  db.prepare(
    `INSERT INTO autopilots (
        id, name, agent_id, task_title_template, kind,
        archive_category, archive_days_idle, acceptance_mode, status
      ) VALUES (?, ?, 'agent_system_archive', '[archive-rule]', 'archive', ?, ?, ?, ?)`,
  ).run(
    id,
    f.name,
    f.archive_category,
    f.archive_days_idle,
    f.acceptance_mode,
    f.status,
  );
}

/**
 * Create a PARA entity directory under the vault with a _meta.yaml whose
 * updated_at is `idleDays` ago.
 */
function makeEntity(
  category: "Projects" | "Areas" | "Resources",
  name: string,
  idleDays: number,
): string {
  const dir = join(vaultRoot, category, name);
  mkdirSync(dir, { recursive: true });
  const updatedAt = new Date(Date.now() - idleDays * MS_PER_DAY).toISOString();
  const entityType =
    category === "Projects"
      ? "project"
      : category === "Areas"
        ? "area"
        : "resource";
  writeFileSync(
    join(dir, "_meta.yaml"),
    `name: ${name}\ntype: ${entityType}\nupdated_at: ${updatedAt}\n`,
    "utf-8",
  );
  // Also push the directory mtime back so the mtime fallback agrees.
  const past = (Date.now() - idleDays * MS_PER_DAY) / 1000;
  try {
    utimesSync(dir, past, past);
  } catch {
    /* best-effort */
  }
  return dir;
}

/** Collect log lines for assertion. */
function makeLogCapture(): { log: (m: string) => void; lines: string[] } {
  const lines: string[] = [];
  return { log: (m: string) => lines.push(m), lines };
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "orion-stale-detection-test-"));
  vaultRoot = join(tempDir, "vault");
  dbPath = join(tempDir, "test.db");
  mkdirSync(join(vaultRoot, "Projects"), { recursive: true });
  mkdirSync(join(vaultRoot, "Areas"), { recursive: true });
  mkdirSync(join(vaultRoot, "Resources"), { recursive: true });

  const { DatabaseSync } = require_("node:sqlite");
  const db = new DatabaseSync(dbPath);
  setupSchema(db);
  db.prepare(
    `INSERT INTO agents (id, name, slug, source_path)
     VALUES ('agent_system_archive', 'Archive (system)', 'system-archive', '<system>/archive')`,
  ).run();
  db.close();

  prevVaultRoot = process.env.ORION_VAULT_ROOT;
  prevDbPath = process.env.ORION_DB_PATH;
  process.env.ORION_VAULT_ROOT = vaultRoot;
  process.env.ORION_DB_PATH = dbPath;
});

afterEach(() => {
  if (prevVaultRoot === undefined) delete process.env.ORION_VAULT_ROOT;
  else process.env.ORION_VAULT_ROOT = prevVaultRoot;
  if (prevDbPath === undefined) delete process.env.ORION_DB_PATH;
  else process.env.ORION_DB_PATH = prevDbPath;
  rmSync(tempDir, { recursive: true, force: true });
});

/** Open a fresh handle to the test DB. */
function openDb(): any {
  const { DatabaseSync } = require_("node:sqlite");
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA foreign_keys = ON");
  return db;
}

describe("runStaleDetection — suggest-mode (C2 + AI-WITH-YOU)", () => {
  it("writes an autopilot_runs proposed row with archive_entity_* populated for a stale item", () => {
    const db = openDb();
    insertArchiveRule(db, "ap_archive", {
      archive_category: "project",
      archive_days_idle: 90,
      acceptance_mode: "suggest",
    });
    makeEntity("Projects", "stale-project", 120);

    const { log, lines } = makeLogCapture();
    const result = runStaleDetection({ db, log });

    expect(result.rulesEvaluated).toBe(1);
    expect(result.candidatesWritten).toBe(1);
    expect(result.itemsAutoArchived).toBe(0);

    const row: any = db
      .prepare(
        `SELECT autopilot_id, source, status, archive_entity_id,
                archive_entity_type, archive_reason, task_id, task_run_id
           FROM autopilot_runs`,
      )
      .get();
    expect(row.autopilot_id).toBe("ap_archive");
    expect(row.source).toBe("schedule");
    expect(row.status).toBe("proposed");
    expect(row.archive_entity_id).toBe("stale-project");
    expect(row.archive_entity_type).toBe("project");
    expect(row.archive_reason).toContain("90-day");
    // C2: candidate is a proposed row — NOT a task; task_id/task_run_id NULL.
    expect(row.task_id).toBeNull();
    expect(row.task_run_id).toBeNull();

    // Log output names rules evaluated + candidates written + auto-archived.
    const summaryLine = lines.find((l) => l.includes("complete"));
    expect(summaryLine).toBeDefined();
    expect(summaryLine).toContain("rules evaluated: 1");
    expect(summaryLine).toContain("candidates written: 1");
    expect(summaryLine).toContain("items auto-archived: 0");
    db.close();
  });

  it("does NOT flag items still within the idle threshold", () => {
    const db = openDb();
    insertArchiveRule(db, "ap_archive", { archive_days_idle: 90 });
    makeEntity("Projects", "fresh-project", 10); // active

    const result = runStaleDetection({ db, log: () => {} });
    expect(result.candidatesWritten).toBe(0);
    const count: any = db
      .prepare("SELECT COUNT(*) AS n FROM autopilot_runs")
      .get();
    expect(count.n).toBe(0);
    db.close();
  });

  it("skips paused archive rules", () => {
    const db = openDb();
    insertArchiveRule(db, "ap_paused", {
      archive_days_idle: 30,
      status: "paused",
    });
    makeEntity("Projects", "very-stale", 365);

    const result = runStaleDetection({ db, log: () => {} });
    // status='paused' rule is not even read (query filters status='active').
    expect(result.rulesEvaluated).toBe(0);
    expect(result.candidatesWritten).toBe(0);
    db.close();
  });

  it("skips structural Resources subdirectories", () => {
    const db = openDb();
    insertArchiveRule(db, "ap_res", {
      archive_category: "resource",
      archive_days_idle: 30,
    });
    // 'media' is structural — must never become a candidate.
    makeEntity("Resources", "media", 365);
    // a real resource entity IS a candidate.
    makeEntity("Resources", "old-research", 365);

    const result = runStaleDetection({ db, log: () => {} });
    expect(result.candidatesWritten).toBe(1);
    const row: any = db
      .prepare("SELECT archive_entity_id FROM autopilot_runs")
      .get();
    expect(row.archive_entity_id).toBe("old-research");
    db.close();
  });
});

describe("runStaleDetection — dedup", () => {
  it("does not re-suggest an item that already has a proposed candidate", () => {
    const db = openDb();
    insertArchiveRule(db, "ap_archive", { archive_days_idle: 90 });
    makeEntity("Projects", "stale-project", 120);

    runStaleDetection({ db, log: () => {} });
    runStaleDetection({ db, log: () => {} }); // second nightly run

    const count: any = db
      .prepare("SELECT COUNT(*) AS n FROM autopilot_runs")
      .get();
    expect(count.n).toBe(1); // not 2 — deduped
    db.close();
  });

  it("does NOT re-suggest a DISMISSED candidate until the item changes", () => {
    const db = openDb();
    insertArchiveRule(db, "ap_archive", { archive_days_idle: 90 });
    makeEntity("Projects", "stale-project", 120);

    runStaleDetection({ db, log: () => {} });
    // user dismisses the candidate
    db.prepare(
      "UPDATE autopilot_runs SET status = 'dismissed' WHERE archive_entity_id = ?",
    ).run("stale-project");

    runStaleDetection({ db, log: () => {} }); // next nightly run

    const rows: any[] = db
      .prepare(
        "SELECT status FROM autopilot_runs WHERE archive_entity_id = ?",
      )
      .all("stale-project");
    // Still exactly one row, still dismissed — NOT re-proposed.
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("dismissed");
    db.close();
  });

  it("re-proposes after a 'skipped' run (never shown to the user)", () => {
    const db = openDb();
    insertArchiveRule(db, "ap_archive", { archive_days_idle: 90 });
    makeEntity("Projects", "stale-project", 120);

    runStaleDetection({ db, log: () => {} });
    db.prepare(
      "UPDATE autopilot_runs SET status = 'skipped' WHERE archive_entity_id = ?",
    ).run("stale-project");

    runStaleDetection({ db, log: () => {} });
    const count: any = db
      .prepare("SELECT COUNT(*) AS n FROM autopilot_runs")
      .get();
    expect(count.n).toBe(2); // skipped runs do not block a fresh proposal
    db.close();
  });
});

describe("runStaleDetection — sessions-from-archived-parent-projects (auto exception)", () => {
  /**
   * Archiving a PARA project is a filesystem move — the project directory
   * lands under <vault>/Archive/Projects/<YYYY-MM>/<basename>. This helper
   * creates that archived directory; the sweep detects it by filesystem scan
   * (NOT by a conversations.is_archived flag, which the project-archive path
   * never sets).
   */
  function makeArchivedProjectDir(basename: string): void {
    const ym = new Date().toISOString().slice(0, 7); // YYYY-MM
    mkdirSync(join(vaultRoot, "Archive", "Projects", ym, basename), {
      recursive: true,
    });
  }

  it("proposes archived-parent-project sessions only when the parent project is in Archive/", () => {
    const db = openDb();
    insertArchiveRule(db, "ap_sessions", {
      name: "Archive sessions of archived projects",
      archive_category: "session",
      archive_days_idle: 0,
      acceptance_mode: "auto",
    });

    // Project A — its DIRECTORY has been archived (filesystem move into
    // Archive/Projects/). conversations.project_id links sessions by basename.
    makeArchivedProjectDir("projA");
    db.prepare(
      "INSERT INTO conversations (id, project_id, type, is_archived) VALUES ('conv_sessA', 'projA', 'adhoc', 0)",
    ).run();
    db.prepare(
      "INSERT INTO session_index (id, conversation_id, type, display_name, is_archived) VALUES ('sess_A', 'conv_sessA', 'adhoc', 'Session A', 0)",
    ).run();

    // Project B — NOT archived (no Archive/Projects/ dir). Its session must
    // NOT be flagged.
    db.prepare(
      "INSERT INTO conversations (id, project_id, type, is_archived) VALUES ('conv_sessB', 'projB', 'adhoc', 0)",
    ).run();
    db.prepare(
      "INSERT INTO session_index (id, conversation_id, type, display_name, is_archived) VALUES ('sess_B', 'conv_sessB', 'adhoc', 'Session B', 0)",
    ).run();

    const result = runStaleDetection({ db, log: () => {} });
    expect(result.candidatesWritten).toBe(1);

    const row: any = db
      .prepare(
        "SELECT archive_entity_id, archive_entity_type, status FROM autopilot_runs",
      )
      .get();
    expect(row.archive_entity_id).toBe("sess_A");
    expect(row.archive_entity_type).toBe("session");
    // Even the auto-mode exception lands as a proposed row — never a direct move.
    expect(row.status).toBe("proposed");
    db.close();
  });

  it("skips a session whose parent project is archived but the session is already archived", () => {
    const db = openDb();
    insertArchiveRule(db, "ap_sessions", {
      archive_category: "session",
      archive_days_idle: 0,
      acceptance_mode: "auto",
    });
    makeArchivedProjectDir("proj");
    db.prepare(
      "INSERT INTO conversations (id, project_id, type, is_archived) VALUES ('conv_sess', 'proj', 'adhoc', 0)",
    ).run();
    db.prepare(
      "INSERT INTO session_index (id, conversation_id, type, display_name, is_archived) VALUES ('sess_x', 'conv_sess', 'adhoc', 'X', 1)",
    ).run();

    const result = runStaleDetection({ db, log: () => {} });
    expect(result.candidatesWritten).toBe(0); // already archived — no candidate
    db.close();
  });

  it("tolerates an archived project placed directly under Archive/Projects/ (no YYYY-MM bucket)", () => {
    const db = openDb();
    insertArchiveRule(db, "ap_sessions", {
      archive_category: "session",
      archive_days_idle: 0,
      acceptance_mode: "auto",
    });
    // Directly under Archive/Projects/ — no YYYY-MM bucket.
    mkdirSync(join(vaultRoot, "Archive", "Projects", "legacy-proj"), {
      recursive: true,
    });
    db.prepare(
      "INSERT INTO conversations (id, project_id, type, is_archived) VALUES ('conv_legacy', 'legacy-proj', 'adhoc', 0)",
    ).run();
    db.prepare(
      "INSERT INTO session_index (id, conversation_id, type, display_name, is_archived) VALUES ('sess_legacy', 'conv_legacy', 'adhoc', 'Legacy', 0)",
    ).run();

    const result = runStaleDetection({ db, log: () => {} });
    expect(result.candidatesWritten).toBe(1);
    db.close();
  });

  it("writes zero candidates when no project directory is archived", () => {
    const db = openDb();
    insertArchiveRule(db, "ap_sessions", {
      archive_category: "session",
      archive_days_idle: 0,
      acceptance_mode: "auto",
    });
    // A live session linked to a project whose directory is NOT in Archive/.
    db.prepare(
      "INSERT INTO conversations (id, project_id, type, is_archived) VALUES ('conv_live', 'live-proj', 'adhoc', 0)",
    ).run();
    db.prepare(
      "INSERT INTO session_index (id, conversation_id, type, display_name, is_archived) VALUES ('sess_live', 'conv_live', 'adhoc', 'Live', 0)",
    ).run();

    const result = runStaleDetection({ db, log: () => {} });
    expect(result.candidatesWritten).toBe(0);
    db.close();
  });
});

describe("runStaleDetection — vault guard + empty state", () => {
  it("no-ops with a warning when ORION_VAULT_ROOT is unset", () => {
    delete process.env.ORION_VAULT_ROOT;
    const { log, lines } = makeLogCapture();
    const result = runStaleDetection({ db: openDb(), log });
    expect(result.skipped).toBe("no-vault-root");
    expect(result.candidatesWritten).toBe(0);
    expect(lines.some((l) => l.includes("ORION_VAULT_ROOT not set"))).toBe(
      true,
    );
  });

  it("returns 0 candidates when no archive rules are enabled", () => {
    const db = openDb();
    // no archive autopilots inserted at all
    const result = runStaleDetection({ db, log: () => {} });
    expect(result.rulesEvaluated).toBe(0);
    expect(result.candidatesWritten).toBe(0);
    expect(result.summary).toContain("0 archive rules");
    db.close();
  });
});

describe("runStaleDetection — performance", () => {
  it("completes in <30s with 1000 active items", () => {
    const db = openDb();
    insertArchiveRule(db, "ap_archive", { archive_days_idle: 90 });
    for (let i = 0; i < 1000; i++) {
      makeEntity("Projects", `proj-${i}`, 10); // all active (no candidates)
    }
    const t0 = Date.now();
    const result = runStaleDetection({ db, log: () => {} });
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeLessThan(30_000);
    expect(result.candidatesWritten).toBe(0);
    db.close();
  });
});

describe("executeStaleDetection — cron executor entry point", () => {
  it("returns the cron ExecutionResult contract with the summary in responseText", async () => {
    const db = openDb();
    insertArchiveRule(db, "ap_archive", { archive_days_idle: 90 });
    makeEntity("Projects", "stale-one", 200);

    const res: any = await executeStaleDetection(
      { id: "cjob_builtin_stale_detection" },
      { type: "stale-detection" },
      { db, log: () => {} },
    );
    expect(res.sessionId).toBeNull();
    expect(res.costUsd).toBe(0);
    expect(res.inputTokens).toBe(0);
    expect(res.outputTokens).toBe(0);
    expect(typeof res.responseText).toBe("string");
    expect(res.responseText).toContain("candidates written: 1");
    db.close();
  });
});
