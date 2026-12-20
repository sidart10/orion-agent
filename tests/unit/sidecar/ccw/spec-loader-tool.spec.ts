/**
 * CCW Spec Loader Tool Tests
 *
 * Tests for ccw/tools/spec-loader.mjs MCP tool.
 * Operations: load, list, validate, search
 *
 * Spec files are YAML/JSON in project's .ccw/specs/ or specs/ or vault ccw specs dir.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync, writeFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

let getTools: (deps: any) => any[];

const TEST_DIR = join(tmpdir(), `ccw-spec-loader-test-${Date.now()}`);
const VAULT_ROOT = join(TEST_DIR, 'vault');
const PROJECT_PATH = join(TEST_DIR, 'project');

function makeDeps(overrides: Partial<Record<string, any>> = {}) {
  return {
    projectPath: PROJECT_PATH,
    log: vi.fn(),
    ...overrides,
  };
}

vi.mock('../../../../src-tauri/sidecar/lib/paths.mjs', () => ({
  getOrionHome: () => VAULT_ROOT,
  requireVaultRoot: () => VAULT_ROOT,
}));

beforeEach(async () => {
  // Clean up from previous tests to prevent file leakage
  rmSync(TEST_DIR, { recursive: true, force: true });
  mkdirSync(PROJECT_PATH, { recursive: true });
  mkdirSync(VAULT_ROOT, { recursive: true });

  const mod = await import('../../../../src-tauri/sidecar/ccw/tools/spec-loader.mjs');
  getTools = mod.getTools;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('spec-loader getTools', () => {
  it('exports a getTools function', () => {
    expect(typeof getTools).toBe('function');
  });

  it('returns an array with one tool definition', () => {
    const tools = getTools(makeDeps());
    expect(Array.isArray(tools)).toBe(true);
    expect(tools.length).toBe(1);
  });

  it('tool has correct name and shape', () => {
    const tools = getTools(makeDeps());
    const tool = tools[0];
    expect(tool.name).toBe('spec_loader');
    expect(tool.description).toContain('spec');
    expect(tool.inputSchema).toBeDefined();
    expect(typeof tool.execute).toBe('function');
  });
});

describe('spec_loader: list', () => {
  it('returns empty list when no spec directories exist', async () => {
    const tools = getTools(makeDeps());
    const tool = tools[0];

    const result = await tool.execute({ action: 'list' });
    const parsed = JSON.parse(result.text);

    expect(parsed.specs).toBeDefined();
    expect(Array.isArray(parsed.specs)).toBe(true);
    expect(parsed.specs.length).toBe(0);
    expect(parsed.count).toBe(0);
  });

  it('lists JSON spec files from .ccw/specs/', async () => {
    const specsDir = join(PROJECT_PATH, '.ccw', 'specs');
    mkdirSync(specsDir, { recursive: true });

    writeFileSync(join(specsDir, 'workflow-a.json'), JSON.stringify({
      name: 'Workflow A',
      version: '1.0.0',
      description: 'A test workflow',
      steps: [{ prompt: 'Do something' }],
    }));

    const tools = getTools(makeDeps());
    const tool = tools[0];

    const result = await tool.execute({ action: 'list' });
    const parsed = JSON.parse(result.text);

    expect(parsed.specs.length).toBe(1);
    expect(parsed.specs[0].name).toBe('workflow-a');
    expect(parsed.specs[0].specName).toBe('Workflow A');
    expect(parsed.specs[0].stepCount).toBe(1);
  });

  it('lists specs from project specs/ directory too', async () => {
    const specsDir = join(PROJECT_PATH, 'specs');
    mkdirSync(specsDir, { recursive: true });

    writeFileSync(join(specsDir, 'build-pipeline.json'), JSON.stringify({
      name: 'Build Pipeline',
      version: '2.0.0',
      steps: [{ prompt: 'Build' }, { prompt: 'Test' }],
    }));

    const tools = getTools(makeDeps());
    const tool = tools[0];

    const result = await tool.execute({ action: 'list' });
    const parsed = JSON.parse(result.text);

    expect(parsed.specs.length).toBe(1);
    expect(parsed.specs[0].stepCount).toBe(2);
  });
});

describe('spec_loader: load', () => {
  it('loads a spec by direct path', async () => {
    const specsDir = join(PROJECT_PATH, '.ccw', 'specs');
    mkdirSync(specsDir, { recursive: true });

    const specPath = join(specsDir, 'my-workflow.json');
    writeFileSync(specPath, JSON.stringify({
      name: 'My Workflow',
      version: '1.0.0',
      description: 'Test spec',
      steps: [{ prompt: 'Step 1' }],
    }));

    const tools = getTools(makeDeps());
    const tool = tools[0];

    const result = await tool.execute({ action: 'load', path: specPath });
    const parsed = JSON.parse(result.text);

    expect(parsed.error).toBeUndefined();
    expect(parsed.name).toBe('My Workflow');
    expect(parsed.steps).toHaveLength(1);
  });

  it('loads a spec by name search', async () => {
    const specsDir = join(PROJECT_PATH, '.ccw', 'specs');
    mkdirSync(specsDir, { recursive: true });

    writeFileSync(join(specsDir, 'deploy.json'), JSON.stringify({
      name: 'Deploy Spec',
      version: '1.0.0',
      steps: [{ prompt: 'Deploy to staging' }],
    }));

    const tools = getTools(makeDeps());
    const tool = tools[0];

    const result = await tool.execute({ action: 'load', name: 'deploy' });
    const parsed = JSON.parse(result.text);

    expect(parsed.name).toBe('Deploy Spec');
  });

  it('returns error for non-existent spec path', async () => {
    const tools = getTools(makeDeps());
    const tool = tools[0];

    const result = await tool.execute({ action: 'load', path: '/nonexistent/path.json' });
    const parsed = JSON.parse(result.text);

    expect(parsed.error).toBeDefined();
  });

  it('returns error when neither path nor name provided', async () => {
    const tools = getTools(makeDeps());
    const tool = tools[0];

    const result = await tool.execute({ action: 'load' });
    const parsed = JSON.parse(result.text);

    expect(parsed.error).toBeDefined();
  });
});

describe('spec_loader: validate', () => {
  it('validates a well-formed spec', async () => {
    const specsDir = join(PROJECT_PATH, '.ccw', 'specs');
    mkdirSync(specsDir, { recursive: true });

    const specPath = join(specsDir, 'valid.json');
    writeFileSync(specPath, JSON.stringify({
      name: 'Valid Spec',
      version: '1.0.0',
      steps: [{ prompt: 'Do something' }],
    }));

    const tools = getTools(makeDeps());
    const tool = tools[0];

    const result = await tool.execute({ action: 'validate', path: specPath });
    const parsed = JSON.parse(result.text);

    expect(parsed.valid).toBe(true);
    expect(parsed.errors).toHaveLength(0);
  });

  it('reports errors for spec missing required fields', async () => {
    const specsDir = join(PROJECT_PATH, '.ccw', 'specs');
    mkdirSync(specsDir, { recursive: true });

    const specPath = join(specsDir, 'invalid.json');
    writeFileSync(specPath, JSON.stringify({
      description: 'No name or version or steps',
    }));

    const tools = getTools(makeDeps());
    const tool = tools[0];

    const result = await tool.execute({ action: 'validate', path: specPath });
    const parsed = JSON.parse(result.text);

    expect(parsed.valid).toBe(false);
    expect(parsed.errors.length).toBeGreaterThan(0);
  });

  it('returns error when neither path nor name provided', async () => {
    const tools = getTools(makeDeps());
    const tool = tools[0];

    const result = await tool.execute({ action: 'validate' });
    const parsed = JSON.parse(result.text);

    expect(parsed.error).toBeDefined();
  });
});

describe('spec_loader: search', () => {
  it('finds specs matching a keyword', async () => {
    const specsDir = join(PROJECT_PATH, '.ccw', 'specs');
    mkdirSync(specsDir, { recursive: true });

    writeFileSync(join(specsDir, 'database-migration.json'), JSON.stringify({
      name: 'Database Migration',
      version: '1.0.0',
      description: 'Migrate the database schema',
      tags: ['database', 'migration'],
      steps: [{ prompt: 'Run migrations' }],
    }));

    writeFileSync(join(specsDir, 'ui-build.json'), JSON.stringify({
      name: 'UI Build',
      version: '1.0.0',
      description: 'Build the frontend',
      tags: ['frontend'],
      steps: [{ prompt: 'npm run build' }],
    }));

    const tools = getTools(makeDeps());
    const tool = tools[0];

    const result = await tool.execute({ action: 'search', query: 'database' });
    const parsed = JSON.parse(result.text);

    expect(parsed.results).toBeDefined();
    expect(parsed.results.length).toBe(1);
    expect(parsed.results[0].specName).toBe('Database Migration');
  });

  it('returns empty results for non-matching query', async () => {
    const tools = getTools(makeDeps());
    const tool = tools[0];

    const result = await tool.execute({ action: 'search', query: 'zzzznothing' });
    const parsed = JSON.parse(result.text);

    expect(parsed.results).toBeDefined();
    expect(parsed.results.length).toBe(0);
  });

  it('returns error when query is missing', async () => {
    const tools = getTools(makeDeps());
    const tool = tools[0];

    const result = await tool.execute({ action: 'search' });
    const parsed = JSON.parse(result.text);

    expect(parsed.error).toBeDefined();
  });
});

describe('spec_loader: YAML specs', () => {
  const YAML_SPEC = [
    'name: Yaml Workflow',
    'version: 1.0.0',
    'description: A workflow defined in YAML',
    'tags:',
    '  - deployment',
    '  - yaml',
    'steps:',
    '  - prompt: First step',
    '  - prompt: Second step',
    '',
  ].join('\n');

  it('loads a .yaml spec into a structured object', async () => {
    const specsDir = join(PROJECT_PATH, '.ccw', 'specs');
    mkdirSync(specsDir, { recursive: true });

    const specPath = join(specsDir, 'yaml-workflow.yaml');
    writeFileSync(specPath, YAML_SPEC);

    const tools = getTools(makeDeps());
    const tool = tools[0];

    const result = await tool.execute({ action: 'load', path: specPath });
    const parsed = JSON.parse(result.text);

    expect(parsed.error).toBeUndefined();
    expect(parsed.name).toBe('Yaml Workflow');
    expect(parsed.steps).toHaveLength(2);
    expect(parsed._raw).toBeUndefined();
    expect(parsed._format).toBeUndefined();
  });

  it('lists .yaml specs with parsed specName and stepCount', async () => {
    const specsDir = join(PROJECT_PATH, '.ccw', 'specs');
    mkdirSync(specsDir, { recursive: true });
    writeFileSync(join(specsDir, 'yaml-workflow.yml'), YAML_SPEC);

    const tools = getTools(makeDeps());
    const tool = tools[0];

    const result = await tool.execute({ action: 'list' });
    const parsed = JSON.parse(result.text);

    expect(parsed.specs.length).toBe(1);
    expect(parsed.specs[0].specName).toBe('Yaml Workflow');
    expect(parsed.specs[0].stepCount).toBe(2);
  });

  it('validates a well-formed .yaml spec', async () => {
    const specsDir = join(PROJECT_PATH, '.ccw', 'specs');
    mkdirSync(specsDir, { recursive: true });
    const specPath = join(specsDir, 'valid.yaml');
    writeFileSync(specPath, YAML_SPEC);

    const tools = getTools(makeDeps());
    const tool = tools[0];

    const result = await tool.execute({ action: 'validate', path: specPath });
    const parsed = JSON.parse(result.text);

    expect(parsed.valid).toBe(true);
    expect(parsed.errors).toHaveLength(0);
  });

  it('searches .yaml specs by parsed keyword', async () => {
    const specsDir = join(PROJECT_PATH, '.ccw', 'specs');
    mkdirSync(specsDir, { recursive: true });
    writeFileSync(join(specsDir, 'yaml-workflow.yaml'), YAML_SPEC);

    const tools = getTools(makeDeps());
    const tool = tools[0];

    const result = await tool.execute({ action: 'search', query: 'deployment' });
    const parsed = JSON.parse(result.text);

    expect(parsed.results.length).toBe(1);
    expect(parsed.results[0].specName).toBe('Yaml Workflow');
  });

  it('returns a parse error for malformed YAML', async () => {
    const specsDir = join(PROJECT_PATH, '.ccw', 'specs');
    mkdirSync(specsDir, { recursive: true });
    const specPath = join(specsDir, 'broken.yaml');
    writeFileSync(specPath, 'name: Broken\nsteps: [unclosed');

    const tools = getTools(makeDeps());
    const tool = tools[0];

    const result = await tool.execute({ action: 'load', path: specPath });
    const parsed = JSON.parse(result.text);

    expect(parsed.error).toBeDefined();
  });
});

describe('spec_loader: path containment (security)', () => {
  it('rejects paths outside spec directories', async () => {
    const tools = getTools(makeDeps());
    const tool = tools[0];

    const result = await tool.execute({
      action: 'load',
      path: '/etc/passwd',
    });

    const parsed = JSON.parse(result.text);
    expect(parsed.error).toBeDefined();
    expect(parsed.error).toContain('outside allowed spec directories');
  });

  it('rejects relative path traversal (../)', async () => {
    const specsDir = join(PROJECT_PATH, '.ccw', 'specs');
    mkdirSync(specsDir, { recursive: true });

    const tools = getTools(makeDeps());
    const tool = tools[0];

    // Try to escape via ../ from the specs directory
    const result = await tool.execute({
      action: 'load',
      path: join(specsDir, '..', '..', '..', 'etc', 'passwd'),
    });

    const parsed = JSON.parse(result.text);
    expect(parsed.error).toBeDefined();
    expect(parsed.error).toContain('outside allowed spec directories');
  });

  it('rejects sibling directories with matching prefix (specs-evil)', async () => {
    const { writeFileSync: wfs } = await import('fs');
    // Create a sibling directory that shares a prefix with 'specs'
    const evilDir = join(PROJECT_PATH, 'specs-evil');
    mkdirSync(evilDir, { recursive: true });
    wfs(join(evilDir, 'malicious.json'), JSON.stringify({ name: 'evil' }));

    const tools = getTools(makeDeps());
    const tool = tools[0];

    const result = await tool.execute({
      action: 'load',
      path: join(evilDir, 'malicious.json'),
    });

    const parsed = JSON.parse(result.text);
    expect(parsed.error).toBeDefined();
    expect(parsed.error).toContain('outside allowed spec directories');
  });

  it('allows loading from valid spec directory', async () => {
    const specsDir = join(PROJECT_PATH, '.ccw', 'specs');
    mkdirSync(specsDir, { recursive: true });

    const { writeFileSync: wfs } = await import('fs');
    const specPath = join(specsDir, 'valid-spec.json');
    wfs(specPath, JSON.stringify({
      name: 'Valid',
      version: '1.0.0',
      steps: [{ prompt: 'test' }],
    }));

    const tools = getTools(makeDeps());
    const tool = tools[0];

    const result = await tool.execute({ action: 'load', path: specPath });
    const parsed = JSON.parse(result.text);

    expect(parsed.error).toBeUndefined();
    expect(parsed.name).toBe('Valid');
  });
});
