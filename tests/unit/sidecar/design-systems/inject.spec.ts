import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  readProjectActiveDesignSystemId,
  resolveDesignSystemSectionForQuery,
} from '../../../../src-tauri/sidecar/design-systems/inject.mjs';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'orion-design-inject-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeUserDefaultDesignSystem(vaultRoot: string, slug = 'default') {
  const dir = join(vaultRoot, '.orion');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'design-system.json'), JSON.stringify({ default: slug }), 'utf8');
}

function writeVaultSkill(vaultRoot: string, slug: string, skillBody: string) {
  const skillDir = join(vaultRoot, '.orion', 'skills', slug);
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(join(skillDir, 'SKILL.md'), skillBody, 'utf8');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('design-systems inject: active design-system gate', () => {
  it('injects nothing when no user or project design system is active', () => {
    const vaultRoot = makeTempDir();
    const projectPath = makeTempDir();

    expect(resolveDesignSystemSectionForQuery({ vaultRoot, projectPath })).toBe('');
  });

  it('tolerates malformed project frontmatter while resolving no active project design system', () => {
    const projectPath = makeTempDir();
    writeFileSync(
      join(projectPath, 'index.md'),
      `---\ndesign_system: [broken\n---\n# Project\n`,
      'utf8',
    );

    expect(readProjectActiveDesignSystemId(projectPath)).toBeNull();
  });
});

describe('design-systems inject: craft references', () => {
  it('unions core craft with bundled skill od.craft.requires when a design system is active', () => {
    const vaultRoot = makeTempDir();
    writeUserDefaultDesignSystem(vaultRoot, 'default');

    const section = resolveDesignSystemSectionForQuery({ vaultRoot });

    expect(section).toContain('## Active design system');
    expect(section).toContain('## Active craft references');
    expect(section).toContain('anti-ai-slop');
    expect(section).toContain('state-coverage');
    expect(section).toContain('typography-hierarchy-editorial');
    expect(section).toContain('rtl-and-bidi');
  });

  it('injects the active tokens.css fragment and full-document rendering contract', () => {
    const vaultRoot = makeTempDir();
    writeUserDefaultDesignSystem(vaultRoot, 'default');

    const section = resolveDesignSystemSectionForQuery({ vaultRoot });

    expect(section).toContain('## Active design system tokens');
    expect(section).toContain('for both');
    expect(section).toContain('full `<!doctype html>` documents');
    expect(section).toContain('Orion preview also injects the active token block into');
    expect(section).toContain('the generated artifact must still carry this token contract itself');
    expect(section).toContain('```css');
    expect(section).toContain(':root');
    expect(section).toContain('var(--*)');
  });

  it('skips requested craft docs whose markdown file is not vendored', () => {
    const vaultRoot = makeTempDir();
    writeUserDefaultDesignSystem(vaultRoot, 'default');
    writeVaultSkill(
      vaultRoot,
      'future-template',
      `---
name: future-template
od:
  design_system:
    requires: true
  craft:
    requires: [missing-craft-file-for-test]
---
# Future Template
`,
    );

    const section = resolveDesignSystemSectionForQuery({ vaultRoot });

    expect(section).toContain('## Active craft references');
    expect(section).not.toContain('missing-craft-file-for-test');
  });
});

describe('design-systems inject: shared engine call sites', () => {
  // Spec 9 Task 12 deleted the Claude prompt path; only Pi remains.
  it('keeps the Pi prompt path on resolveDesignSystemSectionForQuery', () => {
    const piSource = readFileSync(
      join(process.cwd(), 'src-tauri', 'sidecar', 'engine', 'pi-session-host.mjs'),
      'utf8',
    );

    expect(piSource).toContain('resolveDesignSystemSectionForQuery');
  });
});
