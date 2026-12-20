/**
 * Pi Agent Loader Tests
 *
 * Tests parseAgentFile() extended frontmatter fields, backward compatibility,
 * formatAgentCatalogForPrompt() XML output, edge case handling,
 * folder-layout detection (WFS-agent-folder-unification IMPL-002), D9
 * subagent filtering, D4 vault override, and mixed legacy+folder dirs.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

let tempDir: string;
let agentsDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'orion-pi-agent-loader-test-'));
  agentsDir = join(tempDir, 'agents');
  mkdirSync(agentsDir, { recursive: true });
  vi.resetModules();
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
  vi.resetModules();
});

function writeAgent(name: string, frontmatter: string, body = 'Agent body') {
  writeFileSync(
    join(agentsDir, `${name}.md`),
    `---\n${frontmatter}\n---\n${body}`
  );
}

/**
 * Create a folder-layout agent in `dir`. Writes AGENTS.md + config.yaml,
 * plus optional SOUL.md and MEMORY.md.
 */
function writeFolderAgent(
  dir: string,
  slug: string,
  opts: {
    config: string;
    agentsBody?: string;
    soul?: string;
    memory?: string;
  }
) {
  const folderDir = join(dir, slug);
  mkdirSync(folderDir, { recursive: true });
  writeFileSync(join(folderDir, 'AGENTS.md'), opts.agentsBody ?? `Agent body for ${slug}`);
  writeFileSync(join(folderDir, 'config.yaml'), opts.config);
  if (opts.soul) writeFileSync(join(folderDir, 'SOUL.md'), opts.soul);
  if (opts.memory) writeFileSync(join(folderDir, 'MEMORY.md'), opts.memory);
}

async function loadModule() {
  const mod = await import(
    '../../../../src-tauri/sidecar/engine/pi-agent-loader.mjs'
  );
  mod.clearAgentCache();
  return mod;
}

// ==========================================================================
// Backward compatibility
// ==========================================================================

describe('backward compatibility', () => {
  it('parses agent without new fields — all 6 new fields are null', async () => {
    writeAgent('basic', 'name: basic\ndescription: A basic agent\ntools: Read, Write');
    const { getAgentDef } = await loadModule();
    const def = getAgentDef('basic', agentsDir);

    expect(def).not.toBeNull();
    expect(def!.name).toBe('basic');
    expect(def!.tools).toEqual(['Read', 'Write']);
    expect(def!.thinking).toBeNull();
    expect(def!.fallbackModels).toBeNull();
    expect(def!.output).toBeNull();
    expect(def!.defaultReads).toBeNull();
    expect(def!.defaultProgress).toBeNull();
    expect(def!.maxSubagentDepth).toBeNull();
  });

  it('preserves existing fields (name, description, tools, color, body)', async () => {
    writeAgent(
      'existing',
      'name: existing\ndescription: Test desc\ntools: Bash\ncolor: blue',
      'Body content here'
    );
    const { getAgentDef } = await loadModule();
    const def = getAgentDef('existing', agentsDir);

    expect(def!.name).toBe('existing');
    expect(def!.description).toBe('Test desc');
    expect(def!.tools).toEqual(['Bash']);
    expect(def!.color).toBe('blue');
    expect(def!.body).toBe('Body content here');
  });
});

// ==========================================================================
// Extended field parsing
// ==========================================================================

