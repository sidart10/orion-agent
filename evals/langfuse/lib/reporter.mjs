/**
 * EvalReporter — formats eval results as console output and markdown.
 *
 * Produces:
 * - Colored console output (PASS/FAIL/SKIP with ANSI colors when TTY)
 * - Markdown reports for saving to disk
 * - Writes both latest.md and timestamped files to the reports directory
 */

import { mkdir as _defaultMkdir, writeFile as _defaultWriteFile } from 'fs/promises';
import { join } from 'path';

// ANSI color codes (only applied when stdout is a TTY)
const isTTY = process.stdout?.isTTY ?? false;
const GREEN = isTTY ? '\x1b[32m' : '';
const RED = isTTY ? '\x1b[31m' : '';
const YELLOW = isTTY ? '\x1b[33m' : '';
const DIM = isTTY ? '\x1b[2m' : '';
const BOLD = isTTY ? '\x1b[1m' : '';
const RESET = isTTY ? '\x1b[0m' : '';

export class EvalReporter {
  /**
   * @param {Object} [options]
   * @param {Object} [options._deps] - Dependency injection for testing
   * @param {Function} [options._deps.mkdir] - fs.promises.mkdir replacement
   * @param {Function} [options._deps.writeFile] - fs.promises.writeFile replacement
   */
  constructor(options = {}) {
    const deps = options._deps || {};
    this._mkdir = deps.mkdir || _defaultMkdir;
    this._writeFile = deps.writeFile || _defaultWriteFile;
  }

  /**
   * Format results as colored console output.
   * @param {Array} results - Array of scenario result objects
   * @returns {string}
   */
  formatConsole(results) {
    const now = new Date().toISOString();
    const lines = [];

    // Header
    lines.push('');
    lines.push(`${BOLD}${'='.repeat(55)}${RESET}`);
    lines.push(`${BOLD}  Langfuse Eval Report${RESET}`);
    lines.push(`  Date: ${now}`);
    lines.push(`${BOLD}${'='.repeat(55)}${RESET}`);
    lines.push('');

    // Individual results
    for (const result of results) {
      const { scenario, status, queryResult, verification, error } = result;
      const statusLabel = this._consoleStatusLabel(status);
      const duration = queryResult?.durationMs
        ? `${(queryResult.durationMs / 1000).toFixed(1)}s`
        : '\u2014';
      const cost = queryResult?.costUsd != null
        ? `$${queryResult.costUsd.toFixed(3)}`
        : '\u2014';
      const traceUrl = verification?.traceUrl || '';

      const idPadded = (scenario.id || '').padEnd(30);
      lines.push(`  ${statusLabel}  ${idPadded} ${duration.padStart(6)}   ${cost.padStart(7)}   ${traceUrl}`);

      // Show failure details
      if (status === 'failed' && verification?.checks) {
        const failedChecks = verification.checks.filter(c => !c.passed);
        for (const check of failedChecks) {
          lines.push(`${DIM}        \u2717 ${check.name}: expected ${check.expected}, got ${check.actual}${RESET}`);
        }
      }

      // Show judge scores
      if (result.judgeScores?.length > 0) {
        const judgeResults = result.judgeScores.filter(j => !j.error);
        const judgeFails = judgeResults.filter(j =>
          j.value === 0 || j.result?.toLowerCase() === 'fail' ||
          j.result?.toLowerCase() === 'wrong_tool' || j.result?.toLowerCase() === 'unnecessary_tool' ||
          j.result?.toLowerCase() === 'wrong_delegate' || j.result?.toLowerCase() === 'wrong_direct' ||
          j.result?.toLowerCase() === 'wrong_category' || j.result?.toLowerCase() === 'wrong_entity_type',
        );
        if (judgeFails.length > 0) {
          for (const jf of judgeFails) {
            lines.push(`${DIM}        \u2696 ${jf.scoreName}: ${jf.result}${RESET}`);
          }
        }
      }

      // Show skip/error reason
      if ((status === 'skipped' || status === 'error') && error) {
        const icon = status === 'skipped' ? '\u26A0' : '\u2717';
        lines.push(`${DIM}        ${icon} ${error}${RESET}`);
      }
    }

    // Summary
    const summary = this._computeSummary(results);
    lines.push('');
    lines.push(`${'─'.repeat(55)}`);
    lines.push(`${BOLD}  Summary${RESET}`);
    lines.push(`${'─'.repeat(55)}`);
    lines.push(`  Total:       ${summary.total} scenarios`);
    lines.push(`  Passed:      ${summary.passed} (${summary.passRate})`);
    lines.push(`  Failed:      ${summary.failed}`);
    lines.push(`  Skipped:     ${summary.skipped}`);
    lines.push(`  Cost:        $${summary.totalCost.toFixed(3)}`);
    lines.push(`  Duration:    ${summary.totalDuration}`);
    lines.push(`  Avg latency: ${summary.avgLatency}`);

    // Judge summary
    if (summary.judgeStats) {
      lines.push('');
      lines.push(`${BOLD}  Judge Scores${RESET}`);
      for (const [name, stats] of Object.entries(summary.judgeStats)) {
        const passRate = stats.total > 0
          ? `${((stats.passed / stats.total) * 100).toFixed(0)}%`
          : 'n/a';
        lines.push(`  ${name.padEnd(35)} ${stats.passed}/${stats.total} (${passRate})`);
      }
    }

    lines.push(`${BOLD}${'='.repeat(55)}${RESET}`);
    lines.push('');

    return lines.join('\n');
  }

