/**
 * CCW Spec Init Tool Tests
 *
 * Tests for spec-init.mjs: formatFrontmatter YAML escaping,
 * initSpecSystem directory/file creation.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync, readFileSync, rmSync, existsSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';
import { parse as parseYaml } from 'yaml';

let mod: any;
let tmpDir: string;

beforeEach(async () => {
  vi.resetModules();
  tmpDir = join(tmpdir(), `ccw-spec-init-test-${randomUUID().slice(0, 8)}`);
  mkdirSync(tmpDir, { recursive: true });
  mod = await import('../../../../src-tauri/sidecar/ccw/tools/spec-init.mjs');
});

afterEach(() => {
  try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

// -- formatFrontmatter -------------------------------------------------------

describe('formatFrontmatter', () => {
  it('generates valid YAML for a normal title', () => {
    const fm = {
      title: 'Coding Conventions',
      dimension: 'specs',
      category: 'general',
      keywords: ['typescript', 'style'],
      readMode: 'required',
      priority: 'high',
    };

    const output = mod.formatFrontmatter(fm);
    expect(output).toContain('---');
    expect(output).toContain('Coding Conventions');

    // Parse the YAML between the fences
    const yamlContent = output.replace(/^---\n/, '').replace(/\n---$/, '');
    const parsed = parseYaml(yamlContent);
    expect(parsed.title).toBe('Coding Conventions');
    expect(parsed.dimension).toBe('specs');
  });

  it('handles title with double quotes without breaking YAML', () => {
    const fm = {
      title: 'My "Cool" Project',
      dimension: 'specs',
      category: 'general',
      keywords: ['test'],
      readMode: 'optional',
      priority: 'medium',
    };

    const output = mod.formatFrontmatter(fm);

    // Should produce valid YAML that can be parsed
    const yamlContent = output.replace(/^---\n/, '').replace(/\n---$/, '');
    const parsed = parseYaml(yamlContent);
    expect(parsed.title).toBe('My "Cool" Project');
  });

  it('handles title with single quotes by doubling them in YAML', () => {
    const fm = {
      title: "It's a project",
      dimension: 'specs',
      category: 'general',
      keywords: ['test'],
      readMode: 'optional',
      priority: 'medium',
    };

    const output = mod.formatFrontmatter(fm);

    // Should produce valid YAML that can be parsed
    const yamlContent = output.replace(/^---\n/, '').replace(/\n---$/, '');
    const parsed = parseYaml(yamlContent);
    expect(parsed.title).toBe("It's a project");
  });

  it('handles title with both single and double quotes', () => {
    const fm = {
      title: `He said "it's done"`,
      dimension: 'specs',
      category: 'general',
      keywords: ['test'],
      readMode: 'optional',
      priority: 'medium',
    };

    const output = mod.formatFrontmatter(fm);

    const yamlContent = output.replace(/^---\n/, '').replace(/\n---$/, '');
    const parsed = parseYaml(yamlContent);
    expect(parsed.title).toBe(`He said "it's done"`);
  });
});

// -- initSpecSystem -----------------------------------------------------------

describe('initSpecSystem', () => {
  it('creates spec directories and seed files', () => {
    const result = mod.initSpecSystem(tmpDir);

    expect(result.directories.length).toBeGreaterThan(0);
    expect(result.created.length).toBeGreaterThan(0);

    // Specs now live at .orion/specs/ (first-class Orion concept)
    expect(existsSync(join(tmpDir, '.orion', 'specs'))).toBe(true);
    // Personal stays at .orion/ccw/personal/
    expect(existsSync(join(tmpDir, '.orion', 'ccw', 'personal'))).toBe(true);
  });

  it('is idempotent (skips existing files on second run)', () => {
    const first = mod.initSpecSystem(tmpDir);
    const second = mod.initSpecSystem(tmpDir);

    expect(second.created).toHaveLength(0);
    expect(second.skipped.length).toBe(first.created.length);
  });

  it('seed files contain valid YAML frontmatter', () => {
    mod.initSpecSystem(tmpDir);

    const codingConventions = readFileSync(
      join(tmpDir, '.orion', 'specs', 'coding-conventions.md'),
      'utf-8'
    );

    // Extract frontmatter between --- fences
    const fmMatch = codingConventions.match(/^---\n([\s\S]*?)\n---/);
    expect(fmMatch).not.toBeNull();

    const parsed = parseYaml(fmMatch![1]);
    expect(parsed.title).toBe('Coding Conventions');
    expect(parsed.dimension).toBe('specs');
  });
});