describe('extended frontmatter fields', () => {
  it('parses thinking field with valid level', async () => {
    writeAgent('thinker', 'name: thinker\ndescription: Thinking agent\nthinking: high');
    const { getAgentDef } = await loadModule();
    const def = getAgentDef('thinker', agentsDir);

    expect(def!.thinking).toBe('high');
  });

  it('accepts all valid thinking levels', async () => {
    const levels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'];
    const { clearAgentCache, getAgentDef } = await loadModule();

    for (const level of levels) {
      writeAgent('think-test', `name: think-test\ndescription: test\nthinking: ${level}`);
      clearAgentCache();
      const def = getAgentDef('think-test', agentsDir);
      expect(def!.thinking).toBe(level);
    }
  });

  it('returns null for invalid thinking level', async () => {
    writeAgent('bad-think', 'name: bad-think\ndescription: test\nthinking: ultra');
    const { getAgentDef } = await loadModule();
    const def = getAgentDef('bad-think', agentsDir);

    expect(def!.thinking).toBeNull();
  });

  it('parses fallbackModels as comma-separated array', async () => {
    writeAgent(
      'fallback',
      'name: fallback\ndescription: test\nfallbackModels: gemini-2.5-flash, gpt-4o-mini, claude-haiku'
    );
    const { getAgentDef } = await loadModule();
    const def = getAgentDef('fallback', agentsDir);

    expect(def!.fallbackModels).toEqual([
      'gemini-2.5-flash',
      'gpt-4o-mini',
      'claude-haiku',
    ]);
  });

  it('parses output as string', async () => {
    writeAgent('writer', 'name: writer\ndescription: test\noutput: result.md');
    const { getAgentDef } = await loadModule();
    const def = getAgentDef('writer', agentsDir);

    expect(def!.output).toBe('result.md');
  });

  it('parses defaultReads as comma-separated array', async () => {
    writeAgent(
      'reader',
      'name: reader\ndescription: test\ndefaultReads: README.md, CLAUDE.md, package.json'
    );
    const { getAgentDef } = await loadModule();
    const def = getAgentDef('reader', agentsDir);

    expect(def!.defaultReads).toEqual(['README.md', 'CLAUDE.md', 'package.json']);
  });

  it('parses defaultProgress as boolean true', async () => {
    writeAgent('progress', 'name: progress\ndescription: test\ndefaultProgress: true');
    const { getAgentDef } = await loadModule();
    const def = getAgentDef('progress', agentsDir);

    expect(def!.defaultProgress).toBe(true);
  });

  it('parses defaultProgress as boolean false', async () => {
    writeAgent('no-progress', 'name: no-progress\ndescription: test\ndefaultProgress: false');
    const { getAgentDef } = await loadModule();
    const def = getAgentDef('no-progress', agentsDir);

    expect(def!.defaultProgress).toBe(false);
  });

  it('parses maxSubagentDepth as integer', async () => {
    writeAgent('depth', 'name: depth\ndescription: test\nmaxSubagentDepth: 5');
    const { getAgentDef } = await loadModule();
    const def = getAgentDef('depth', agentsDir);

    expect(def!.maxSubagentDepth).toBe(5);
  });

  it('parses all 6 fields together', async () => {
    const fm = [
      'name: full',
      'description: Full agent',
      'tools: Read, Write, Bash',
      'thinking: medium',
      'fallbackModels: model-a, model-b',
      'output: out.txt',
      'defaultReads: a.md, b.md',
      'defaultProgress: true',
      'maxSubagentDepth: 3',
    ].join('\n');
    writeAgent('full', fm);
    const { getAgentDef } = await loadModule();
    const def = getAgentDef('full', agentsDir);

    expect(def!.thinking).toBe('medium');
    expect(def!.fallbackModels).toEqual(['model-a', 'model-b']);
    expect(def!.output).toBe('out.txt');
    expect(def!.defaultReads).toEqual(['a.md', 'b.md']);
    expect(def!.defaultProgress).toBe(true);
    expect(def!.maxSubagentDepth).toBe(3);
  });
});

// ==========================================================================
// Edge cases
// ==========================================================================

describe('edge cases', () => {
  it('returns null for non-numeric maxSubagentDepth', async () => {
    writeAgent('bad-depth', 'name: bad-depth\ndescription: test\nmaxSubagentDepth: abc');
    const { getAgentDef } = await loadModule();
    const def = getAgentDef('bad-depth', agentsDir);

    expect(def!.maxSubagentDepth).toBeNull();
  });

  it('returns null for empty fallbackModels', async () => {
    writeAgent('empty-fb', 'name: empty-fb\ndescription: test\nfallbackModels: ""');
    const { getAgentDef } = await loadModule();
    const def = getAgentDef('empty-fb', agentsDir);

    expect(def!.fallbackModels).toBeNull();
  });

  it('returns null for empty output string', async () => {
    writeAgent('empty-out', 'name: empty-out\ndescription: test\noutput: ""');
    const { getAgentDef } = await loadModule();
    const def = getAgentDef('empty-out', agentsDir);

    expect(def!.output).toBeNull();
  });

  it('single-item fallbackModels returns array with one element', async () => {
    writeAgent('single-fb', 'name: single-fb\ndescription: test\nfallbackModels: gpt-4o');
    const { getAgentDef } = await loadModule();
    const def = getAgentDef('single-fb', agentsDir);

    expect(def!.fallbackModels).toEqual(['gpt-4o']);
  });

  it('thinking is case-insensitive', async () => {
    writeAgent('case-think', 'name: case-think\ndescription: test\nthinking: HIGH');
    const { getAgentDef } = await loadModule();
    const def = getAgentDef('case-think', agentsDir);

    expect(def!.thinking).toBe('high');
  });
});