  /**
   * Format results as markdown.
   * @param {Array} results - Array of scenario result objects
   * @returns {string}
   */
  formatMarkdown(results) {
    const now = new Date().toISOString();
    const summary = this._computeSummary(results);
    const lines = [];

    // Header
    lines.push('# Langfuse Eval Report');
    lines.push('');
    lines.push(`**Date:** ${now}`);
    lines.push(`**Scenarios:** ${summary.total} total | ${summary.passed} passed | ${summary.failed} failed | ${summary.skipped} skipped`);
    lines.push('');

    // Results table
    lines.push('## Results');
    lines.push('');
    lines.push('| Status | Scenario | Duration | Cost | Trace |');
    lines.push('|--------|----------|----------|------|-------|');

    for (const result of results) {
      const { scenario, status, queryResult, verification } = result;
      const statusEmoji = this._markdownStatusEmoji(status);
      const duration = queryResult?.durationMs
        ? `${(queryResult.durationMs / 1000).toFixed(1)}s`
        : '\u2014';
      const cost = queryResult?.costUsd != null
        ? `$${queryResult.costUsd.toFixed(3)}`
        : '\u2014';
      const traceLink = verification?.traceUrl
        ? `[view](${verification.traceUrl})`
        : '\u2014';

      lines.push(`| ${statusEmoji} | ${scenario.id} | ${duration} | ${cost} | ${traceLink} |`);
    }

    // Failures section
    const failures = results.filter(r => r.status === 'failed');
    if (failures.length > 0) {
      lines.push('');
      lines.push('### Failures');
      lines.push('');

      for (const result of failures) {
        lines.push(`#### ${result.scenario.id}`);
        if (result.verification?.checks) {
          const failedChecks = result.verification.checks.filter(c => !c.passed);
          for (const check of failedChecks) {
            lines.push(`- \u2717 ${check.name}: expected ${check.expected}, got ${check.actual}`);
          }
        }
        if (result.error) {
          lines.push(`- \u26A0 ${result.error}`);
        }
        lines.push('');
      }
    }

    // Errors section
    const errors = results.filter(r => r.status === 'error');
    if (errors.length > 0) {
      lines.push('');
      lines.push('### Errors');
      lines.push('');

      for (const result of errors) {
        lines.push(`#### ${result.scenario.id}`);
        lines.push(`- ${result.error || 'Unknown error'}`);
        lines.push('');
      }
    }

    // Judge scores section
    if (summary.judgeStats) {
      lines.push('## Judge Scores');
      lines.push('');
      lines.push('| Judge | Passed | Total | Rate |');
      lines.push('|-------|--------|-------|------|');
      for (const [name, stats] of Object.entries(summary.judgeStats)) {
        const rate = stats.total > 0
          ? `${((stats.passed / stats.total) * 100).toFixed(0)}%`
          : 'n/a';
        lines.push(`| ${name} | ${stats.passed} | ${stats.total} | ${rate} |`);
      }
      lines.push('');
    }

    // Summary
    lines.push('## Summary');
    lines.push(`- Pass rate: ${summary.passRate}`);
    lines.push(`- Total cost: $${summary.totalCost.toFixed(3)}`);
    lines.push(`- Total duration: ${summary.totalDuration}`);
    lines.push(`- Avg latency: ${summary.avgLatency}`);
    lines.push('');

    return lines.join('\n');
  }

