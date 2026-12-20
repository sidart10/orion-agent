/**
 * Tests for evals/langfuse/run.mjs — CLI argument parsing, flow control, cost guard.
 *
 * These tests verify the runner's internal functions without spawning real processes.
 * The runner module exports internal helpers for testability.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

let runnerModule: any;

beforeEach(async () => {
  runnerModule = await import('../../../evals/langfuse/run.mjs');
});

// --------------- parseArgs ---------------

describe('parseArgs', () => {
  it('should be an exported function', () => {
    expect(typeof runnerModule.parseArgs).toBe('function');
  });

  it('should parse --category flag', () => {
    const args = runnerModule.parseArgs(['--category', 'simple-question']);
    expect(args.category).toBe('simple-question');
  });

  it('should parse --scenario flag', () => {
    const args = runnerModule.parseArgs(['--scenario', 'simple-greeting']);
    expect(args.scenario).toBe('simple-greeting');
  });

  it('should parse --dry-run flag', () => {
    const args = runnerModule.parseArgs(['--dry-run']);
    expect(args.dryRun).toBe(true);
  });

  it('should default dryRun to false', () => {
    const args = runnerModule.parseArgs([]);
    expect(args.dryRun).toBe(false);
  });

  it('should parse --max-total-cost flag', () => {
    const args = runnerModule.parseArgs(['--max-total-cost', '2.50']);
    expect(args.maxTotalCost).toBe(2.5);
  });

  it('should default maxTotalCost to 150', () => {
    const args = runnerModule.parseArgs([]);
    expect(args.maxTotalCost).toBe(150);
  });

  it('should parse --no-score flag', () => {
    const args = runnerModule.parseArgs(['--no-score']);
    expect(args.noScore).toBe(true);
  });

  it('should default noScore to false', () => {
    const args = runnerModule.parseArgs([]);
    expect(args.noScore).toBe(false);
  });

  it('should parse --no-verify flag', () => {
    const args = runnerModule.parseArgs(['--no-verify']);
    expect(args.noVerify).toBe(true);
  });

  it('should default noVerify to false', () => {
    const args = runnerModule.parseArgs([]);
    expect(args.noVerify).toBe(false);
  });

  it('should handle multiple flags together', () => {
    const args = runnerModule.parseArgs([
      '--category', 'file-operations',
      '--dry-run',
      '--no-score',
      '--max-total-cost', '1.00',
    ]);
    expect(args.category).toBe('file-operations');
    expect(args.dryRun).toBe(true);
    expect(args.noScore).toBe(true);
    expect(args.maxTotalCost).toBe(1.0);
  });
});

// --------------- filterScenarios ---------------

describe('filterScenarios', () => {
  const mockScenarios = [
    { id: 'simple-greeting', name: 'Simple Greeting', category: 'simple-question' },
    { id: 'factual-question', name: 'Factual Question', category: 'simple-question' },
    { id: 'file-read', name: 'File Read', category: 'file-operations' },
    { id: 'multi-tool-chain', name: 'Multi Tool Chain', category: 'multi-tool' },
  ];

  it('should be an exported function', () => {
    expect(typeof runnerModule.filterScenarios).toBe('function');
  });

  it('should return all scenarios when no filters specified', () => {
    const result = runnerModule.filterScenarios(mockScenarios, {});
    expect(result).toHaveLength(4);
  });

  it('should filter by category', () => {
    const result = runnerModule.filterScenarios(mockScenarios, { category: 'simple-question' });
    expect(result).toHaveLength(2);
    expect(result.every((s: any) => s.category === 'simple-question')).toBe(true);
  });

  it('should filter by scenario id', () => {
    const result = runnerModule.filterScenarios(mockScenarios, { scenario: 'file-read' });
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('file-read');
  });

  it('should return empty array for non-existent category', () => {
    const result = runnerModule.filterScenarios(mockScenarios, { category: 'does-not-exist' });
    expect(result).toHaveLength(0);
  });

  it('should return empty array for non-existent scenario id', () => {
    const result = runnerModule.filterScenarios(mockScenarios, { scenario: 'nope' });
    expect(result).toHaveLength(0);
  });
});

// --------------- validateEnv ---------------

describe('validateEnv', () => {
  it('should be an exported function', () => {
    expect(typeof runnerModule.validateEnv).toBe('function');
  });

  it('should return missing keys for empty env', () => {
    const result = runnerModule.validateEnv({});
    expect(result.missing).toContain('ANTHROPIC_API_KEY');
    expect(result.missing).toContain('LANGFUSE_PUBLIC_KEY');
    expect(result.missing).toContain('LANGFUSE_SECRET_KEY');
    expect(result.valid).toBe(false);
  });

  it('should return valid when all required keys present', () => {
    const result = runnerModule.validateEnv({
      ANTHROPIC_API_KEY: 'sk-ant-test',
      LANGFUSE_PUBLIC_KEY: 'pk-lf-test',
      LANGFUSE_SECRET_KEY: 'sk-lf-test',
    });
    expect(result.valid).toBe(true);
    expect(result.missing).toHaveLength(0);
  });

  it('should detect partial missing keys', () => {
    const result = runnerModule.validateEnv({
      ANTHROPIC_API_KEY: 'sk-ant-test',
    });
    expect(result.valid).toBe(false);
    expect(result.missing).toContain('LANGFUSE_PUBLIC_KEY');
    expect(result.missing).toContain('LANGFUSE_SECRET_KEY');
    expect(result.missing).not.toContain('ANTHROPIC_API_KEY');
  });
});

// --------------- resolveProjectDir ---------------

describe('resolveProjectDir', () => {
  it('should be an exported function', () => {
    expect(typeof runnerModule.resolveProjectDir).toBe('function');
  });

  it('should use env var if provided', () => {
    const result = runnerModule.resolveProjectDir({ CLAUDE_PROJECT_DIR: '/my/project' }, '/fallback');
    expect(result).toBe('/my/project');
  });

  it('should fall back to auto-detected path', () => {
    const result = runnerModule.resolveProjectDir({}, '/some/evals/langfuse');
    // Should walk up from scriptDir to find project root
    // /some/evals/langfuse -> /some (2 levels up)
    expect(result).toBe('/some');
  });
});

// --------------- formatDryRunOutput ---------------

describe('formatDryRunOutput', () => {
  it('should be an exported function', () => {
    expect(typeof runnerModule.formatDryRunOutput).toBe('function');
  });

  it('should list scenario ids and names', () => {
    const scenarios = [
      { id: 'simple-greeting', name: 'Simple Greeting', category: 'simple-question' },
      { id: 'file-read', name: 'File Read', category: 'file-operations' },
    ];
    const output = runnerModule.formatDryRunOutput(scenarios);
    expect(output).toContain('simple-greeting');
    expect(output).toContain('Simple Greeting');
    expect(output).toContain('file-read');
    expect(output).toContain('File Read');
  });

  it('should show total count', () => {
    const scenarios = [
      { id: 'a', name: 'A', category: 'x' },
      { id: 'b', name: 'B', category: 'x' },
      { id: 'c', name: 'C', category: 'y' },
    ];
    const output = runnerModule.formatDryRunOutput(scenarios);
    expect(output).toContain('3');
  });

  it('should handle empty scenarios', () => {
    const output = runnerModule.formatDryRunOutput([]);
    expect(output).toContain('0');
  });
});
