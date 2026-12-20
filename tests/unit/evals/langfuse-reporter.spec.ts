/**
 * Tests for evals/langfuse/lib/reporter.mjs — EvalReporter class
 *
 * Covers:
 * - formatConsole(): ANSI formatting, PASS/FAIL/SKIP/ERROR statuses, summary stats
 * - formatMarkdown(): Markdown table, failure details, summary block
 * - writeReport(): File creation (latest.md + timestamped file)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// We test the .mjs module via dynamic import since it's ESM
let EvalReporter: any;

beforeEach(async () => {
  const mod = await import('../../../evals/langfuse/lib/reporter.mjs');
  EvalReporter = mod.EvalReporter;
});

// --------------- Test Data Fixtures ---------------

function makePassedResult(overrides: Record<string, any> = {}) {
  return {
    scenario: { id: 'simple-greeting', name: 'Simple Greeting', category: 'simple-question' },
    status: 'passed',
    queryResult: { traceId: 'trace-abc', costUsd: 0.003, durationMs: 1200 },
    verification: {
      passed: true,
      checks: [
        { name: 'has_root_agent_span', passed: true, expected: 'x', actual: 'y' },
      ],
      traceUrl: 'https://us.cloud.langfuse.com/trace/trace-abc',
    },
    scores: [{ name: 'eval-structural-pass', value: 1, dataType: 'BOOLEAN' }],
    error: null,
    ...overrides,
  };
}

function makeFailedResult(overrides: Record<string, any> = {}) {
  return {
    scenario: { id: 'file-read', name: 'File Read', category: 'file-operations' },
    status: 'failed',
    queryResult: { traceId: 'trace-def', costUsd: 0.008, durationMs: 3400 },
    verification: {
      passed: false,
      checks: [
        { name: 'tool_span_count', passed: false, expected: '1-2', actual: '0' },
        { name: 'eval-tool-accuracy', passed: false, expected: 'tools called correctly', actual: 'no tools' },
        { name: 'has_root_agent_span', passed: true, expected: 'x', actual: 'y' },
      ],
      traceUrl: 'https://us.cloud.langfuse.com/trace/trace-def',
    },
    scores: [{ name: 'eval-structural-pass', value: 0, dataType: 'BOOLEAN' }],
    error: null,
    ...overrides,
  };
}

function makeSkippedResult(overrides: Record<string, any> = {}) {
  return {
    scenario: { id: 'multi-file', name: 'Multi File Read', category: 'multi-tool' },
    status: 'skipped',
    queryResult: null,
    verification: null,
    scores: null,
    error: 'Trace not found after 60s',
    ...overrides,
  };
}

function makeErrorResult(overrides: Record<string, any> = {}) {
  return {
    scenario: { id: 'broken-scenario', name: 'Broken Scenario', category: 'error-cases' },
    status: 'error',
    queryResult: null,
    verification: null,
    scores: null,
    error: 'Process stdin is not writable (process may be dead)',
    ...overrides,
  };
}

// --------------- formatConsole ---------------

describe('EvalReporter', () => {
  describe('formatConsole', () => {
    it('should be a function that accepts results array', () => {
      const reporter = new EvalReporter();
      expect(typeof reporter.formatConsole).toBe('function');
    });

    it('should include report header with date', () => {
      const reporter = new EvalReporter();
      const output = reporter.formatConsole([makePassedResult()]);
      expect(output).toContain('Langfuse Eval Report');
      expect(output).toContain('Date:');
    });

    it('should show PASS for passed results', () => {
      const reporter = new EvalReporter();
      const output = reporter.formatConsole([makePassedResult()]);
      expect(output).toContain('PASS');
      expect(output).toContain('simple-greeting');
    });

    it('should show FAIL for failed results with failure details', () => {
      const reporter = new EvalReporter();
      const output = reporter.formatConsole([makeFailedResult()]);
      expect(output).toContain('FAIL');
      expect(output).toContain('file-read');
      // Should show which checks failed
      expect(output).toContain('tool_span_count');
      expect(output).toContain('expected 1-2, got 0');
    });

    it('should show SKIP for skipped results with reason', () => {
      const reporter = new EvalReporter();
      const output = reporter.formatConsole([makeSkippedResult()]);
      expect(output).toContain('SKIP');
      expect(output).toContain('multi-file');
      expect(output).toContain('Trace not found after 60s');
    });

    it('should show ERROR for error results', () => {
      const reporter = new EvalReporter();
      const output = reporter.formatConsole([makeErrorResult()]);
      // Should show some form of error/fail indicator
      expect(output).toMatch(/ERROR|FAIL/);
      expect(output).toContain('broken-scenario');
    });

    it('should include summary section with counts', () => {
      const reporter = new EvalReporter();
      const results = [makePassedResult(), makePassedResult({
        scenario: { id: 'factual', name: 'Factual', category: 'simple-question' },
        queryResult: { traceId: 'trace-xyz', costUsd: 0.005, durationMs: 2100 },
      }), makeFailedResult(), makeSkippedResult()];
      const output = reporter.formatConsole(results);

      expect(output).toContain('Summary');
      expect(output).toContain('Total:');
      // Should show "4" total
      expect(output).toMatch(/Total:\s+4/);
      // Should show passed count
      expect(output).toMatch(/Passed:\s+2/);
      // Should show failed count
      expect(output).toMatch(/Failed:\s+1/);
    });

    it('should include total cost in summary', () => {
      const reporter = new EvalReporter();
      const results = [
        makePassedResult({ queryResult: { traceId: 'a', costUsd: 0.003, durationMs: 1000 } }),
        makePassedResult({
          scenario: { id: 'b', name: 'B', category: 'c' },
          queryResult: { traceId: 'b', costUsd: 0.005, durationMs: 2000 },
        }),
      ];
      const output = reporter.formatConsole(results);
      // Total cost should be $0.008
      expect(output).toContain('$0.008');
    });

    it('should include duration info per result', () => {
      const reporter = new EvalReporter();
      const output = reporter.formatConsole([makePassedResult()]);
      // 1200ms => 1.2s
      expect(output).toContain('1.2s');
    });

    it('should include trace URL for results that have it', () => {
      const reporter = new EvalReporter();
      const output = reporter.formatConsole([makePassedResult()]);
      expect(output).toContain('https://us.cloud.langfuse.com/trace/trace-abc');
    });

    it('should handle empty results array', () => {
      const reporter = new EvalReporter();
      const output = reporter.formatConsole([]);
      expect(output).toContain('Langfuse Eval Report');
      expect(output).toMatch(/Total:\s+0/);
    });

    it('should include pass rate percentage in summary', () => {
      const reporter = new EvalReporter();
      const results = [
        makePassedResult(),
        makePassedResult({
          scenario: { id: 'b', name: 'B', category: 'c' },
          queryResult: { traceId: 'b', costUsd: 0.001, durationMs: 500 },
        }),
        makeFailedResult(),
      ];
      const output = reporter.formatConsole(results);
      // 2/3 passed => 66.7%
      expect(output).toContain('66.7%');
    });

    it('should include average latency in summary', () => {
      const reporter = new EvalReporter();
      const results = [
        makePassedResult({ queryResult: { traceId: 'a', costUsd: 0, durationMs: 1000 } }),
        makePassedResult({
          scenario: { id: 'b', name: 'B', category: 'c' },
          queryResult: { traceId: 'b', costUsd: 0, durationMs: 3000 },
        }),
      ];
      const output = reporter.formatConsole(results);
      // avg = 2000ms = 2.0s
      expect(output).toContain('2.0s/scenario');
    });
  });

  // --------------- formatMarkdown ---------------

  describe('formatMarkdown', () => {
    it('should be a function that accepts results array', () => {
      const reporter = new EvalReporter();
      expect(typeof reporter.formatMarkdown).toBe('function');
    });

    it('should return valid markdown with header', () => {
      const reporter = new EvalReporter();
      const md = reporter.formatMarkdown([makePassedResult()]);
      expect(md).toContain('# Langfuse Eval Report');
      expect(md).toContain('**Date:**');
    });

    it('should include results table with correct columns', () => {
      const reporter = new EvalReporter();
      const md = reporter.formatMarkdown([makePassedResult()]);
      expect(md).toContain('| Status |');
      expect(md).toContain('| Scenario |');
      expect(md).toContain('| Duration |');
      expect(md).toContain('| Cost |');
    });

    it('should show PASS checkmark for passed scenarios', () => {
      const reporter = new EvalReporter();
      const md = reporter.formatMarkdown([makePassedResult()]);
      expect(md).toContain('PASS');
      expect(md).toContain('simple-greeting');
    });

    it('should show FAIL for failed scenarios', () => {
      const reporter = new EvalReporter();
      const md = reporter.formatMarkdown([makeFailedResult()]);
      expect(md).toContain('FAIL');
      expect(md).toContain('file-read');
    });

    it('should have a Failures section for failed results', () => {
      const reporter = new EvalReporter();
      const md = reporter.formatMarkdown([makePassedResult(), makeFailedResult()]);
      expect(md).toContain('### Failures');
      expect(md).toContain('file-read');
      expect(md).toContain('tool_span_count');
    });

    it('should not include Failures section when all pass', () => {
      const reporter = new EvalReporter();
      const md = reporter.formatMarkdown([makePassedResult()]);
      expect(md).not.toContain('### Failures');
    });

    it('should include trace link in markdown format', () => {
      const reporter = new EvalReporter();
      const md = reporter.formatMarkdown([makePassedResult()]);
      expect(md).toContain('[view]');
      expect(md).toContain('https://us.cloud.langfuse.com/trace/trace-abc');
    });

    it('should include Summary section with pass rate and cost', () => {
      const reporter = new EvalReporter();
      const results = [makePassedResult(), makeFailedResult()];
      const md = reporter.formatMarkdown(results);
      expect(md).toContain('## Summary');
      expect(md).toContain('Pass rate:');
      expect(md).toContain('Total cost:');
      expect(md).toContain('Total duration:');
    });

    it('should include scenario count summary line', () => {
      const reporter = new EvalReporter();
      const results = [makePassedResult(), makeFailedResult(), makeSkippedResult()];
      const md = reporter.formatMarkdown(results);
      expect(md).toContain('3 total');
      expect(md).toContain('1 passed');
      expect(md).toContain('1 failed');
      expect(md).toContain('1 skipped');
    });
  });

  // --------------- writeReport ---------------

  describe('writeReport', () => {
    it('should be a function that accepts results and reportsDir', () => {
      const reporter = new EvalReporter();
      expect(typeof reporter.writeReport).toBe('function');
    });

    it('should create latest.md in the reports directory', async () => {
      // Mock fs
      const mockMkdir = vi.fn().mockResolvedValue(undefined);
      const mockWriteFile = vi.fn().mockResolvedValue(undefined);

      const mod = await import('../../../evals/langfuse/lib/reporter.mjs');
      const reporter = new mod.EvalReporter({ _deps: { mkdir: mockMkdir, writeFile: mockWriteFile } });

      await reporter.writeReport([makePassedResult()], '/tmp/reports');

      // Should have written latest.md
      const latestCall = mockWriteFile.mock.calls.find(
        (call: any[]) => call[0].endsWith('latest.md'),
      );
      expect(latestCall).toBeTruthy();
      expect(latestCall![0]).toBe('/tmp/reports/latest.md');
    });

    it('should create a timestamped report file', async () => {
      const mockMkdir = vi.fn().mockResolvedValue(undefined);
      const mockWriteFile = vi.fn().mockResolvedValue(undefined);

      const mod = await import('../../../evals/langfuse/lib/reporter.mjs');
      const reporter = new mod.EvalReporter({ _deps: { mkdir: mockMkdir, writeFile: mockWriteFile } });

      await reporter.writeReport([makePassedResult()], '/tmp/reports');

      // Should have written a timestamped file
      const timestampedCall = mockWriteFile.mock.calls.find(
        (call: any[]) => !call[0].endsWith('latest.md'),
      );
      expect(timestampedCall).toBeTruthy();
      // Should match ISO-ish date pattern
      expect(timestampedCall![0]).toMatch(/\d{4}-\d{2}-\d{2}/);
      expect(timestampedCall![0]).toMatch(/\.md$/);
    });

    it('should ensure the reports directory exists', async () => {
      const mockMkdir = vi.fn().mockResolvedValue(undefined);
      const mockWriteFile = vi.fn().mockResolvedValue(undefined);

      const mod = await import('../../../evals/langfuse/lib/reporter.mjs');
      const reporter = new mod.EvalReporter({ _deps: { mkdir: mockMkdir, writeFile: mockWriteFile } });

      await reporter.writeReport([makePassedResult()], '/tmp/reports');

      expect(mockMkdir).toHaveBeenCalledWith('/tmp/reports', { recursive: true });
    });

    it('should write markdown content (not console output) to files', async () => {
      const mockMkdir = vi.fn().mockResolvedValue(undefined);
      const mockWriteFile = vi.fn().mockResolvedValue(undefined);

      const mod = await import('../../../evals/langfuse/lib/reporter.mjs');
      const reporter = new mod.EvalReporter({ _deps: { mkdir: mockMkdir, writeFile: mockWriteFile } });

      await reporter.writeReport([makePassedResult()], '/tmp/reports');

      // Content should be markdown (starts with #), not console ANSI output
      const content = mockWriteFile.mock.calls[0][1];
      expect(content).toContain('# Langfuse Eval Report');
    });
  });
});