// ==========================================================================
// formatAgentCatalogForPrompt
// ==========================================================================

describe('formatAgentCatalogForPrompt', () => {
  it('includes thinking in XML when set', async () => {
    writeAgent('thinker', 'name: thinker\ndescription: Thinks\nthinking: high');
    const { loadAgentCatalog, formatAgentCatalogForPrompt } = await loadModule();
    const agents = loadAgentCatalog(agentsDir);
    const xml = formatAgentCatalogForPrompt(agents);

    expect(xml).toContain('<thinking>high</thinking>');
  });

  it('includes fallbackModels in XML when set', async () => {
    writeAgent(
      'fallback',
      'name: fallback\ndescription: Falls back\nfallbackModels: model-a, model-b'
    );
    const { loadAgentCatalog, formatAgentCatalogForPrompt } = await loadModule();
    const agents = loadAgentCatalog(agentsDir);
    const xml = formatAgentCatalogForPrompt(agents);

    expect(xml).toContain('<fallbackModels>model-a, model-b</fallbackModels>');
  });

  it('omits thinking and fallbackModels from XML when not set', async () => {
    writeAgent('plain', 'name: plain\ndescription: Plain agent');
    const { loadAgentCatalog, formatAgentCatalogForPrompt } = await loadModule();
    const agents = loadAgentCatalog(agentsDir);
    const xml = formatAgentCatalogForPrompt(agents);

    expect(xml).not.toContain('<thinking>');
    expect(xml).not.toContain('<fallbackModels>');
    expect(xml).toContain('<name>plain</name>');
  });

  it('escapes XML special characters in fallbackModels', async () => {
    writeAgent(
      'xml-escape',
      'name: xml-escape\ndescription: test\nfallbackModels: model<a>, model&b'
    );
    const { loadAgentCatalog, formatAgentCatalogForPrompt } = await loadModule();
    const agents = loadAgentCatalog(agentsDir);
    const xml = formatAgentCatalogForPrompt(agents);

    expect(xml).toContain('model&lt;a&gt;');
    expect(xml).toContain('model&amp;b');
  });

  it('returns empty string for empty catalog', async () => {
    const { formatAgentCatalogForPrompt } = await loadModule();
    expect(formatAgentCatalogForPrompt([])).toBe('');
  });
});

// ==========================================================================
// loadAgentCatalog
// ==========================================================================

describe('loadAgentCatalog', () => {
  it('loads all agents from directory with extended fields', async () => {
    writeAgent('a1', 'name: a1\ndescription: Agent 1\nthinking: low');
    writeAgent('a2', 'name: a2\ndescription: Agent 2\nmaxSubagentDepth: 2');
    writeAgent('a3', 'name: a3\ndescription: Agent 3');

    const { loadAgentCatalog } = await loadModule();
    const agents = loadAgentCatalog(agentsDir);

    expect(agents).toHaveLength(3);
    expect(agents[0].thinking).toBe('low');
    expect(agents[1].maxSubagentDepth).toBe(2);
    expect(agents[2].thinking).toBeNull();
  });
});

// ==========================================================================
// IMPL-002: Folder-layout agents (WFS-agent-folder-unification)
// ==========================================================================

