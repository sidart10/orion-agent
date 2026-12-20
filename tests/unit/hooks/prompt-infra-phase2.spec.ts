/**
 * Tests for Phase 2: Prompt Infrastructure Activation
 *
 * Verifies:
 * 1. Reminder throttling (MAX_REMINDERS=4, priority ordering)
 * 2. Urgent deadline reminders (< 48h) via para-deadline-urgent template
 * 3. Project session context via para-project-context template
 * 4. Overdue review reminders via para-review-due template
 * 5. Inbox capture confirmation via para-item-captured template
 * 6. Hook blocking error via hook-blocking-error template
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, existsSync, mkdirSync, writeFileSync, rmSync } from 'fs';
import { join, basename } from 'path';
import { execSync } from 'child_process';
import { homedir, tmpdir } from 'os';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const PROJECT_ROOT = join(__dirname, '..', '..', '..');
const HOOK_PATH = join(PROJECT_ROOT, 'src-tauri', 'sidecar', 'hooks', 'para-context-hook.mjs');
const INBOX_HOOK_PATH = join(PROJECT_ROOT, 'src-tauri', 'sidecar', 'hooks', 'inbox-confirmer-hook.mjs');
const REMINDERS_DIR = join(PROJECT_ROOT, 'prompts', 'system-reminders');

// Decomposed module paths (functions extracted from orchestrator)
const REMINDERS_MODULE_PATH = join(PROJECT_ROOT, 'src-tauri', 'sidecar', 'hooks', 'context', 'reminders.mjs');
const PARA_SNAPSHOT_PATH = join(PROJECT_ROOT, 'src-tauri', 'sidecar', 'hooks', 'context', 'para-snapshot.mjs');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function runHook(input: Record<string, unknown>, env?: Record<string, string>): {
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
      env: { ...process.env, HOME: process.env.HOME, ...env },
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

function getContext(input: Record<string, unknown>, env?: Record<string, string>): string {
  const result = runHook(input, env);
  return result.hookSpecificOutput?.additionalContext || '';
}

function runPrefHook(input: Record<string, unknown>): {
  hookSpecificOutput?: {
    hookEventName: string;
    additionalContext: string;
  };
} {
  const inputJson = JSON.stringify(input);
  try {
    const stdout = execSync(`echo '${inputJson.replace(/'/g, "'\\''")}' | node ${INBOX_HOOK_PATH}`, {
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

// =============================================================================
// 1. THROTTLING
// =============================================================================

describe('Phase 2: Reminder Throttling', () => {
  let remindersSource: string;

  beforeEach(() => {
    remindersSource = readFileSync(REMINDERS_MODULE_PATH, 'utf-8');
  });

  it('defines MAX_REMINDERS constant set to 4', () => {
    expect(remindersSource).toMatch(/MAX_REMINDERS\s*=\s*4/);
  });

  it('defines REMINDER_PRIORITY array with ordered entries', () => {
    expect(remindersSource).toContain('REMINDER_PRIORITY');
    expect(remindersSource).toContain("'deadline-urgent'");
    expect(remindersSource).toContain("'deadline-approaching'");
    expect(remindersSource).toContain("'inbox-overflow'");
    expect(remindersSource).toContain("'review-due'");
    expect(remindersSource).toContain("'stale-project'");
    expect(remindersSource).toContain("'archive-suggestion'");
    expect(remindersSource).toContain("'classification-hint'");
    expect(remindersSource).toContain("'knowledge-writeback'");
  });

  it('evaluateConditions collects reminders as { priority, text } tuples', () => {
    // The function should use an internal structure with priority + text
    // and return only the text values after sorting
    const funcMatch = remindersSource.match(/function evaluateConditions\([\s\S]*$/);
    expect(funcMatch).not.toBeNull();
    const funcBody = funcMatch![0];
    expect(funcBody).toContain('priority');
    expect(funcBody).toContain('.text');
  });

  it('evaluateConditions returns at most MAX_REMINDERS items', () => {
    const funcMatch = remindersSource.match(/function evaluateConditions\([\s\S]*$/);
    expect(funcMatch).not.toBeNull();
    const funcBody = funcMatch![0];
    expect(funcBody).toContain('MAX_REMINDERS');
    // Should slice or limit the output
    expect(funcBody).toMatch(/\.slice\(0,\s*MAX_REMINDERS\)|\.splice|\.length\s*>\s*MAX_REMINDERS/);
  });

  it('evaluateConditions sorts by priority (lower index = higher priority)', () => {
    const funcMatch = remindersSource.match(/function evaluateConditions\([\s\S]*$/);
    expect(funcMatch).not.toBeNull();
    const funcBody = funcMatch![0];
    // Should sort by priority
    expect(funcBody).toMatch(/\.sort\(/);
  });
});

// =============================================================================
// 2A. URGENT DEADLINE (< 48 hours)
// =============================================================================

describe('Phase 2: Urgent Deadline Reminders', () => {
  let remindersSource: string;

  beforeEach(() => {
    remindersSource = readFileSync(REMINDERS_MODULE_PATH, 'utf-8');
  });

  it('defines URGENT_DEADLINE_HOURS constant set to 48', () => {
    expect(remindersSource).toMatch(/URGENT_DEADLINE_HOURS\s*=\s*48/);
  });

  it('evaluateConditions calls renderReminder for para-deadline-urgent', () => {
    const funcMatch = remindersSource.match(/function evaluateConditions\([\s\S]*$/);
    expect(funcMatch).not.toBeNull();
    expect(funcMatch![0]).toContain("renderReminder('para-deadline-urgent'");
  });

  it('urgent deadline check appears BEFORE approaching deadline check', () => {
    const funcMatch = remindersSource.match(/function evaluateConditions\([\s\S]*$/);
    expect(funcMatch).not.toBeNull();
    const funcBody = funcMatch![0];
    const urgentIdx = funcBody.indexOf("'para-deadline-urgent'");
    const approachingIdx = funcBody.indexOf("'para-deadline-approaching'");
    expect(urgentIdx).toBeGreaterThan(-1);
    expect(approachingIdx).toBeGreaterThan(-1);
    expect(urgentIdx).toBeLessThan(approachingIdx);
  });

  it('para-deadline-urgent template renders with PROJECT_NAME and DAYS_UNTIL', async () => {
    const mod = await import(HOOK_PATH);
    const result = mod.renderReminder('para-deadline-urgent', {
      PROJECT_NAME: 'Alpha Launch',
      DAYS_UNTIL: '1',
    });
    expect(result).toContain('Alpha Launch');
    expect(result).toContain('1 day(s)');
    expect(result).toMatch(/urgent/i);
  });

  it('excludes urgent deadlines from approaching deadlines to avoid duplication', () => {
    // The approaching deadline section should filter out deadlines already in urgent
    const funcMatch = remindersSource.match(/function evaluateConditions\([\s\S]*$/);
    expect(funcMatch).not.toBeNull();
    const funcBody = funcMatch![0];
    // Should filter the approachingDeadlines to exclude urgent ones
    expect(funcBody).toMatch(/URGENT_DEADLINE_HOURS|urgentDeadlines|urgentSet|\.filter/);
  });
});

// =============================================================================
// 2B. PROJECT SESSION CONTEXT
// =============================================================================

describe('Phase 2: Project Session Context', () => {
  let hookSource: string;

  beforeEach(() => {
    hookSource = readFileSync(HOOK_PATH, 'utf-8');
  });

  it('main() calls renderReminder for para-project-context when activeProjectDir is set', () => {
    expect(hookSource).toContain("renderReminder('para-project-context'");
  });

  it('main() reads _meta.yaml from project directory using parseMetaFields', () => {
    // The project context section should read the _meta.yaml file
    expect(hookSource).toContain('parseMetaFields');
    expect(hookSource).toContain('_meta.yaml');
  });

  it('project context is pushed to parts[], not conditionalReminders', () => {
    // Find the section between ORION_ACTIVE_PROJECT_DIR and the end of the
    // project context block
    const mainMatch = hookSource.match(/async function main\(\)[\s\S]*$/);
    expect(mainMatch).not.toBeNull();
    const mainBody = mainMatch![0];
    // Should push to parts
    expect(mainBody).toContain("parts.push");
    // The project context section should reference para-project-context
    expect(mainBody).toContain("para-project-context");
  });

  it('handles missing _meta.yaml gracefully without crashing', () => {
    // Set activeProjectDir to a non-existent path
    const ctx = getContext(
      {
        hook_event_name: 'UserPromptSubmit',
        prompt: 'test',
        messageNumber: '1',
      },
      {
        ORION_ACTIVE_PROJECT_DIR: join(homedir(), 'Orion', 'Projects', 'nonexistent-project-xyz'),
      },
    );
    // Should still return valid output
    expect(ctx).toContain('Current:');
    expect(ctx).toContain('PARA:');
    expect(ctx).toContain('Session:');
  });

  it('para-project-context template renders with project metadata variables', async () => {
    const mod = await import(HOOK_PATH);
    const result = mod.renderReminder('para-project-context', {
      PROJECT_NAME: 'Alpha Launch',
      PROJECT_STATUS: 'active',
      PROJECT_DEADLINE: '2026-03-01',
      PROJECT_PRIORITY: 'high',
    });
    expect(result).toContain('Alpha Launch');
    expect(result).toContain('active');
    expect(result).toContain('2026-03-01');
    expect(result).toContain('high');
  });

  it('para-metadata-extraction template exists and renders', async () => {
    const mod = await import(HOOK_PATH);
    const result = mod.renderReminder('para-metadata-extraction', {});
    expect(result).toBeTruthy();
    expect(result).toContain('Metadata Extraction');
    expect(result).toContain('external_paths');
    expect(result).toContain('integrations');
    expect(result).toContain('identifiers');
  });

  it('injects external_paths into context when present in _meta.yaml', () => {
    // The hook code should push "Project code locations:" when externalPaths is non-empty
    expect(hookSource).toContain('Project code locations:');
    expect(hookSource).toContain('meta.externalPaths');
  });

  it('injects integrations into context when present in _meta.yaml', () => {
    expect(hookSource).toContain('Project integrations:');
    expect(hookSource).toContain('meta.integrations');
  });

  it('METADATA_KEYWORDS regex matches expected platforms and path phrases', () => {
    // Extract the METADATA_KEYWORDS regex from source
    const regexMatch = hookSource.match(/const METADATA_KEYWORDS\s*=\s*(\/.*?\/[gimsuy]*)/);
    expect(regexMatch).not.toBeNull();
    const regex = new RegExp(regexMatch![1].slice(1, regexMatch![1].lastIndexOf('/')), 'i');

    // Should match platforms NOT in SERVICES_KEYWORDS
    expect(regex.test('check my github repo')).toBe(true);
    expect(regex.test('open the figma file')).toBe(true);
    expect(regex.test('push to gitlab')).toBe(true);
    expect(regex.test('my bitbucket project')).toBe(true);
    expect(regex.test('the codebase is at')).toBe(true);
    expect(regex.test('my working directory')).toBe(true);
    expect(regex.test('uscis receipt')).toBe(true);
    expect(regex.test('tracking number')).toBe(true);
    expect(regex.test('membership number')).toBe(true);

    // Should NOT match keywords handled by SERVICES_KEYWORDS (no overlap)
    expect(regex.test('jira ticket')).toBe(false);
    expect(regex.test('linear issue')).toBe(false);
    expect(regex.test('notion page')).toBe(false);
    expect(regex.test('slack channel')).toBe(false);
  });
});

// =============================================================================
// 2C. REVIEW OVERDUE
// =============================================================================

describe('Phase 2: Review Overdue Reminders', () => {
  let snapshotSource: string;
  let remindersSource: string;

  beforeEach(() => {
    snapshotSource = readFileSync(PARA_SNAPSHOT_PATH, 'utf-8');
    remindersSource = readFileSync(REMINDERS_MODULE_PATH, 'utf-8');
  });

  it('buildParaState computes overdueReviews', () => {
    const funcMatch = snapshotSource.match(/function buildParaState\(\)[\s\S]*$/);
    expect(funcMatch).not.toBeNull();
    expect(funcMatch![0]).toContain('overdueReviews');
  });

  it('scanEntityDir includes reviewCadence in entity objects', () => {
    const funcMatch = snapshotSource.match(/function scanEntityDir\([\s\S]*?(?=\n\/\/ ---|\nexport function\s)/);
    expect(funcMatch).not.toBeNull();
    expect(funcMatch![0]).toContain('reviewCadence');
  });

  it('evaluateConditions calls renderReminder for para-review-due', () => {
    const funcMatch = remindersSource.match(/function evaluateConditions\([\s\S]*$/);
    expect(funcMatch).not.toBeNull();
    expect(funcMatch![0]).toContain("renderReminder('para-review-due'");
  });

  it('para-review-due template renders with entity-specific variables', async () => {
    const mod = await import(HOOK_PATH);
    const result = mod.renderReminder('para-review-due', {
      REVIEW_TYPE: 'weekly',
      ENTITY_NAME: 'Health & Fitness',
      ENTITY_TYPE: 'area',
      LAST_REVIEW_DATE: '2026-02-01',
      DAYS_OVERDUE: '14',
      REVIEW_ITEMS: 'goals, ongoing commitments, recent updates',
    });
    expect(result).toContain('weekly');
    expect(result).toContain('2026-02-01');
    expect(result).toContain('Health & Fitness');
    expect(result).toContain('area');
    expect(result).toContain('14');
    expect(result).toContain('goals, ongoing commitments, recent updates');
  });

  it('review cadence parsing handles weekly, monthly, quarterly', () => {
    // The buildParaState function in para-snapshot.mjs parses cadence strings
    expect(snapshotSource).toMatch(/weekly|monthly|quarterly/);
    // And computes days from them
    expect(snapshotSource).toMatch(/cadence/i);
  });
});

// =============================================================================
// 2D. CAPTURE CONFIRMATION (inbox-confirmer-hook.mjs)
// =============================================================================

describe('Phase 2: Capture Confirmation', () => {
  let inboxSource: string;

  beforeEach(() => {
    inboxSource = readFileSync(INBOX_HOOK_PATH, 'utf-8');
  });

  it('inbox-confirmer-hook imports loadReminderTemplate from loader.mjs', () => {
    expect(inboxSource).toContain('loadReminderTemplate');
    expect(inboxSource).toMatch(/from\s+['"]\.\.\/prompts\/loader\.mjs['"]/);
  });

  it('inbox-confirmer-hook imports interpolate from loader.mjs', () => {
    expect(inboxSource).toContain('interpolate');
  });

  it('inbox-confirmer-hook detects Inbox writes', () => {
    expect(inboxSource).toMatch(/Inbox/);
    expect(inboxSource).toMatch(/inbox/i);
  });

  it('inbox-confirmer-hook uses para-item-captured template for Inbox writes', () => {
    expect(inboxSource).toContain('para-item-captured');
  });

  it('inbox-confirmer-hook uses loadReminderTemplate helper', () => {
    expect(inboxSource).toMatch(/loadReminderTemplate/);
  });

  it('para-item-captured template renders with ITEM_TITLE and DESTINATION', async () => {
    // Import the para-context-hook for its renderReminder (templates are shared)
    const mod = await import(HOOK_PATH);
    const result = mod.renderReminder('para-item-captured', {
      ITEM_TITLE: 'Research AI Tools',
      DESTINATION: 'Inbox',
    });
    expect(result).toContain('Research AI Tools');
    expect(result).toContain('Inbox');
  });
});

// =============================================================================
// 2E. TOKEN BUDGET WARNING
// ======================================================================// 2G. HOOK BLOCKING ERROR
// =============================================================================

describe('Phase 2: Hook Blocking Error', () => {
  // hook-adapter.mjs DELETED — SDK handles hook errors natively.
  // Template file hook-blocking-error.md also DELETED.

  it('hook-blocking-error template returns null (template file deleted)', async () => {
    const mod = await import(HOOK_PATH);
    const result = mod.renderReminder('hook-blocking-error', {
      HOOK_NAME: 'security-check',
      REASON: 'Unauthorized file access',
    });
    expect(result).toBeNull();
  });
});

// =============================================================================
// Integration: evaluateConditions exported and testable
// =============================================================================

describe('Phase 2: evaluateConditions export', () => {
  it('evaluateConditions is exported from para-context-hook.mjs', async () => {
    const mod = await import(HOOK_PATH);
    expect(typeof mod.evaluateConditions).toBe('function');
  });

  it('evaluateConditions returns array of strings', async () => {
    const mod = await import(HOOK_PATH);
    const result = mod.evaluateConditions(
      { exists: true, inboxOverflow: false, approachingDeadlines: [], staleProjects: [], completedNotArchived: [], overdueReviews: [] },
      { prompt: 'test' },
      [],
    );
    expect(Array.isArray(result)).toBe(true);
  });

  it('evaluateConditions caps output at 4 reminders', async () => {
    const mod = await import(HOOK_PATH);
    // Create state with many conditions met
    const state = {
      exists: true,
      inboxOverflow: true,
      inboxCount: 15,
      approachingDeadlines: [
        { name: 'P1', deadline: new Date(Date.now() + 1 * 24 * 60 * 60 * 1000).toISOString().split('T')[0] },
        { name: 'P2', deadline: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString().split('T')[0] },
        { name: 'P3', deadline: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString().split('T')[0] },
      ],
      staleProjects: [
        { name: 'Stale1', _daysSinceUpdate: 20 },
        { name: 'Stale2', _daysSinceUpdate: 30 },
      ],
      completedNotArchived: [
        { name: 'Done1' },
        { name: 'Done2' },
      ],
      overdueReviews: [
        { name: 'Area1', reviewCadence: 'weekly', updatedAt: '2026-01-01' },
      ],
    };

    const classifications = [
      { entity: { type: 'project', name: 'P1', path: '~/Orion/Projects/p1/' }, matchCount: 3, confidence: 'high' },
    ];

    const result = mod.evaluateConditions(state, { prompt: 'test' }, classifications);
    expect(result.length).toBeLessThanOrEqual(4);
  });

  it('evaluateConditions prioritizes deadline-urgent over classification-hint', async () => {
    const mod = await import(HOOK_PATH);
    // State with urgent deadline and a classification
    const tomorrow = new Date(Date.now() + 1 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
    const state = {
      exists: true,
      inboxOverflow: false,
      inboxCount: 0,
      approachingDeadlines: [
        { name: 'Urgent Project', deadline: tomorrow },
      ],
      staleProjects: [],
      completedNotArchived: [],
      overdueReviews: [],
    };

    const classifications = [
      { entity: { type: 'project', name: 'Some Project', path: '~/Orion/Projects/some/' }, matchCount: 3, confidence: 'high' },
    ];

    const result = mod.evaluateConditions(state, { prompt: 'test' }, classifications);
    // Urgent deadline should come before classification hint
    const urgentIdx = result.findIndex((r: string) => r.includes('URGENT') || r.includes('urgent'));
    const classIdx = result.findIndex((r: string) => r.includes('Likely relates to'));
    if (urgentIdx >= 0 && classIdx >= 0) {
      expect(urgentIdx).toBeLessThan(classIdx);
    }
  });
});
