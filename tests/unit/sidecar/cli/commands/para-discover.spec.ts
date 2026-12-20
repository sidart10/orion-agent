/**
 * `orion para discover` Command Tests
 *
 * Tests the discover command which scans a project codebase using structural
 * analysis and multi-perspective LLM analysis, then creates PARA tasks.
 *
 * Testing strategy:
 *   - CLI validation (missing flags, invalid args) via subprocess execution
 *     (matches para.spec.ts pattern, avoids ESM mocking limitation)
 *   - Algorithm behavior (deduplication, scoring, priority mapping) via
 *     direct import of _testing exports (pure functions, no side effects)
 *
 * Full pipeline tests requiring a real LLM executor are not included here —
 * those belong in integration tests.
 */

import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import { join } from 'path';
import { mkdirSync, writeFileSync } from 'fs';
import {
  createTestDir,
  createTestDb,
  writeConfig,
  runCli,
  runCliJson,
  cleanupTestDir,
} from '../helpers';

// =========================================================================
// Part 1: CLI validation tests (subprocess execution)
// =========================================================================

let testDir: string;
let dbPath: string;
let configPath: string;
let projectDir: string;

beforeAll(() => {
  testDir = createTestDir('para-discover');
  dbPath = join(testDir, 'orion.db');
  createTestDb(dbPath);
  configPath = writeConfig(testDir, dbPath);

  // Create a minimal project directory with source files
  projectDir = join(testDir, 'vault', 'Projects', 'test-project');
  mkdirSync(projectDir, { recursive: true });
  mkdirSync(join(projectDir, 'src'), { recursive: true });
  writeFileSync(join(projectDir, 'src', 'index.ts'), 'export const main = () => {};');
  writeFileSync(join(projectDir, 'src', 'utils.ts'), 'export function helper() { return 42; }');
  writeFileSync(
    join(projectDir, '_meta.yaml'),
    'id: proj_test123\nname: Test Project\nstatus: active\n',
  );
});

afterAll(() => {
  cleanupTestDir(testDir);
});

describe('orion para discover — validation', () => {
  it('exits with error when --project flag is missing (json mode)', () => {
    const { code, raw } = runCliJson(['para', 'discover'], configPath);
    expect(code).not.toBe(0);
    const parsed = JSON.parse(raw.trim());
    expect(parsed.error).toBeDefined();
  });

  it('exits with usage message when --project is missing (text mode)', () => {
    const { code, stderr } = runCli(['para', 'discover'], configPath);
    expect(code).not.toBe(0);
    expect(stderr.length).toBeGreaterThan(0);
  });

  it('exits with error for non-existent project path', () => {
    const { code, raw } = runCliJson(
      ['para', 'discover', '--project', '/nonexistent/path/surely'],
      configPath,
    );
    expect(code).not.toBe(0);
    const parsed = JSON.parse(raw.trim());
    expect(parsed.error).toBeDefined();
    expect(parsed.error).toContain('/nonexistent/path/surely');
  });

  it('exits with error for invalid --tool value', () => {
    const { code, raw } = runCliJson(
      ['para', 'discover', '--project', projectDir, '--tool', 'nonexistent-tool'],
      configPath,
    );
    expect(code).not.toBe(0);
    const parsed = JSON.parse(raw.trim());
    expect(parsed.error).toBeDefined();
    expect(parsed.error).toContain('nonexistent-tool');
  });

  it('includes usage hint in json error for missing project', () => {
    const { raw } = runCliJson(['para', 'discover'], configPath);
    const parsed = JSON.parse(raw.trim());
    // exitWithUsage outputs both error and usage fields
    expect(parsed.usage).toBeDefined();
    expect(parsed.usage).toContain('--project');
  });
});

// =========================================================================
// Part 2: Algorithm tests (direct import of _testing exports)
// =========================================================================

let algo: any;

beforeEach(async () => {
  vi.resetModules();
  // Set ORION_VAULT_ROOT so createTask validation won't fail during module load
  process.env.ORION_VAULT_ROOT = testDir;
  const mod = await import('../../../../../src-tauri/sidecar/cli/commands/para-discover.mjs');
  algo = mod._testing;
});