describe('folder-layout agents', () => {
  it('loads a folder-layout agent with all 4 files', async () => {
    writeFolderAgent(agentsDir, 'architect', {
      config: 'name: architect\ndescription: Designs systems\ntools: Read, Write\nthinking: high\n',
      agentsBody: '# Architect\n\nPlan thoughtfully.',
      soul: 'Calm. Methodical.',
      memory: 'Past decisions: keep services small.',
    });

    const { getAgentDef } = await loadModule();
    const def = getAgentDef('architect', agentsDir);

    expect(def).not.toBeNull();
    expect(def!.name).toBe('architect');
    expect(def!.description).toBe('Designs systems');
    expect(def!.tools).toEqual(['Read', 'Write']);
    expect(def!.thinking).toBe('high');
    expect(def!.body).toContain('# Architect');
    expect(def!.body).toContain('## Voice');
    expect(def!.body).toContain('Calm. Methodical.');
    expect(def!.body).toContain('## Memory');
    expect(def!.body).toContain('keep services small');
  });

  it('loads a folder-layout agent without optional SOUL/MEMORY', async () => {
    writeFolderAgent(agentsDir, 'minimal', {
      config: 'name: minimal\ndescription: Bare minimum\n',
      agentsBody: 'Hello world',
    });

    const { getAgentDef } = await loadModule();
    const def = getAgentDef('minimal', agentsDir);

    expect(def).not.toBeNull();
    expect(def!.name).toBe('minimal');
    expect(def!.body).toBe('Hello world');
    expect(def!.body).not.toContain('## Voice');
    expect(def!.body).not.toContain('## Memory');
    expect(def!.tools).toBeNull();
  });

  it('skips folders missing AGENTS.md', async () => {
    const folderDir = join(agentsDir, 'half-built');
    mkdirSync(folderDir, { recursive: true });
    writeFileSync(join(folderDir, 'config.yaml'), 'name: half\ndescription: incomplete\n');
    // No AGENTS.md

    const { loadAgentCatalog } = await loadModule();
    const catalog = loadAgentCatalog(agentsDir);
    expect(catalog.find((a: { name: string }) => a.name === 'half')).toBeUndefined();
  });

  it('skips folders missing config.yaml', async () => {
    const folderDir = join(agentsDir, 'no-config');
    mkdirSync(folderDir, { recursive: true });
    writeFileSync(join(folderDir, 'AGENTS.md'), 'body');
    // No config.yaml

    const { loadAgentCatalog } = await loadModule();
    const catalog = loadAgentCatalog(agentsDir);
    expect(catalog.find((a: { name: string }) => a.name === 'no-config')).toBeUndefined();
  });

  it('parses extended config.yaml fields (snake_case + camelCase)', async () => {
    writeFolderAgent(agentsDir, 'rich', {
      config: [
        'name: rich',
        'description: Rich agent',
        'tools: [Read, Write, Bash]',
        'thinking: medium',
        'fallback_models: [gpt-4o, claude-haiku]',
        'output: result.md',
        'default_reads: [README.md, CLAUDE.md]',
        'default_progress: true',
        'max_subagent_depth: 5',
        'color: gold',
      ].join('\n'),
    });

    const { getAgentDef } = await loadModule();
    const def = getAgentDef('rich', agentsDir);

    expect(def!.tools).toEqual(['Read', 'Write', 'Bash']);
    expect(def!.thinking).toBe('medium');
    expect(def!.fallbackModels).toEqual(['gpt-4o', 'claude-haiku']);
    expect(def!.output).toBe('result.md');
    expect(def!.defaultReads).toEqual(['README.md', 'CLAUDE.md']);
    expect(def!.defaultProgress).toBe(true);
    expect(def!.maxSubagentDepth).toBe(5);
    expect(def!.color).toBe('gold');
  });
});

// ==========================================================================
// IMPL-002: Mixed folder + legacy single-file directories
// ==========================================================================

