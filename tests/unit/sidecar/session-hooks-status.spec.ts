/**
 * Session Hooks Status — Regression Tests (Pre-mortem T1, T4)
 *
 * Verifies that the session hooks use the CANONICAL task-status vocabulary
 * (todo / queued / in_progress / done / blocked — migrations 0034 + 0057) and
 * never the legacy values ('completed', 'failed', 'paused', 'executing').
 *
 * The filtering mechanism has since been REFACTORED from a negative exclusion
 * (status NOT IN ('done','blocked')) to a positive allowlist constant:
 *
 *   TASK_ACTIONABLE_STATUS_SQL = `${TASK_STATUS_SQL_CASE} IN ('todo', 'queued', 'in_progress')`
 *
 * T1: session-briefing-hook builds its today + overdue lists through that
 *     allowlist constant.
 * T4: para-snapshot getTaskSummary() routes all three of its queries through
 *     the same allowlist constant.
 *
 * (T2 — session-closer-hook — was removed together with the hook itself in
 * e081fc77, the fresh-start session-log machinery removal.)
 *
 * These tests assert on SQL string content because the hooks run standalone
 * (stdin/stdout shell hooks that can't be easily integration-tested).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const SIDECAR_DIR = join(__dirname, '../../../src-tauri/sidecar');

const ALLOWLIST_DEFINITION = "IN ('todo', 'queued', 'in_progress')";
const LEGACY_STATUS_LITERALS = ["'completed'", "'failed'", "'paused'", "'executing'"];

/** Lines that look like SQL filter clauses (skips comments). */
function sqlFilterLines(source: string): string[] {
  return source.split('\n').filter((line) => {
    const trimmed = line.trim();
    return (
      (trimmed.includes('WHERE') || trimmed.includes('AND ') || trimmed.includes('status')) &&
      !trimmed.startsWith('//') &&
      !trimmed.startsWith('*')
    );
  });
}

// =============================================================================
// T1: session-briefing-hook — today + overdue via the actionable allowlist
// =============================================================================

describe('T1: session-briefing-hook — status filter correctness', () => {
  const source = readFileSync(join(SIDECAR_DIR, 'hooks/session-briefing-hook.mjs'), 'utf-8');

  it('defines the canonical actionable-status allowlist', () => {
    expect(source).toContain(
      `TASK_ACTIONABLE_STATUS_SQL = \`\${TASK_STATUS_SQL_CASE} ${ALLOWLIST_DEFINITION}\``,
    );
  });

  it('routes both the today and overdue queries through the allowlist (>= 2 usages)', () => {
    const usages = source.match(/\$\{TASK_ACTIONABLE_STATUS_SQL\}/g);
    expect(usages).not.toBeNull();
    expect(usages!.length).toBeGreaterThanOrEqual(2);
  });

  it('does NOT reference legacy status literals in SQL filter clauses', () => {
    const sqlBlock = sqlFilterLines(source).join('\n');
    for (const legacy of LEGACY_STATUS_LITERALS) {
      expect(sqlBlock, `legacy status ${legacy} must not appear in briefing SQL`).not.toContain(
        `status = ${legacy}`,
      );
      expect(sqlBlock).not.toContain(`'completed', 'failed'`);
    }
  });
});

// =============================================================================
// T4: para-snapshot getTaskSummary — triple query via the actionable allowlist
// =============================================================================

describe('T4: para-snapshot — getTaskSummary triple query', () => {
  const source = readFileSync(join(SIDECAR_DIR, 'hooks/context/para-snapshot.mjs'), 'utf-8');

  it('defines the canonical actionable-status allowlist', () => {
    expect(source).toContain(
      `TASK_ACTIONABLE_STATUS_SQL = \`\${TASK_STATUS_SQL_CASE} ${ALLOWLIST_DEFINITION}\``,
    );
  });

  it('routes all three summary queries through the allowlist (exactly 3 usages)', () => {
    // getTaskSummary() has 3 SQL clauses that must all restrict to actionable
    // statuses: (1) total_open/overdue counts, (2) overdue list, (3) today list.
    const usages = source.match(/\$\{TASK_ACTIONABLE_STATUS_SQL\}/g);
    expect(usages).not.toBeNull();
    expect(usages!.length).toBe(3);
  });

  it('first query counts total open tasks', () => {
    expect(source).toContain('COUNT(*) as total_open');
  });

  it('does NOT reference legacy status literals in SQL filter clauses', () => {
    const sqlBlock = sqlFilterLines(source).join('\n');
    for (const legacy of LEGACY_STATUS_LITERALS) {
      expect(sqlBlock, `legacy status ${legacy} must not appear in snapshot SQL`).not.toContain(
        `status = ${legacy}`,
      );
    }
  });
});