// ── areTitlesSimilar ────────────────────────────────────────────────

describe('areTitlesSimilar', () => {
  it('returns true for identical titles', () => {
    expect(algo.areTitlesSimilar(
      'Missing error handling in handler',
      'Missing error handling in handler',
    )).toBe(true);
  });

  it('returns true for titles with >50% word overlap', () => {
    expect(algo.areTitlesSimilar(
      'Missing error handling in database module',
      'Missing error handling in auth module',
    )).toBe(true);
  });

  it('returns false for titles with <50% word overlap', () => {
    expect(algo.areTitlesSimilar(
      'SQL injection vulnerability in login',
      'Missing error handling in database',
    )).toBe(false);
  });

  it('returns false for null/empty inputs', () => {
    expect(algo.areTitlesSimilar(null, 'some title')).toBe(false);
    expect(algo.areTitlesSimilar('some title', null)).toBe(false);
    expect(algo.areTitlesSimilar('', '')).toBe(false);
    expect(algo.areTitlesSimilar(null, null)).toBe(false);
  });

  it('is case-insensitive', () => {
    expect(algo.areTitlesSimilar(
      'Missing Error Handling',
      'missing error handling',
    )).toBe(true);
  });

  it('ignores short words (3 chars or fewer)', () => {
    // "a", "the", "in", "for" should be ignored
    // Only words >3 chars count for overlap
    expect(algo.areTitlesSimilar(
      'a the in for',
      'a the in for',
    )).toBe(false); // All words are <= 3 chars, so wordsA.size === 0
  });

  it('handles titles with only short words returning false', () => {
    expect(algo.areTitlesSimilar('fix the bug', 'fix the bug')).toBe(false);
    // "fix" = 3 chars, "the" = 3 chars, "bug" = 3 chars — all filtered out
  });

  it('requires strictly >50% overlap (50% exact is not similar)', () => {
    // "performance bottleneck" vs "performance issue"
    // wordsA = {"performance", "bottleneck"} (size 2)
    // wordsB = {"performance", "issue"} (size 2)
    // overlap = 1 ("performance"), minSize = 2
    // 1/2 = 0.5, but threshold is > 0.5 (strict), so returns false
    expect(algo.areTitlesSimilar(
      'performance bottleneck',
      'performance issue',
    )).toBe(false);
  });

  it('returns true when overlap exceeds 50%', () => {
    // "performance bottleneck detected" vs "performance bottleneck found"
    // wordsA = {"performance", "bottleneck", "detected"} (size 3)
    // wordsB = {"performance", "bottleneck", "found"} (size 3)
    // overlap = 2, minSize = 3
    // 2/3 = 0.667 > 0.5 → true
    expect(algo.areTitlesSimilar(
      'performance bottleneck detected',
      'performance bottleneck found',
    )).toBe(true);
  });
});

// ── haveOverlappingFiles ────────────────────────────────────────────

describe('haveOverlappingFiles', () => {
  it('returns true when files share at least one entry', () => {
    expect(algo.haveOverlappingFiles(
      ['src/a.ts', 'src/b.ts'],
      ['src/b.ts', 'src/c.ts'],
    )).toBe(true);
  });

  it('returns false when files have no overlap', () => {
    expect(algo.haveOverlappingFiles(
      ['src/a.ts', 'src/b.ts'],
      ['src/c.ts', 'src/d.ts'],
    )).toBe(false);
  });

  it('returns false for empty arrays', () => {
    expect(algo.haveOverlappingFiles([], ['src/a.ts'])).toBe(false);
    expect(algo.haveOverlappingFiles(['src/a.ts'], [])).toBe(false);
    expect(algo.haveOverlappingFiles([], [])).toBe(false);
  });

  it('returns false for null/undefined inputs', () => {
    expect(algo.haveOverlappingFiles(null, ['src/a.ts'])).toBe(false);
    expect(algo.haveOverlappingFiles(['src/a.ts'], null)).toBe(false);
    expect(algo.haveOverlappingFiles(undefined, undefined)).toBe(false);
  });

  it('handles exact same file list', () => {
    expect(algo.haveOverlappingFiles(
      ['src/a.ts', 'src/b.ts'],
      ['src/a.ts', 'src/b.ts'],
    )).toBe(true);
  });
});