describe('mixed folder + legacy directories', () => {
  it('returns merged catalog with both folder and legacy agents', async () => {
    writeFolderAgent(agentsDir, 'folder-one', {
      config: 'name: folder-one\ndescription: Folder agent\n',
    });
    writeAgent('legacy-one', 'name: legacy-one\ndescription: Legacy agent');

    const { loadAgentCatalog } = await loadModule();
    const catalog = loadAgentCatalog(agentsDir);

    const names = catalog.map((a: { name: string }) => a.name).sort();
    expect(names).toEqual(['folder-one', 'legacy-one']);
  });

  it('folder layout wins over legacy single-file for same slug', async () => {
    // Both forms exist for the same slug — folder must win per D1.
    writeFolderAgent(agentsDir, 'duplicate', {
      config: 'name: duplicate\ndescription: From folder\n',
      agentsBody: 'FOLDER BODY',
    });
    writeAgent(
      'duplicate',
      'name: duplicate\ndescription: From legacy file',
      'LEGACY BODY'
    );

    const { getAgentDef } = await loadModule();
    const def = getAgentDef('duplicate', agentsDir);

    expect(def!.description).toBe('From folder');
    expect(def!.body).toContain('FOLDER BODY');
    expect(def!.body).not.toContain('LEGACY BODY');
  });

  it('catalog dedupes by name when folder + legacy collide', async () => {
    writeFolderAgent(agentsDir, 'shared', {
      config: 'name: shared\ndescription: Shared agent (folder)\n',
    });
    writeAgent('shared', 'name: shared\ndescription: Shared agent (legacy)');

    const { loadAgentCatalog } = await loadModule();
    const catalog = loadAgentCatalog(agentsDir);

    expect(catalog.filter((a: { name: string }) => a.name === 'shared')).toHaveLength(1);
    expect(catalog[0].description).toBe('Shared agent (folder)');
  });
});

// ==========================================================================
// IMPL-002: D9 — getAgentDefForSubagent strips SOUL+MEMORY
// ==========================================================================

describe('D9: getAgentDefForSubagent', () => {
  it('drops SOUL and MEMORY from body for folder-layout agent', async () => {
    writeFolderAgent(agentsDir, 'speaker', {
      config: 'name: speaker\ndescription: A persona-rich agent\n',
      agentsBody: 'Core instructions for speaker.',
      soul: 'Warm. Witty.',
      memory: 'Remembers: user prefers brevity.',
    });

    const { getAgentDef, getAgentDefForSubagent } = await loadModule();
    const topLevel = getAgentDef('speaker', agentsDir);
    const subagent = getAgentDefForSubagent('speaker', agentsDir);

    expect(topLevel!.body).toContain('## Voice');
    expect(topLevel!.body).toContain('Warm. Witty.');
    expect(topLevel!.body).toContain('## Memory');

    expect(subagent!.body).toBe('Core instructions for speaker.');
    expect(subagent!.body).not.toContain('## Voice');
    expect(subagent!.body).not.toContain('Warm. Witty.');
    expect(subagent!.body).not.toContain('## Memory');
    expect(subagent!.body).not.toContain('user prefers brevity');
  });

  it('returns identical body for legacy single-file agents (no-op filter)', async () => {
    writeAgent(
      'old-style',
      'name: old-style\ndescription: Legacy agent\ntools: Read',
      'Just a body — no SOUL/MEMORY exists.'
    );

    const { getAgentDef, getAgentDefForSubagent } = await loadModule();
    const topLevel = getAgentDef('old-style', agentsDir);
    const subagent = getAgentDefForSubagent('old-style', agentsDir);

    expect(topLevel!.body).toBe(subagent!.body);
    expect(topLevel!.body).toBe('Just a body — no SOUL/MEMORY exists.');
  });

  it('preserves all other AgentDef fields (name, tools, thinking)', async () => {
    writeFolderAgent(agentsDir, 'preserved', {
      config: 'name: preserved\ndescription: Preserve fields\ntools: [Read]\nthinking: low\n',
      soul: 'voice',
    });

    const { getAgentDefForSubagent } = await loadModule();
    const def = getAgentDefForSubagent('preserved', agentsDir);

    expect(def!.name).toBe('preserved');
    expect(def!.tools).toEqual(['Read']);
    expect(def!.thinking).toBe('low');
    expect(def!.description).toBe('Preserve fields');
  });

  it('returns null for unknown agent', async () => {
    const { getAgentDefForSubagent } = await loadModule();
    expect(getAgentDefForSubagent('nonexistent', agentsDir)).toBeNull();
  });

  it('rejects path-traversal slugs (defense in depth)', async () => {
    writeFolderAgent(agentsDir, 'safe', {
      config: 'name: safe\ndescription: ok\n',
    });

    const { getAgentDefForSubagent } = await loadModule();
    expect(getAgentDefForSubagent('../safe', agentsDir)).toBeNull();
    expect(getAgentDefForSubagent('./safe', agentsDir)).toBeNull();
    expect(getAgentDefForSubagent('foo/bar', agentsDir)).toBeNull();
    expect(getAgentDefForSubagent('foo\\bar', agentsDir)).toBeNull();
  });
});

