/**
 * Spec Path Migration Tests
 *
 * Tests that the spec system uses .orion/specs/ for the 'specs' dimension
 * (first-class Orion concept) while keeping .orion/ccw/ for 'personal'
 * and other CCW-internal state.
 *
 * Covers:
 * - getDimensionDir() returns .orion/specs/ for 'specs' dimension
 * - getDimensionDir() falls back to .orion/ccw/specs/ for legacy vaults
 * - getDimensionDir() returns .orion/ccw/personal/ for 'personal' dimension (unchanged)
 * - getIndexPath() still points to .orion/ccw/.spec-index/ (cache unchanged)
 * - initSpecSystem() creates .orion/specs/ for specs and .orion/ccw/personal/ for personal
 * - initSpecSystem() seed docs land in .orion/specs/ not .orion/ccw/specs/
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, existsSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';

let indexBuilderMod: any;
let initMod: any;
let tmpDir: string;

beforeEach(async () => {
  vi.resetModules();
  tmpDir = join(tmpdir(), `spec-path-migration-${randomUUID().slice(0, 8)}`);
  mkdirSync(tmpDir, { recursive: true });
  indexBuilderMod = await import('../../../../src-tauri/sidecar/ccw/tools/spec-index-builder.mjs');
  initMod = await import('../../../../src-tauri/sidecar/ccw/tools/spec-init.mjs');
});

afterEach(() => {
  try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

// -- getDimensionDir ----------------------------------------------------------

describe('getDimensionDir - specs dimension path migration', () => {
  it('returns .orion/specs/ for specs dimension on new vaults (no dirs exist)', () => {
    const result = indexBuilderMod.getDimensionDir(tmpDir, 'specs');
    expect(result).toBe(join(tmpDir, '.orion', 'specs'));
  });

  it('returns .orion/specs/ when primary path exists', () => {
    // Create the primary path
    mkdirSync(join(tmpDir, '.orion', 'specs'), { recursive: true });
    const result = indexBuilderMod.getDimensionDir(tmpDir, 'specs');
    expect(result).toBe(join(tmpDir, '.orion', 'specs'));
  });

  it('falls back to .orion/ccw/specs/ for legacy vaults (only legacy path exists)', () => {
    // Create only the legacy path (simulating an existing vault that hasn't migrated)
    mkdirSync(join(tmpDir, '.orion', 'ccw', 'specs'), { recursive: true });
    const result = indexBuilderMod.getDimensionDir(tmpDir, 'specs');
    expect(result).toBe(join(tmpDir, '.orion', 'ccw', 'specs'));
  });

  it('prefers .orion/specs/ when both primary and legacy paths exist', () => {
    // Create both paths (during migration period)
    mkdirSync(join(tmpDir, '.orion', 'specs'), { recursive: true });
    mkdirSync(join(tmpDir, '.orion', 'ccw', 'specs'), { recursive: true });
    const result = indexBuilderMod.getDimensionDir(tmpDir, 'specs');
    expect(result).toBe(join(tmpDir, '.orion', 'specs'));
  });

  it('returns .orion/ccw/personal/ for personal dimension (unchanged)', () => {
    const result = indexBuilderMod.getDimensionDir(tmpDir, 'personal');
    expect(result).toBe(join(tmpDir, '.orion', 'ccw', 'personal'));
  });
});

// -- getIndexPath -------------------------------------------------------------

describe('getIndexPath - spec index stays at .orion/ccw/.spec-index/', () => {
  it('returns .orion/ccw/.spec-index/ path for specs dimension', () => {
    const result = indexBuilderMod.getIndexPath(tmpDir, 'specs');
    expect(result).toBe(join(tmpDir, '.orion', 'ccw', '.spec-index', 'specs.index.json'));
  });

  it('returns .orion/ccw/.spec-index/ path for personal dimension', () => {
    const result = indexBuilderMod.getIndexPath(tmpDir, 'personal');
    expect(result).toBe(join(tmpDir, '.orion', 'ccw', '.spec-index', 'personal.index.json'));
  });
});

// -- initSpecSystem -----------------------------------------------------------

describe('initSpecSystem - creates specs at .orion/specs/', () => {
  it('creates .orion/specs/ for specs dimension', () => {
    initMod.initSpecSystem(tmpDir);
    expect(existsSync(join(tmpDir, '.orion', 'specs'))).toBe(true);
  });

  it('creates .orion/ccw/personal/ for personal dimension', () => {
    initMod.initSpecSystem(tmpDir);
    expect(existsSync(join(tmpDir, '.orion', 'ccw', 'personal'))).toBe(true);
  });

  it('does NOT create .orion/ccw/specs/ (legacy path)', () => {
    initMod.initSpecSystem(tmpDir);
    expect(existsSync(join(tmpDir, '.orion', 'ccw', 'specs'))).toBe(false);
  });

  it('writes seed spec files to .orion/specs/', () => {
    initMod.initSpecSystem(tmpDir);
    // coding-conventions.md is one of the seed docs for the 'specs' dimension
    expect(existsSync(join(tmpDir, '.orion', 'specs', 'coding-conventions.md'))).toBe(true);
  });

  it('writes seed personal files to .orion/ccw/personal/', () => {
    initMod.initSpecSystem(tmpDir);
    expect(existsSync(join(tmpDir, '.orion', 'ccw', 'personal', 'coding-style.md'))).toBe(true);
  });

  it('does NOT write seed spec files to .orion/ccw/specs/', () => {
    initMod.initSpecSystem(tmpDir);
    expect(existsSync(join(tmpDir, '.orion', 'ccw', 'specs', 'coding-conventions.md'))).toBe(false);
  });

  it('still creates .orion/ccw/.spec-index/ directory', () => {
    initMod.initSpecSystem(tmpDir);
    expect(existsSync(join(tmpDir, '.orion', 'ccw', '.spec-index'))).toBe(true);
  });

  it('still creates .orion/ccw/ root (needed for personal and index)', () => {
    initMod.initSpecSystem(tmpDir);
    expect(existsSync(join(tmpDir, '.orion', 'ccw'))).toBe(true);
  });

  it('is idempotent - second run skips existing files at new path', () => {
    const first = initMod.initSpecSystem(tmpDir);
    const second = initMod.initSpecSystem(tmpDir);

    expect(second.created).toHaveLength(0);
    expect(second.skipped.length).toBe(first.created.length);
  });
});

// -- buildDimensionIndex integration -----------------------------------------

describe('buildDimensionIndex - indexes from .orion/specs/', () => {
  it('indexes specs from .orion/specs/ directory', async () => {
    // Set up a spec file at the new path
    const specsDir = join(tmpDir, '.orion', 'specs');
    mkdirSync(specsDir, { recursive: true });
    writeFileSync(join(specsDir, 'test-spec.md'), [
      '---',
      "title: 'Test Spec'",
      'dimension: specs',
      'category: general',
      'keywords:',
      '  - test',
      'readMode: required',
      'priority: high',
      '---',
      '',
      '# Test Spec',
      'Some content here.',
    ].join('\n'), 'utf-8');

    const index = await indexBuilderMod.buildDimensionIndex(tmpDir, 'specs');
    expect(index.entries.length).toBe(1);
    expect(index.entries[0].title).toBe('Test Spec');
    expect(index.entries[0].file).toBe('.orion/specs/test-spec.md');
  });

  it('indexes specs from legacy .orion/ccw/specs/ when primary does not exist', async () => {
    // Set up a spec file at the legacy path only
    const legacyDir = join(tmpDir, '.orion', 'ccw', 'specs');
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(join(legacyDir, 'legacy-spec.md'), [
      '---',
      "title: 'Legacy Spec'",
      'dimension: specs',
      'category: general',
      'keywords:',
      '  - legacy',
      'readMode: optional',
      'priority: medium',
      '---',
      '',
      '# Legacy Spec',
    ].join('\n'), 'utf-8');

    const index = await indexBuilderMod.buildDimensionIndex(tmpDir, 'specs');
    expect(index.entries.length).toBe(1);
    expect(index.entries[0].title).toBe('Legacy Spec');
  });
});