// ── severityToPriority ──────────────────────────────────────────────

describe('severityToPriority', () => {
  it('maps high severity to priority 2', () => {
    expect(algo.severityToPriority('high')).toBe(2);
  });

  it('maps medium severity to priority 3', () => {
    expect(algo.severityToPriority('medium')).toBe(3);
  });

  it('maps low severity to priority 4', () => {
    expect(algo.severityToPriority('low')).toBe(4);
  });

  it('maps critical severity to priority 1', () => {
    expect(algo.severityToPriority('critical')).toBe(1);
  });

  it('defaults unknown severity to priority 3', () => {
    expect(algo.severityToPriority('')).toBe(3);
    expect(algo.severityToPriority(undefined)).toBe(3);
  });
});

// ── severityRank ────────────────────────────────────────────────────

describe('severityRank', () => {
  it('returns 3 for high', () => {
    expect(algo.severityRank('high')).toBe(3);
  });

  it('returns 2 for medium', () => {
    expect(algo.severityRank('medium')).toBe(2);
  });

  it('returns 1 for low', () => {
    expect(algo.severityRank('low')).toBe(1);
  });

  it('returns 0 for unknown severity', () => {
    expect(algo.severityRank('critical')).toBe(0);
    expect(algo.severityRank(undefined)).toBe(0);
  });
});

// ── deduplicateAndScore ─────────────────────────────────────────────