  /**
   * Write markdown report to disk as both latest.md and a timestamped file.
   * @param {Array} results - Array of scenario result objects
   * @param {string} reportsDir - Directory to write reports to
   */
  async writeReport(results, reportsDir) {
    await this._mkdir(reportsDir, { recursive: true });

    const markdown = this.formatMarkdown(results);
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');

    const latestPath = join(reportsDir, 'latest.md');
    const timestampedPath = join(reportsDir, `${timestamp}.md`);

    await this._writeFile(latestPath, markdown, 'utf-8');
    await this._writeFile(timestampedPath, markdown, 'utf-8');
  }

  // ---------- Internal helpers ----------

  /**
   * Compute aggregate summary stats from results.
   * @param {Array} results
   * @returns {Object}
   */
  _computeSummary(results) {
    const total = results.length;
    const passed = results.filter(r => r.status === 'passed').length;
    const failed = results.filter(r => r.status === 'failed' || r.status === 'error').length;
    const skipped = results.filter(r => r.status === 'skipped').length;

    const totalCost = results.reduce((sum, r) => sum + (r.queryResult?.costUsd || 0), 0);

    const durationsMs = results
      .filter(r => r.queryResult?.durationMs)
      .map(r => r.queryResult.durationMs);

    const totalDurationMs = durationsMs.reduce((sum, d) => sum + d, 0);
    const avgDurationMs = durationsMs.length > 0 ? totalDurationMs / durationsMs.length : 0;

    const passRate = total > 0
      ? `${((passed / total) * 100).toFixed(1)}%`
      : '0.0%';

    // Judge score aggregation
    let judgeStats = null;
    const allJudgeScores = results.flatMap(r => r.judgeScores || []);
    if (allJudgeScores.length > 0) {
      judgeStats = {};
      for (const js of allJudgeScores) {
        if (js.error) continue;
        if (!judgeStats[js.scoreName]) {
          judgeStats[js.scoreName] = { total: 0, passed: 0 };
        }
        judgeStats[js.scoreName].total++;
        // "passed" = binary 1 or categorical result that isn't a failure
        const isPass = js.value === 1
          || js.result?.toLowerCase() === 'pass'
          || js.result?.toLowerCase() === 'correct'
          || js.result?.toLowerCase() === 'correct_delegate'
          || js.result?.toLowerCase() === 'correct_direct'
          || js.result?.toLowerCase() === 'not_applicable';
        if (isPass) judgeStats[js.scoreName].passed++;
      }
    }

    return {
      total,
      passed,
      failed,
      skipped,
      totalCost,
      totalDuration: `${(totalDurationMs / 1000).toFixed(1)}s`,
      avgLatency: `${(avgDurationMs / 1000).toFixed(1)}s/scenario`,
      passRate,
      judgeStats,
    };
  }

  /**
   * Get colored status label for console output.
   * @param {string} status
   * @returns {string}
   */
  _consoleStatusLabel(status) {
    switch (status) {
      case 'passed': return `${GREEN}PASS${RESET}`;
      case 'failed': return `${RED}FAIL${RESET}`;
      case 'skipped': return `${YELLOW}SKIP${RESET}`;
      case 'error': return `${RED}ERROR${RESET}`;
      default: return `${DIM}????${RESET}`;
    }
  }

  /**
   * Get emoji status for markdown output.
   * @param {string} status
   * @returns {string}
   */
  _markdownStatusEmoji(status) {
    switch (status) {
      case 'passed': return '\u2705 PASS';
      case 'failed': return '\u274C FAIL';
      case 'skipped': return '\u26A0\uFE0F SKIP';
      case 'error': return '\u274C ERROR';
      default: return '\u2753 ???';
    }
  }
}
