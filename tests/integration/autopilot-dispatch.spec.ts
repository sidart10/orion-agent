import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'module';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

const require_ = createRequire(import.meta.url);

const mocks = vi.hoisted(() => ({
  runPiAgentQuery: vi.fn(),
  runClaudeForPrecreatedRun: vi.fn(),
  buildPiCustomTools: vi.fn(async () => ({
    tools: [{ name: 'mcp', description: 'proxy' }],
    sessionRef: {},
  })),
}));

vi.mock('../../src-tauri/sidecar/engine/pi-query-lifecycle.mjs', () => ({
  runPiAgentQuery: mocks.runPiAgentQuery,
}));

vi.mock('../../src-tauri/sidecar/query/handler.mjs', async () => {
  // Spec 6 (B4) re-anchor: runPiDispatch now enters the REAL host fresh path
  // (runPiSession → runPiEngineFresh → composePiToolMiddleware), whose
  // env-isolation middleware (engine/pi-hooks.mjs) imports
  // ORION_INTERNAL_ENV_VARS from handler.mjs. handler.mjs:525 is itself just
  // a re-export of ENV_STRIP_LIST from the leaf config/env-strip.mjs — so
  // re-export the REAL value from its leaf home here, keeping this spec off
  // handler.mjs's heavy import graph.
  const { ENV_STRIP_LIST } = await import('../../src-tauri/sidecar/config/env-strip.mjs');
  return {
    runClaudeForPrecreatedRun: mocks.runClaudeForPrecreatedRun,
    ORION_INTERNAL_ENV_VARS: ENV_STRIP_LIST,
  };
});

vi.mock('../../src-tauri/sidecar/engine/mcp-bridge.mjs', () => ({
  buildPiCustomTools: mocks.buildPiCustomTools,
}));

import { fireAutopilot, acceptProposal } from '../../src-tauri/sidecar/autopilot/runner.mjs';
import {
  dispatchAutopilotRun,
  cancelAutopilotDispatch,
} from '../../src-tauri/sidecar/autopilot/dispatcher.mjs';
import {
  configure,
  flush,
  getMessages,
  shutdown,
  _internals as messageLogInternals,
} from '../../src-tauri/sidecar/tasks/message-log.mjs';
import { completeRun, getRun, updateStatus } from '../../src-tauri/sidecar/tasks/runs.mjs';

let tempDir: string;
let dbPath: string;
let prevDbPath: string | undefined;
let prevVaultRoot: string | undefined;

function openRawDb(): any {
  const { DatabaseSync } = require_('node:sqlite');
  return new DatabaseSync(dbPath);
}