describe('deduplicateAndScore', () => {
  it('returns empty array for empty input', () => {
    expect(algo.deduplicateAndScore([])).toEqual([]);
  });

  it('keeps unique findings separate', () => {
    const findings = [
      {
        title: 'SQL injection vulnerability',
        description: 'User input not sanitized',
        files: ['src/db.ts'],
        severity: 'high',
        category: 'security',
        _perspective: 'security',
      },
      {
        title: 'Missing error handling',
        description: 'No try-catch in handler',
        files: ['src/handler.ts'],
        severity: 'medium',
        category: 'reliability',
        _perspective: 'reliability',
      },
    ];

    const result = algo.deduplicateAndScore(findings);
    expect(result).toHaveLength(2);
    // High severity first (score: 1 perspective * 3 weight = 3)
    expect(result[0].title).toBe('SQL injection vulnerability');
    expect(result[0]._score).toBe(3); // 1 perspective * high(3)
    expect(result[1]._score).toBe(2); // 1 perspective * medium(2)
  });

  it('merges findings with similar titles AND overlapping files', () => {
    const findings = [
      {
        title: 'Missing error handling in database module',
        description: 'Short desc',
        files: ['src/db.ts'],
        severity: 'medium',
        category: 'quality',
        _perspective: 'quality',
      },
      {
        title: 'Missing error handling in database handler',
        description: 'A much longer and more detailed description of the same issue',
        files: ['src/db.ts', 'src/utils.ts'],
        severity: 'high',
        category: 'reliability',
        _perspective: 'reliability',
      },
    ];

    const result = algo.deduplicateAndScore(findings);
    expect(result).toHaveLength(1); // Merged into one

    const merged = result[0];
    // Should keep the more detailed description
    expect(merged.description).toContain('much longer');
    // Should merge files from both findings
    expect(merged.files).toContain('src/db.ts');
    expect(merged.files).toContain('src/utils.ts');
    // Should keep the highest severity
    expect(merged.severity).toBe('high');
    // Score: 2 perspectives * high(3) = 6
    expect(merged._score).toBe(6);
    expect(merged._perspectiveCount).toBe(2);
  });

  it('does NOT merge findings with different files even if similar titles', () => {
    const findings = [
      {
        title: 'Missing error handling pattern',
        description: 'desc A',
        files: ['src/a.ts'],
        severity: 'medium',
        category: 'quality',
        _perspective: 'quality',
      },
      {
        title: 'Missing error handling pattern',
        description: 'desc B',
        files: ['src/b.ts'],
        severity: 'medium',
        category: 'reliability',
        _perspective: 'reliability',
      },
    ];

    const result = algo.deduplicateAndScore(findings);
    // Same title but different files — NOT merged
    expect(result).toHaveLength(2);
  });

  it('does NOT merge findings with same files but dissimilar titles', () => {
    const findings = [
      {
        title: 'SQL injection vulnerability',
        description: 'desc A',
        files: ['src/db.ts'],
        severity: 'high',
        category: 'security',
        _perspective: 'security',
      },
      {
        title: 'Performance bottleneck query',
        description: 'desc B',
        files: ['src/db.ts'],
        severity: 'medium',
        category: 'performance',
        _perspective: 'performance',
      },
    ];

    const result = algo.deduplicateAndScore(findings);
    expect(result).toHaveLength(2);
  });

  it('scores higher when more perspectives find the same issue', () => {
    const findings = [
      {
        title: 'Missing error handling in database module',
        description: 'desc from quality',
        files: ['src/db.ts'],
        severity: 'medium',
        _perspective: 'quality',
      },
      {
        title: 'Missing error handling in database query layer',
        description: 'desc from reliability',
        files: ['src/db.ts'],
        severity: 'medium',
        _perspective: 'reliability',
      },
      {
        title: 'Missing error handling in database service',
        description: 'desc from architecture',
        files: ['src/db.ts'],
        severity: 'medium',
        _perspective: 'architecture',
      },
    ];

    const result = algo.deduplicateAndScore(findings);
    expect(result).toHaveLength(1);
    // 3 perspectives * medium(2) = 6
    expect(result[0]._score).toBe(6);
    expect(result[0]._perspectiveCount).toBe(3);
  });

  it('sorts results by score descending', () => {
    const findings = [
      {
        title: 'Low priority styling issue',
        description: 'desc',
        files: ['src/style.css'],
        severity: 'low',
        _perspective: 'quality',
      },
      {
        title: 'Critical security vulnerability found',
        description: 'desc',
        files: ['src/auth.ts'],
        severity: 'high',
        _perspective: 'security',
      },
      {
        title: 'Medium complexity code smell',
        description: 'desc',
        files: ['src/utils.ts'],
        severity: 'medium',
        _perspective: 'quality',
      },
    ];

    const result = algo.deduplicateAndScore(findings);
    expect(result).toHaveLength(3);
    expect(result[0].severity).toBe('high');   // score 3
    expect(result[1].severity).toBe('medium'); // score 2
    expect(result[2].severity).toBe('low');    // score 1
  });

  it('caps output at MAX_TASKS', () => {
    // Create more findings than MAX_TASKS
    const findings = Array.from({ length: 60 }, (_, i) => ({
      title: `Finding number ${i} with unique description`,
      description: `Description for finding ${i}`,
      files: [`src/file-${i}.ts`],
      severity: 'low',
      _perspective: 'quality',
    }));

    const result = algo.deduplicateAndScore(findings);
    expect(result.length).toBeLessThanOrEqual(algo.MAX_TASKS);
  });

  it('removes _perspective tracking field from output', () => {
    const findings = [
      {
        title: 'Some finding with details here',
        description: 'desc',
        files: ['src/a.ts'],
        severity: 'medium',
        _perspective: 'quality',
      },
    ];

    const result = algo.deduplicateAndScore(findings);
    expect(result[0]._perspective).toBeUndefined();
    // But _score and _perspectiveCount should be present
    expect(result[0]._score).toBeDefined();
    expect(result[0]._perspectiveCount).toBeDefined();
  });

  it('handles findings with missing severity gracefully', () => {
    const findings = [
      {
        title: 'Finding without severity value',
        description: 'desc',
        files: ['src/a.ts'],
        severity: undefined,
        _perspective: 'quality',
      },
    ];

    const result = algo.deduplicateAndScore(findings);
    expect(result).toHaveLength(1);
    // SEVERITY_WEIGHT[undefined] = undefined, falls back to 1
    expect(result[0]._score).toBe(1);
  });
});

// ── PERSPECTIVES constant ───────────────────────────────────────────