// ==========================================================================
// Subagent-dispatch fix: getAgentDefForSubagent must resolve via the THREADED
// additionalAgentsDirs (plugin staging + vault), not the clobberable
// module-global _cachedAdditionalDirs. A no-extras loadAgentCatalog(agentsDir)
// call (agents_list / agent_info / buildCompactAgentList) resets the cache to
// null; before this fix a plugin- or vault-ONLY subagent then dispatched as
// "not found". Surfaced live by the dual-engine plugin e2e (2026-06-16).
// ==========================================================================

describe('getAgentDefForSubagent — threaded additionalAgentsDirs survive a cache clobber', () => {
  it('resolves an extra-dir-only subagent after a no-extras loadAgentCatalog clobbers the cache', async () => {
    // builtin keeper so the catalog is non-empty
    writeAgent('keeper', 'name: keeper\ndescription: keep');
    // extra dir = plugin staging / vault layer; the agent exists ONLY here
    const extraDir = join(tempDir, 'extra-agents');
    mkdirSync(extraDir, { recursive: true });
    writeFolderAgent(extraDir, 'plug__probe', {
      config: 'name: "plug__probe"\ndescription: "Plugin probe"\nvisibility: "subagent"\n',
      agentsBody: 'Probe body.',
    });

    const { loadAgentCatalog, getAgentDefForSubagent } = await loadModule();

    // 1. Full load populates _cachedAdditionalDirs with the extra dir.
    const full = loadAgentCatalog(agentsDir, { additionalAgentsDirs: [extraDir] });
    expect(full.some((a) => a.slug === 'plug__probe')).toBe(true);

    // 2. A no-extras call (agents_list / agent_info) resets the cache to null.
    loadAgentCatalog(agentsDir);

    // 3. Cache-only resolution can no longer find it (documents the bug).
    expect(getAgentDefForSubagent('plug__probe', agentsDir)).toBeNull();

    // 4. FIX: threading the explicit dirs resolves it deterministically.
    const def = getAgentDefForSubagent('plug__probe', agentsDir, [extraDir]);
    expect(def).not.toBeNull();
    expect(def!.slug).toBe('plug__probe');
    expect(def!.body).toBe('Probe body.');
  });

  it('threaded dir overrides a same-slug builtin; empty array falls back to builtin', async () => {
    writeFolderAgent(agentsDir, 'dup', {
      config: 'name: "dup"\ndescription: "builtin dup"\nvisibility: "subagent"\n',
      agentsBody: 'BUILTIN_BODY',
    });
    const extraDir = join(tempDir, 'extra2');
    mkdirSync(extraDir, { recursive: true });
    writeFolderAgent(extraDir, 'dup', {
      config: 'name: "dup"\ndescription: "override dup"\nvisibility: "subagent"\n',
      agentsBody: 'OVERRIDE_BODY',
    });

    const { getAgentDefForSubagent } = await loadModule();

    // Threaded extra dir wins (last-wins precedence).
    expect(getAgentDefForSubagent('dup', agentsDir, [extraDir])!.body).toBe('OVERRIDE_BODY');
    // Empty/undefined threaded set → backward-compatible builtin fallback.
    expect(getAgentDefForSubagent('dup', agentsDir, [])!.body).toBe('BUILTIN_BODY');
    expect(getAgentDefForSubagent('dup', agentsDir)!.body).toBe('BUILTIN_BODY');
  });
});

// ==========================================================================
// IMPL-002: D4 — vault dir overrides built-in dir
// ==========================================================================