function setupSchema(db: any): void {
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

    CREATE TABLE para_tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 3,
      project_id TEXT,
      notes TEXT,
      tags TEXT,
      source_path TEXT NOT NULL,
      created_by TEXT,
      is_archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE conversations (
      id TEXT PRIMARY KEY,
      title TEXT
    );

    CREATE TABLE tool_access_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tool_key TEXT NOT NULL,
      decision TEXT NOT NULL CHECK (decision IN ('allow', 'block')),
      scope_kind TEXT NOT NULL CHECK (scope_kind IN ('project', 'global')),
      project_path TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('pending', 'active', 'disabled'))
    );

    CREATE TABLE para_task_runs (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES para_tasks(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE RESTRICT,
      conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
      sdk_session_id TEXT,
      work_dir TEXT,
      status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'dispatched', 'running', 'completed', 'failed', 'cancelled')),
      source TEXT NOT NULL DEFAULT 'manual'
        CHECK (source IN ('manual', 'autopilot', 'mention', 'webhook', 'api')),
      error TEXT,
      result_json TEXT,
      dispatched_at TEXT,
      started_at TEXT,
      completed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE task_run_messages (
      id TEXT PRIMARY KEY,
      task_run_id TEXT NOT NULL REFERENCES para_task_runs(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      type TEXT NOT NULL
        CHECK (type IN ('tool_use', 'tool_result', 'thinking', 'text', 'error')),
      tool TEXT,
      input_json TEXT,
      output_json TEXT,
      content TEXT,
      is_error INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(task_run_id, seq)
    );

    CREATE TABLE para_task_comments (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES para_tasks(id) ON DELETE CASCADE,
      author_type TEXT NOT NULL,
      author_id TEXT,
      body_md TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'comment',
      task_run_id TEXT REFERENCES para_task_runs(id) ON DELETE SET NULL,
      parent_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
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
      concurrency_policy TEXT NOT NULL DEFAULT 'skip'
        CHECK (concurrency_policy IN ('skip', 'queue', 'replace')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE autopilot_triggers (
      id TEXT PRIMARY KEY,
      autopilot_id TEXT NOT NULL REFERENCES autopilots(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('schedule', 'webhook', 'mention', 'api')),
      enabled INTEGER NOT NULL DEFAULT 1,
      cron_expression TEXT,
      timezone TEXT DEFAULT 'UTC',
      next_run_at TEXT,
      webhook_token TEXT,
      label TEXT,
      last_fired_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE autopilot_runs (
      id TEXT PRIMARY KEY,
      autopilot_id TEXT NOT NULL REFERENCES autopilots(id) ON DELETE CASCADE,
      trigger_id TEXT REFERENCES autopilot_triggers(id) ON DELETE SET NULL,
      source TEXT NOT NULL CHECK (source IN ('schedule', 'manual', 'webhook', 'api', 'mention')),
      status TEXT NOT NULL DEFAULT 'proposed'
        CHECK (status IN ('proposed', 'accepted', 'dismissed', 'auto_enqueued', 'running', 'completed', 'failed', 'skipped')),
      proposed_title TEXT NOT NULL,
      proposed_notes TEXT,
      task_id TEXT REFERENCES para_tasks(id) ON DELETE SET NULL,
      task_run_id TEXT REFERENCES para_task_runs(id) ON DELETE SET NULL,
      triggered_at TEXT NOT NULL DEFAULT (datetime('now')),
      decided_at TEXT,
      completed_at TEXT,
      error TEXT
    );
  `);
}

function seedAgent(db: any, { id, slug, model }: { id: string; slug: string; model: string }) {
  const agentPath = join(tempDir, `${slug}.md`);
  writeFileSync(agentPath, `---\nname: ${slug}\n---\nSystem prompt for ${slug}\n`);
  db.prepare(
    `INSERT INTO agents (id, name, slug, source_path, model, provider)
     VALUES (?, ?, ?, ?, ?, 'claude_sdk')`,
  ).run(id, slug, slug, agentPath, model);
}

function seedAutopilot(
  db: any,
  {
    id,
    agentId,
    name,
    acceptanceMode,
    template,
  }: {
    id: string;
    agentId: string;
    name: string;
    acceptanceMode: 'auto' | 'suggest';
    template: string;
  },
) {
  db.prepare(
    `INSERT INTO autopilots (
      id, name, agent_id, task_title_template, priority, status, acceptance_mode, concurrency_policy
    ) VALUES (?, ?, ?, ?, 3, 'active', ?, 'skip')`,
  ).run(id, name, agentId, template, acceptanceMode);
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'orion-int-autopilot-dispatch-'));
  dbPath = join(tempDir, 'int.db');
  const db = openRawDb();
  setupSchema(db);
  db.close();

  prevDbPath = process.env.ORION_DB_PATH;
  process.env.ORION_DB_PATH = dbPath;

  // CI repair 2 (Spec 6 B4): runPiDispatch mints REAL background authority
  // against getOrionHome() (dispatcher.mjs:151 → ORION_VAULT_ROOT ||
  // ~/Orion), and createRunPolicyContext correctly fail-closes when that
  // directory does not exist ("workspaceRoot must exist"). ~/Orion exists
  // on dev machines but not on CI runners — point the vault root at a
  // fixture dir so the spec is hermetic on any host.
  const vaultDir = join(tempDir, 'vault');
  mkdirSync(vaultDir, { recursive: true });
  prevVaultRoot = process.env.ORION_VAULT_ROOT;
  process.env.ORION_VAULT_ROOT = vaultDir;
  messageLogInternals._resetState();
  configure({ log: () => {}, dbPath });

  mocks.runPiAgentQuery.mockReset();
  mocks.runClaudeForPrecreatedRun.mockReset();
  mocks.buildPiCustomTools.mockClear();

  mocks.runPiAgentQuery.mockImplementation(async ({ preCreatedTaskRunId }: any) => {
    updateStatus(preCreatedTaskRunId, 'running');
    await new Promise((resolve) => setTimeout(resolve, 5));
    const { appendMessage } = await import('../../src-tauri/sidecar/tasks/message-log.mjs');
    appendMessage({
      taskRunId: preCreatedTaskRunId,
      type: 'tool_use',
      tool: 'MockTool',
      input: { prompt: 'ok' },
    });
    appendMessage({
      taskRunId: preCreatedTaskRunId,
      type: 'text',
      content: 'Pi completed',
    });
    completeRun(preCreatedTaskRunId, {
      status: 'completed',
      finalOutput: { responseText: 'Pi completed' },
    });
    flush();
    return { responseText: 'Pi completed' };
  });

  mocks.runClaudeForPrecreatedRun.mockImplementation(async ({ preCreatedTaskRunId }: any) => {
    updateStatus(preCreatedTaskRunId, 'running');
    const { appendMessage } = await import('../../src-tauri/sidecar/tasks/message-log.mjs');
    appendMessage({
      taskRunId: preCreatedTaskRunId,
      type: 'tool_use',
      tool: 'MockClaude',
      input: { prompt: 'ok' },
    });
    appendMessage({
      taskRunId: preCreatedTaskRunId,
      type: 'text',
      content: 'Claude completed',
    });
    completeRun(preCreatedTaskRunId, {
      status: 'completed',
      finalOutput: { responseText: 'Claude completed' },
    });
    flush();
    return { responseText: 'Claude completed' };
  });
});

afterEach(() => {
  shutdown();
  messageLogInternals._resetState();
  if (prevDbPath === undefined) {
    delete process.env.ORION_DB_PATH;
  } else {
    process.env.ORION_DB_PATH = prevDbPath;
  }
  if (prevVaultRoot === undefined) {
    delete process.env.ORION_VAULT_ROOT;
  } else {
    process.env.ORION_VAULT_ROOT = prevVaultRoot;
  }
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

describe('integration — autopilot dispatch', () => {
  it('auto-enqueue path dispatches Pi and completes the run with transcript rows', async () => {
    const db = openRawDb();
    seedAgent(db, {
      id: 'agent_pi',
      slug: 'pi',
      model: 'google/gemini-2.5-flash',
    });
    seedAutopilot(db, {
      id: 'auto_pi',
      agentId: 'agent_pi',
      name: 'Pi Auto',
      acceptanceMode: 'auto',
      template: 'Daily Pi brief',
    });
    db.close();

    const result = fireAutopilot('auto_pi', { source: 'schedule' });
    expect(result.status).toBe('auto_enqueued');
    expect(result.taskRunId).toBeDefined();
    const taskRunId = result.taskRunId as string;

    // Spec 6 (B4) re-anchor: the dispatch now runs the REAL host fresh path
    // (prompt/agent-catalog/sandbox-policy construction) — the first dispatch
    // in the file pays the cold-import cost, which exceeds vi.waitFor's
    // 1000ms default. Same 'completed' expectation, longer settle budget.
    await vi.waitFor(
      () => {
        expect(getRun(taskRunId)?.status).toBe('completed');
      },
      { timeout: 10_000 },
    );

    expect(getMessages(taskRunId).length).toBeGreaterThanOrEqual(2);
  });

  it('acceptProposal dispatches after commit and completes the run', async () => {
    const db = openRawDb();
    seedAgent(db, {
      id: 'agent_pi-accept',
      slug: 'pi-accept',
      model: 'google/gemini-2.5-flash',
    });
    seedAutopilot(db, {
      id: 'auto_suggest',
      agentId: 'agent_pi-accept',
      name: 'Pi Suggest',
      acceptanceMode: 'suggest',
      template: 'Suggested Pi brief',
    });
    db.close();

    const proposal = fireAutopilot('auto_suggest', { source: 'schedule' });
    expect(proposal.status).toBe('proposed');
    expect(proposal.autopilotRunId).toBeTruthy();

    const accepted = acceptProposal(proposal.autopilotRunId as string);
    await vi.waitFor(() => {
      expect(getRun(accepted.taskRunId)?.status).toBe('completed');
    });

    expect(getMessages(accepted.taskRunId).length).toBeGreaterThanOrEqual(2);
  });

  it('marks the run failed and appends an error row when the agent cannot be resolved', async () => {
    const db = openRawDb();
    seedAgent(db, {
      id: 'agent_valid',
      slug: 'valid-agent',
      model: 'google/gemini-2.5-flash',
    });
    db.prepare(
      `INSERT INTO para_tasks (
        id, title, status, priority, project_id, notes, tags, source_path, created_by
      ) VALUES ('task_missing_agent', 'Missing agent task', 'queued', 3, NULL, '', '[]', 'autopilot:test', 'autopilot:test')`,
    ).run();
    db.prepare(
      `INSERT INTO para_task_runs (id, task_id, agent_id, status, source)
       VALUES ('run_missing_agent', 'task_missing_agent', 'agent_valid', 'queued', 'autopilot')`,
    ).run();
    db.close();

    await expect(
      dispatchAutopilotRun({
        taskRunId: 'run_missing_agent',
        taskId: 'task_missing_agent',
        autopilotId: 'auto_missing',
        agentSlug: 'ghost-agent',
        prompt: 'Should fail',
        source: 'manual',
      }),
    ).rejects.toThrow(/ghost-agent/);

    await vi.waitFor(() => {
      expect(getRun('run_missing_agent')?.status).toBe('failed');
    });

    const messages = getMessages('run_missing_agent');
    expect(messages.some((msg: { type: string }) => msg.type === 'error')).toBe(true);
  });

  it('dispatches bare Claude labels through Pi end-to-end', async () => {
    const db = openRawDb();
    seedAgent(db, {
      id: 'agent_claude',
      slug: 'claude',
      model: 'claude-sonnet-4-6',
    });
    seedAutopilot(db, {
      id: 'auto_claude',
      agentId: 'agent_claude',
      name: 'Claude Auto',
      acceptanceMode: 'auto',
      template: 'Claude brief',
    });
    db.close();

    const result = fireAutopilot('auto_claude', { source: 'manual' });
    expect(result.taskRunId).toBeDefined();
    const taskRunId = result.taskRunId as string;
    await vi.waitFor(() => {
      expect(getRun(taskRunId)?.status).toBe('completed');
    });

    expect(mocks.runPiAgentQuery).toHaveBeenCalledTimes(1);
    expect(mocks.runClaudeForPrecreatedRun).not.toHaveBeenCalled();
  });

  it('dispatches Pi-routed autopilots end-to-end via dispatcher', async () => {
    const db = openRawDb();
    seedAgent(db, {
      id: 'agent_pi-direct',
      slug: 'pi-direct',
      model: 'google/gemini-2.5-flash',
    });
    db.prepare(
      `INSERT INTO para_tasks (
        id, title, status, priority, project_id, notes, tags, source_path, created_by
      ) VALUES ('task_pi_direct', 'Pi direct task', 'queued', 3, NULL, '', '[]', 'autopilot:test', 'autopilot:test')`,
    ).run();
    db.prepare(
      `INSERT INTO para_task_runs (id, task_id, agent_id, status, source)
       VALUES ('run_pi_direct', 'task_pi_direct', 'agent_pi-direct', 'queued', 'autopilot')`,
    ).run();
    db.prepare(
      `INSERT INTO autopilots (
        id, name, agent_id, task_title_template, priority, status, acceptance_mode, concurrency_policy
      ) VALUES ('auto_pi_direct', 'Pi Direct', 'agent_pi-direct', 'Pi direct', 3, 'active', 'auto', 'skip')`,
    ).run();
    db.close();

    await dispatchAutopilotRun({
      taskRunId: 'run_pi_direct',
      taskId: 'task_pi_direct',
      autopilotId: 'auto_pi_direct',
      agentSlug: 'pi-direct',
      prompt: 'Direct Pi dispatch',
      source: 'manual',
    });

    expect(getRun('run_pi_direct')?.status).toBe('completed');
    expect(mocks.runPiAgentQuery).toHaveBeenCalledTimes(1);
  });

  it('cancelAutopilotDispatch cancels an in-flight Pi dispatch', async () => {
    mocks.runPiAgentQuery.mockImplementationOnce(
      ({ id, setActiveQuery, preCreatedTaskRunId }: any) =>
        new Promise((_, reject) => {
          updateStatus(preCreatedTaskRunId, 'running');
          setActiveQuery(id, {
            close() {
              completeRun(preCreatedTaskRunId, { status: 'cancelled' });
              flush();
              reject(new Error('cancelled'));
            },
          });
        }),
    );

    const db = openRawDb();
    seedAgent(db, {
      id: 'agent_pi-cancel',
      slug: 'pi-cancel',
      model: 'google/gemini-2.5-flash',
    });
    db.prepare(
      `INSERT INTO para_tasks (
        id, title, status, priority, project_id, notes, tags, source_path, created_by
      ) VALUES ('task_cancel', 'Cancel task', 'queued', 3, NULL, '', '[]', 'autopilot:test', 'autopilot:test')`,
    ).run();
    db.prepare(
      `INSERT INTO para_task_runs (id, task_id, agent_id, status, source)
       VALUES ('run_cancel', 'task_cancel', 'agent_pi-cancel', 'queued', 'autopilot')`,
    ).run();
    db.prepare(
      `INSERT INTO autopilots (
        id, name, agent_id, task_title_template, priority, status, acceptance_mode, concurrency_policy
      ) VALUES ('auto_cancel', 'Cancel Auto', 'agent_pi-cancel', 'Cancel', 3, 'active', 'auto', 'skip')`,
    ).run();
    db.close();

    const promise = dispatchAutopilotRun({
      taskRunId: 'run_cancel',
      taskId: 'task_cancel',
      autopilotId: 'auto_cancel',
      agentSlug: 'pi-cancel',
      prompt: 'Long running',
      source: 'manual',
    });

    await vi.waitFor(() => {
      expect(mocks.runPiAgentQuery).toHaveBeenCalled();
    });
    expect(cancelAutopilotDispatch('run_cancel')).toBe(true);
    await expect(promise).rejects.toThrow(/cancelled/);

    await vi.waitFor(() => {
      expect(getRun('run_cancel')?.status).toBe('cancelled');
    });
  });
});
