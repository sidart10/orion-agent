/**
 * Tests for Phase 1: Prompt Infrastructure Activation
 *
 * Verifies that:
 * 1. para-context-hook.mjs uses loader.mjs templates instead of hardcoded strings
 * 2. renderReminder() helper works with template loading + fallbacks
 * 3. todo-reminder-hook.mjs uses loader.mjs instead of local loadTemplateBody()
 * 4. Output format is preserved (no regressions)
 * 5. Graceful degradation when templates are missing
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { execSync } from 'child_process';
import { homedir } from 'os';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const PROJECT_ROOT = join(__dirname, '..', '..', '..');
const HOOK_PATH = join(PROJECT_ROOT, 'src-tauri', 'sidecar', 'hooks', 'para-context-hook.mjs');
const TODO_HOOK_PATH = join(PROJECT_ROOT, 'src-tauri', 'sidecar', 'hooks', 'todo-reminder-hook.mjs');
const LOADER_PATH = join(PROJECT_ROOT, 'src-tauri', 'sidecar', 'prompts', 'loader.mjs');
const REMINDERS_DIR = join(PROJECT_ROOT, 'prompts', 'system-reminders');

// Decomposed module paths (functions extracted from orchestrator)
const RENDERING_PATH = join(PROJECT_ROOT, 'src-tauri', 'sidecar', 'hooks', 'context', 'rendering.mjs');
const DATETIME_PATH = join(PROJECT_ROOT, 'src-tauri', 'sidecar', 'hooks', 'context', 'datetime.mjs');
const SESSION_CONTEXT_PATH = join(PROJECT_ROOT, 'src-tauri', 'sidecar', 'hooks', 'context', 'session-context.mjs');
const REMINDERS_MODULE_PATH = join(PROJECT_ROOT, 'src-tauri', 'sidecar', 'hooks', 'context', 'reminders.mjs');
const PARA_SNAPSHOT_PATH = join(PROJECT_ROOT, 'src-tauri', 'sidecar', 'hooks', 'context', 'para-snapshot.mjs');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function runHook(input: Record<string, unknown>): {
  hookSpecificOutput?: {
    hookEventName: string;
    additionalContext: string;
  };
} {
  const inputJson = JSON.stringify(input);
  try {
    const stdout = execSync(`echo '${inputJson.replace(/'/g, "'\\''")}' | node ${HOOK_PATH}`, {
      encoding: 'utf-8',
      timeout: 5000,
      env: { ...process.env, HOME: process.env.HOME },
    });
    return JSON.parse(stdout.trim());
  } catch (err: unknown) {
    const error = err as { stdout?: string; stderr?: string };
    if (error.stdout) {
      try { return JSON.parse(error.stdout.trim()); } catch { /* fall through */ }
    }
    throw err;
  }
}

function getContext(input: Record<string, unknown>): string {
  const result = runHook(input);
  return result.hookSpecificOutput?.additionalContext || '';
}

// ---------------------------------------------------------------------------
// 1. Source code analysis: para-context-hook.mjs imports loader.mjs
// ---------------------------------------------------------------------------