describe('D4: vault overrides built-in', () => {
  it('vault folder-agent overrides built-in folder-agent of same name', async () => {
    const vaultDir = join(tempDir, 'vault-agents');
    mkdirSync(vaultDir, { recursive: true });

    writeFolderAgent(agentsDir, 'shared', {
      config: 'name: shared\ndescription: Built-in version\n',
      agentsBody: 'BUILTIN',
    });
    writeFolderAgent(vaultDir, 'shared', {
      config: 'name: shared\ndescription: Vault version\n',
      agentsBody: 'VAULT',
    });

    const { loadAgentCatalog, getAgentDef } = await loadModule();
    const catalog = loadAgentCatalog(agentsDir, { additionalAgentsDirs: [vaultDir] });

    expect(catalog.filter((a: { name: string }) => a.name === 'shared')).toHaveLength(1);
    const def = getAgentDef('shared', agentsDir);
    expect(def!.description).toBe('Vault version');
    expect(def!.body).toContain('VAULT');
    expect(def!.body).not.toContain('BUILTIN');
  });

  it('vault folder-agent overrides built-in legacy single-file agent', async () => {
    const vaultDir = join(tempDir, 'vault-agents');
    mkdirSync(vaultDir, { recursive: true });

    writeAgent('crossover', 'name: crossover\ndescription: Built-in legacy', 'LEGACY BODY');
    writeFolderAgent(vaultDir, 'crossover', {
      config: 'name: crossover\ndescription: Vault folder\n',
      agentsBody: 'VAULT FOLDER BODY',
    });

    const { loadAgentCatalog, getAgentDef } = await loadModule();
    loadAgentCatalog(agentsDir, { additionalAgentsDirs: [vaultDir] });
    const def = getAgentDef('crossover', agentsDir);

    expect(def!.description).toBe('Vault folder');
    expect(def!.body).toContain('VAULT FOLDER BODY');
  });

  it('built-in agent is used when not in vault', async () => {
    const vaultDir = join(tempDir, 'vault-agents');
    mkdirSync(vaultDir, { recursive: true });

    writeFolderAgent(agentsDir, 'only-builtin', {
      config: 'name: only-builtin\ndescription: Only in built-in\n',
    });
    // vaultDir is empty

    const { loadAgentCatalog, getAgentDef } = await loadModule();
    loadAgentCatalog(agentsDir, { additionalAgentsDirs: [vaultDir] });
    const def = getAgentDef('only-builtin', agentsDir);

    expect(def).not.toBeNull();
    expect(def!.description).toBe('Only in built-in');
  });
});

// ==========================================================================
// IMPL-002: Cache invalidation on path changes
// ==========================================================================

describe('cache invalidation', () => {
  it('rebuilds cache when additionalAgentsDirs changes', async () => {
    const vaultA = join(tempDir, 'vault-a');
    const vaultB = join(tempDir, 'vault-b');
    mkdirSync(vaultA, { recursive: true });
    mkdirSync(vaultB, { recursive: true });

    writeFolderAgent(agentsDir, 'base', {
      config: 'name: base\ndescription: built-in\n',
      agentsBody: 'BUILTIN',
    });
    writeFolderAgent(vaultA, 'base', {
      config: 'name: base\ndescription: vault A\n',
      agentsBody: 'VAULT A',
    });
    writeFolderAgent(vaultB, 'base', {
      config: 'name: base\ndescription: vault B\n',
      agentsBody: 'VAULT B',
    });

    const { loadAgentCatalog } = await loadModule();
    const cat1 = loadAgentCatalog(agentsDir, { additionalAgentsDirs: [vaultA] });
    expect(cat1[0].description).toBe('vault A');

    // Different vault dir should invalidate the cache.
    const cat2 = loadAgentCatalog(agentsDir, { additionalAgentsDirs: [vaultB] });
    expect(cat2[0].description).toBe('vault B');
  });

  it('clearAgentCache forces re-scan', async () => {
    writeFolderAgent(agentsDir, 'init', {
      config: 'name: init\ndescription: First version\n',
    });

    const { loadAgentCatalog, clearAgentCache } = await loadModule();
    const cat1 = loadAgentCatalog(agentsDir);
    expect(cat1[0].description).toBe('First version');

    // Update config on disk.
    writeFolderAgent(agentsDir, 'init', {
      config: 'name: init\ndescription: Second version\n',
    });

    // Without clearing, the cache returns the stale entry.
    const cat2 = loadAgentCatalog(agentsDir);
    expect(cat2[0].description).toBe('First version');

    clearAgentCache();
    const cat3 = loadAgentCatalog(agentsDir);
    expect(cat3[0].description).toBe('Second version');
  });
});