describe('PERSPECTIVES', () => {
  it('has exactly 5 perspectives', () => {
    expect(algo.PERSPECTIVES).toHaveLength(5);
  });

  it('contains quality, architecture, reliability, security, performance', () => {
    const names = algo.PERSPECTIVES.map((p: any) => p.name);
    expect(names).toEqual(['quality', 'architecture', 'reliability', 'security', 'performance']);
  });

  it('each perspective has name, label, and focus fields', () => {
    for (const p of algo.PERSPECTIVES) {
      expect(p.name).toBeTruthy();
      expect(p.label).toBeTruthy();
      expect(p.focus).toBeTruthy();
      expect(typeof p.name).toBe('string');
      expect(typeof p.label).toBe('string');
      expect(typeof p.focus).toBe('string');
    }
  });
});

// ── buildDiscoveryPrompt ────────────────────────────────────────────

describe('buildDiscoveryPrompt', () => {
  const mockPerspective = {
    name: 'quality',
    label: 'Code Quality',
    focus: 'code smells, complexity',
  };

  it('includes perspective label in header', () => {
    const prompt = algo.buildDiscoveryPrompt(
      mockPerspective, {}, [], null, '.',
    );
    expect(prompt).toContain('Code Quality');
  });

  it('includes scope when not root', () => {
    const prompt = algo.buildDiscoveryPrompt(
      mockPerspective, {}, [], null, 'src/modules',
    );
    expect(prompt).toContain('src/modules');
  });

  it('does not include scope text when scope is root (.)', () => {
    const prompt = algo.buildDiscoveryPrompt(
      mockPerspective, {}, [], null, '.',
    );
    expect(prompt).not.toContain('focused on');
  });

  it('includes structural data when modules are present', () => {
    const structural = {
      modules: { modules: [{ name: 'core', path: 'src/core' }] },
    };
    const prompt = algo.buildDiscoveryPrompt(
      mockPerspective, structural, [], null, '.',
    );
    expect(prompt).toContain('Project Structure');
    expect(prompt).toContain('core');
  });

  it('includes classification data when present', () => {
    const structural = {
      classifications: { results: [{ path: 'src', type: 'code' }] },
    };
    const prompt = algo.buildDiscoveryPrompt(
      mockPerspective, structural, [], null, '.',
    );
    expect(prompt).toContain('File Classifications');
  });

  it('includes recent changes data when present', () => {
    const structural = {
      changes: { change_source: 'git', changes: [{ path: 'src/a.ts' }] },
    };
    const prompt = algo.buildDiscoveryPrompt(
      mockPerspective, structural, [], null, '.',
    );
    expect(prompt).toContain('Recent Changes');
  });

  it('includes symbol outlines when provided', () => {
    const outlines = [{ file: 'src/handler.ts', functions: ['handleRequest'] }];
    const prompt = algo.buildDiscoveryPrompt(
      mockPerspective, {}, outlines, null, '.',
    );
    expect(prompt).toContain('Key File Symbols');
    expect(prompt).toContain('src/handler.ts');
  });

  it('includes semantic search results when available', () => {
    const semanticResults = {
      results: [{ file: 'src/db.ts', score: 0.85, snippet: 'query builder' }],
    };
    const prompt = algo.buildDiscoveryPrompt(
      mockPerspective, {}, [], semanticResults, '.',
    );
    expect(prompt).toContain('Semantic Search Hints');
  });

  it('includes output format instructions with JSON template', () => {
    const prompt = algo.buildDiscoveryPrompt(
      mockPerspective, {}, [], null, '.',
    );
    expect(prompt).toContain('Your Task');
    expect(prompt).toContain('"findings"');
    expect(prompt).toContain('"severity"');
    expect(prompt).toContain('"title"');
  });

  it('includes rules about finding count and severity mapping', () => {
    const prompt = algo.buildDiscoveryPrompt(
      mockPerspective, {}, [], null, '.',
    );
    expect(prompt).toContain('3-10 findings');
    expect(prompt).toContain('sorted by severity');
  });
});

// ── SEVERITY_WEIGHT constant ────────────────────────────────────────

describe('SEVERITY_WEIGHT', () => {
  it('weights high = 3, medium = 2, low = 1', () => {
    expect(algo.SEVERITY_WEIGHT).toEqual({
      high: 3,
      medium: 2,
      low: 1,
    });
  });
});