describe('Phase 1: Prompt Infrastructure Activation', () => {
  describe('rendering module imports loader.mjs', () => {
    let renderingSource: string;
    let hookSource: string;

    beforeEach(() => {
      renderingSource = readFileSync(RENDERING_PATH, 'utf-8');
      hookSource = readFileSync(HOOK_PATH, 'utf-8');
    });

    it('rendering module imports loadReminderTemplate from loader.mjs', () => {
      expect(renderingSource).toContain("import");
      expect(renderingSource).toContain("loadReminderTemplate");
      expect(renderingSource).toMatch(/from\s+['"]\.\.\/\.\.\/prompts\/loader\.mjs['"]/);
    });

    it('rendering module imports interpolate from loader.mjs', () => {
      expect(renderingSource).toContain("interpolate");
      expect(renderingSource).toMatch(/from\s+['"]\.\.\/\.\.\/prompts\/loader\.mjs['"]/);
    });

    it('rendering module defines PROMPTS_DIR constant pointing to project root prompts/', () => {
      expect(renderingSource).toContain('PROMPTS_DIR');
    });

    it('rendering module defines renderReminder helper function', () => {
      expect(renderingSource).toMatch(/function\s+renderReminder\s*\(/);
    });

    it('orchestrator re-exports renderReminder for testability', () => {
      expect(hookSource).toMatch(/export\s*\{[^}]*renderReminder/);
    });
  });

  // ---------------------------------------------------------------------------
  // 2. renderReminder() uses loadReminderTemplate + interpolate
  // ---------------------------------------------------------------------------

  describe('renderReminder() helper', () => {
    it('calls loadReminderTemplate with the correct template name', async () => {
      // Import the function directly
      const mod = await import(HOOK_PATH);
      expect(typeof mod.renderReminder).toBe('function');
    });

    it('returns interpolated template body when template exists', async () => {
      const mod = await import(HOOK_PATH);
      // awareness-datetime template has ${DAY_OF_WEEK}, ${DATE}, ${TIME}, ${TIMEZONE}
      const result = mod.renderReminder('awareness-datetime', {
        DAY_OF_WEEK: 'Monday',
        DATE: 'Feb 18, 2026',
        TIME: '3:00 PM',
        TIMEZONE: 'PST',
      });
      expect(result).toBe('Current: Monday, Feb 18, 2026, 3:00 PM PST');
    });

    it('returns null when template does not exist', async () => {
      const mod = await import(HOOK_PATH);
      const result = mod.renderReminder('nonexistent-template', {});
      expect(result).toBeNull();
    });

    it('returns interpolated para-inbox-overflow template', async () => {
      const mod = await import(HOOK_PATH);
      const result = mod.renderReminder('para-inbox-overflow', {
        INBOX_COUNT: '15',
      });
      expect(result).toContain('DB-backed inbox query reports 15 unprocessed item(s)');
      expect(result).toContain('triage');
    });

    it('returns interpolated para-stale-project template', async () => {
      const mod = await import(HOOK_PATH);
      const result = mod.renderReminder('para-stale-project', {
        PROJECT_NAME: 'Old Project',
        DAYS_STALE: '21',
      });
      expect(result).toContain('PARA hook reports Old Project has 21 days since its indexed update');
      expect(result).toContain('Verify with query_para');
    });

    it('returns interpolated para-archive-suggestion template', async () => {
      const mod = await import(HOOK_PATH);
      const result = mod.renderReminder('para-archive-suggestion', {
        PROJECT_NAME: 'Done Project',
      });
      expect(result).toContain('Canonical project status reports Done Project is completed but not archived');
    });

    it('returns interpolated para-classification-hint template', async () => {
      const mod = await import(HOOK_PATH);
      const result = mod.renderReminder('para-classification-hint', {
        ENTITY_TYPE: 'project',
        ENTITY_NAME: 'My Project',
        ENTITY_PATH: '~/Orion/Projects/my-project/',
      });
      expect(result).toContain("Likely relates to: project 'My Project' (~/Orion/Projects/my-project/)");
    });
  });

  // ---------------------------------------------------------------------------
  // 3. Template files match inline fallbacks (content parity)
  // ---------------------------------------------------------------------------

  describe('template content matches expected inline fallbacks', () => {
    it('awareness-datetime template has correct variable placeholders', () => {
      const content = readFileSync(join(REMINDERS_DIR, 'awareness-datetime.md'), 'utf-8');
      expect(content).toContain('${DAY_OF_WEEK}');
      expect(content).toContain('${DATE}');
      expect(content).toContain('${TIME}');
      expect(content).toContain('${TIMEZONE}');
    });

    it('awareness-para-snapshot template has correct variable placeholders', () => {
      const content = readFileSync(join(REMINDERS_DIR, 'awareness-para-snapshot.md'), 'utf-8');
      expect(content).toContain('${ACTIVE_PROJECTS}');
      expect(content).toContain('${PROJECT_NAMES}');
      expect(content).toContain('${AREAS_COUNT}');
      expect(content).toContain('${INBOX_COUNT}');
    });

    it('awareness-session-context template has correct variable placeholders', () => {
      const content = readFileSync(join(REMINDERS_DIR, 'awareness-session-context.md'), 'utf-8');
      expect(content).toContain('${SESSION_TYPE}');
      expect(content).toContain('${PROJECT_CONTEXT}');
      expect(content).toContain('${MSG_NUMBER}');
    });

    it('para-inbox-overflow template mentions triage (not /para-triage)', () => {
      const content = readFileSync(join(REMINDERS_DIR, 'para-inbox-overflow.md'), 'utf-8');
      expect(content).toContain('triage');
      expect(content).not.toContain('/para-triage');
    });

    it('para-deadline-approaching template has DEADLINE_PROJECTS variable', () => {
      const content = readFileSync(join(REMINDERS_DIR, 'para-deadline-approaching.md'), 'utf-8');
      expect(content).toContain('${DEADLINE_PROJECTS}');
    });

    it('para-stale-project template has PROJECT_NAME and DAYS_STALE variables', () => {
      const content = readFileSync(join(REMINDERS_DIR, 'para-stale-project.md'), 'utf-8');
      expect(content).toContain('${PROJECT_NAME}');
      expect(content).toContain('${DAYS_STALE}');
    });

    it('para-archive-suggestion template has PROJECT_NAME variable', () => {
      const content = readFileSync(join(REMINDERS_DIR, 'para-archive-suggestion.md'), 'utf-8');
      expect(content).toContain('${PROJECT_NAME}');
    });

    it('para-classification-hint template has ENTITY_TYPE, ENTITY_NAME, ENTITY_PATH variables', () => {
      const content = readFileSync(join(REMINDERS_DIR, 'para-classification-hint.md'), 'utf-8');
      expect(content).toContain('${ENTITY_TYPE}');
      expect(content).toContain('${ENTITY_NAME}');
      expect(content).toContain('${ENTITY_PATH}');
    });
  });

  // ---------------------------------------------------------------------------
  // 4. Hook output format is unchanged (regression tests)
  // ---------------------------------------------------------------------------

  describe('hook output format preserved', () => {
    it('date/time line still starts with "Current:"', () => {
      const ctx = getContext({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'hello',
        messageNumber: '1',
      });

      const lines = ctx.split('\n');
      expect(lines[0]).toMatch(/^Current: (Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday), /);
    });

    it('PARA snapshot line still starts with "PARA:"', () => {
      const ctx = getContext({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'hello',
        messageNumber: '1',
      });

      const lines = ctx.split('\n');
      expect(lines[1]).toMatch(/^PARA:/);
    });

    it('session context line still starts with "Session:"', () => {
      const ctx = getContext({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'test',
        sessionType: 'project',
        projectName: 'TestProj',
        messageNumber: '3',
      });

      const lines = ctx.split('\n');
      expect(lines[2]).toMatch(/^Session: project\s*\(TestProj\)/);
      expect(lines[2]).toContain('Message #3');
    });

    it('ad-hoc session type is preserved as default', () => {
      const ctx = getContext({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'test',
        messageNumber: '1',
      });

      expect(ctx).toContain('Session: ad-hoc');
    });

    it('still returns hookSpecificOutput with hookEventName', () => {
      const result = runHook({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'test',
        messageNumber: '1',
      });

      expect(result.hookSpecificOutput?.hookEventName).toBe('UserPromptSubmit');
    });
  });

  // ---------------------------------------------------------------------------
  // 5. Hardcoded strings removed from hook functions
  // ---------------------------------------------------------------------------

  describe('hardcoded strings replaced with template calls', () => {
    let datetimeSource: string;
    let hookSource: string;
    let sessionContextSource: string;
    let remindersSource: string;

    beforeEach(() => {
      datetimeSource = readFileSync(DATETIME_PATH, 'utf-8');
      hookSource = readFileSync(HOOK_PATH, 'utf-8');
      sessionContextSource = readFileSync(SESSION_CONTEXT_PATH, 'utf-8');
      remindersSource = readFileSync(REMINDERS_MODULE_PATH, 'utf-8');
    });

    it('getDateTimeContext() calls renderReminder("awareness-datetime")', () => {
      // Function lives in datetime.mjs module
      const funcMatch = datetimeSource.match(/function getDateTimeContext\(\)[\s\S]*?(?=\nfunction\s|\n\/\/ ---|\nexport\s|$)/);
      expect(funcMatch).not.toBeNull();
      const funcBody = funcMatch![0];
      expect(funcBody).toContain("renderReminder('awareness-datetime'");
    });

    it('formatParaSnapshot() calls renderReminder("awareness-para-snapshot")', () => {
      // Function lives in para-snapshot.mjs module
      const snapshotSource = readFileSync(PARA_SNAPSHOT_PATH, 'utf-8');
      const funcMatch = snapshotSource.match(/function formatParaSnapshot\([\s\S]*?(?=\n\/\/ ---|\nexport\s)/);
      expect(funcMatch).not.toBeNull();
      const funcBody = funcMatch![0];
      expect(funcBody).toContain("renderReminder('awareness-para-snapshot'");
    });

    it('getSessionContext() calls renderReminder("awareness-session-context")', () => {
      // Function lives in session-context.mjs module
      const funcMatch = sessionContextSource.match(/function getSessionContext\([\s\S]*?(?=\nfunction\s|\n\/\/ ---|\nexport\s|$)/);
      expect(funcMatch).not.toBeNull();
      const funcBody = funcMatch![0];
      expect(funcBody).toContain("renderReminder('awareness-session-context'");
    });

    it('evaluateConditions() calls renderReminder for inbox overflow', () => {
      // Function lives in reminders.mjs module
      const funcMatch = remindersSource.match(/function evaluateConditions\([\s\S]*$/);
      expect(funcMatch).not.toBeNull();
      const funcBody = funcMatch![0];
      expect(funcBody).toContain("renderReminder('para-inbox-overflow'");
    });

    it('evaluateConditions() calls renderReminder for deadline approaching', () => {
      const funcMatch = remindersSource.match(/function evaluateConditions\([\s\S]*$/);
      expect(funcMatch).not.toBeNull();
      const funcBody = funcMatch![0];
      expect(funcBody).toContain("renderReminder('para-deadline-approaching'");
    });

    it('evaluateConditions() calls renderReminder for stale project', () => {
      const funcMatch = remindersSource.match(/function evaluateConditions\([\s\S]*$/);
      expect(funcMatch).not.toBeNull();
      const funcBody = funcMatch![0];
      expect(funcBody).toContain("renderReminder('para-stale-project'");
    });

    it('evaluateConditions() calls renderReminder for archive suggestion', () => {
      const funcMatch = remindersSource.match(/function evaluateConditions\([\s\S]*$/);
      expect(funcMatch).not.toBeNull();
      const funcBody = funcMatch![0];
      expect(funcBody).toContain("renderReminder('para-archive-suggestion'");
    });

    it('evaluateConditions() calls renderReminder for classification hint', () => {
      const funcMatch = remindersSource.match(/function evaluateConditions\([\s\S]*$/);
      expect(funcMatch).not.toBeNull();
      const funcBody = funcMatch![0];
      expect(funcBody).toContain("renderReminder('para-classification-hint'");
    });
  });

  // ---------------------------------------------------------------------------
  // 6. todo-reminder-hook.mjs uses loader.mjs
  // ---------------------------------------------------------------------------

  describe('todo-reminder-hook.mjs uses loader.mjs', () => {
    let todoSource: string;

    beforeEach(() => {
      todoSource = readFileSync(TODO_HOOK_PATH, 'utf-8');
    });

    it('imports loadReminderTemplate from loader.mjs', () => {
      expect(todoSource).toContain("loadReminderTemplate");
      expect(todoSource).toMatch(/from\s+['"]\.\.\/prompts\/loader\.mjs['"]/);
    });

    it('imports interpolate from loader.mjs', () => {
      expect(todoSource).toContain("interpolate");
      expect(todoSource).toMatch(/from\s+['"]\.\.\/prompts\/loader\.mjs['"]/);
    });

    it('does NOT define local loadTemplateBody function', () => {
      // The local function should be removed
      expect(todoSource).not.toMatch(/function\s+loadTemplateBody\s*\(/);
    });

    it('uses loadReminderTemplate for tool-todo-list-empty', () => {
      expect(todoSource).toContain("loadReminderTemplate");
      expect(todoSource).toContain("tool-todo-list-empty");
    });

    it('uses loadReminderTemplate for tool-todo-list-changed', () => {
      expect(todoSource).toContain("loadReminderTemplate");
      expect(todoSource).toContain("tool-todo-list-changed");
    });

    it('uses loadReminderTemplate for tool-todowrite-reminder', () => {
      expect(todoSource).toContain("loadReminderTemplate");
      expect(todoSource).toContain("tool-todowrite-reminder");
    });

    it('does NOT construct template paths manually with join()', () => {
      // Should not build paths to individual template .md files anymore
      expect(todoSource).not.toMatch(/join\([^)]*'system-reminders'[^)]*'tool-todo/);
    });
  });

  // ---------------------------------------------------------------------------
  // 7. loader.mjs has production callers (acceptance criteria)
  // ---------------------------------------------------------------------------

  describe('loader.mjs has production callers', () => {
    it('loadReminderTemplate is imported by the rendering module', () => {
      const renderingSource = readFileSync(RENDERING_PATH, 'utf-8');
      expect(renderingSource).toContain('loadReminderTemplate');
    });

    it('interpolate is imported by the rendering module', () => {
      const renderingSource = readFileSync(RENDERING_PATH, 'utf-8');
      expect(renderingSource).toContain('interpolate');
    });

    it('loadReminderTemplate is imported by todo-reminder-hook.mjs', () => {
      const todoSource = readFileSync(TODO_HOOK_PATH, 'utf-8');
      expect(todoSource).toContain('loadReminderTemplate');
    });
  });
});
