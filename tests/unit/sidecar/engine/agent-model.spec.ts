/**
 * Agent Model Configuration Tests
 *
 * Tests getAgentModel() which reads per-agent model from YAML frontmatter.
 * Uses temp files with gray-matter-compatible frontmatter to avoid depending
 * on actual prompts/agents/ directory.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

// The module reads CLAUDE_CONFIG_DIR to resolve agents dir.
// We set it to a temp dir before importing.
let tempDir: string;
let agentsDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'orion-agent-model-test-'));
  agentsDir = join(tempDir, 'agents');
  require('fs').mkdirSync(agentsDir, { recursive: true });
  process.env.CLAUDE_CONFIG_DIR = tempDir;
});

afterEach(() => {
  delete process.env.CLAUDE_CONFIG_DIR;
  rmSync(tempDir, { recursive: true, force: true });
  // Reset module cache so each test gets fresh imports
  vi.resetModules();
});

async function loadModule() {
  // Dynamic import to pick up env var changes
  const mod = await import('../../../../src-tauri/sidecar/engine/agent-model.mjs');
  mod.resetAgentModelCache();
  return mod;
}

function writeAgent(name: string, frontmatter: string, body = '') {
  writeFileSync(join(agentsDir, `${name}.md`), `---\n${frontmatter}\n---\n${body}`);
}

describe('getAgentModel', () => {
  it('returns model string from agent frontmatter', async () => {
    writeAgent('test-agent', 'name: test-agent\nmodel: google/gemini-2.5-flash\ndescription: Test');
    const { getAgentModel } = await loadModule();
    expect(getAgentModel('test-agent')).toBe('google/gemini-2.5-flash');
  });

  it('returns null when agent has no model field', async () => {
    writeAgent('no-model', 'name: no-model\ndescription: Test agent without model');
    const { getAgentModel } = await loadModule();
    expect(getAgentModel('no-model')).toBeNull();
  });

  it('returns null when agent file does not exist', async () => {
    const { getAgentModel } = await loadModule();
    expect(getAgentModel('nonexistent-agent')).toBeNull();
  });

  it('returns null for null/undefined/empty input', async () => {
    const { getAgentModel } = await loadModule();
    expect(getAgentModel(null as unknown as string)).toBeNull();
    expect(getAgentModel(undefined as unknown as string)).toBeNull();
    expect(getAgentModel('')).toBeNull();
  });

  it('strips .md extension from agent name', async () => {
    writeAgent('ext-agent', 'name: ext-agent\nmodel: openai/gpt-4o');
    const { getAgentModel } = await loadModule();
    expect(getAgentModel('ext-agent.md')).toBe('openai/gpt-4o');
  });

  it('trims whitespace from model value', async () => {
    writeAgent('ws-agent', 'name: ws-agent\nmodel: "  xai/grok-3  "');
    const { getAgentModel } = await loadModule();
    expect(getAgentModel('ws-agent')).toBe('xai/grok-3');
  });

  it('returns null for empty model string', async () => {
    writeAgent('empty-model', 'name: empty-model\nmodel: ""');
    const { getAgentModel } = await loadModule();
    expect(getAgentModel('empty-model')).toBeNull();
  });

  it('returns null for non-string model value', async () => {
    writeAgent('num-model', 'name: num-model\nmodel: 42');
    const { getAgentModel } = await loadModule();
    expect(getAgentModel('num-model')).toBeNull();
  });

  it('caches results across calls', async () => {
    writeAgent('cached-agent', 'name: cached-agent\nmodel: google/gemini-2.5-pro');
    const { getAgentModel } = await loadModule();

    const result1 = getAgentModel('cached-agent');
    const result2 = getAgentModel('cached-agent');
    expect(result1).toBe('google/gemini-2.5-pro');
    expect(result2).toBe('google/gemini-2.5-pro');
  });

  it('handles malformed YAML gracefully', async () => {
    // Write invalid YAML frontmatter
    writeFileSync(
      join(agentsDir, 'bad-yaml.md'),
      '---\n: invalid: yaml: [broken\n---\nBody content'
    );
    const { getAgentModel } = await loadModule();
    // Should not throw, just return null
    expect(getAgentModel('bad-yaml')).toBeNull();
  });

  it('reads Claude model correctly', async () => {
    writeAgent('claude-agent', 'name: claude-agent\nmodel: claude-sonnet-4-6');
    const { getAgentModel } = await loadModule();
    expect(getAgentModel('claude-agent')).toBe('claude-sonnet-4-6');
  });

  it('reads Pi-prefixed model correctly', async () => {
    writeAgent('pi-agent', 'name: pi-agent\nmodel: pi:openai/gpt-4o');
    const { getAgentModel } = await loadModule();
    expect(getAgentModel('pi-agent')).toBe('pi:openai/gpt-4o');
  });
});

describe('getAgentsWithModels', () => {
  it('returns all agents that have model configured', async () => {
    writeAgent('agent-a', 'name: agent-a\nmodel: google/gemini-2.5-flash');
    writeAgent('agent-b', 'name: agent-b\ndescription: No model');
    writeAgent('agent-c', 'name: agent-c\nmodel: openai/gpt-4o');
    const { getAgentsWithModels } = await loadModule();

    const result = getAgentsWithModels();
    expect(result).toHaveLength(2);
    expect(result).toEqual(
      expect.arrayContaining([
        { agent: 'agent-a', model: 'google/gemini-2.5-flash' },
        { agent: 'agent-c', model: 'openai/gpt-4o' },
      ])
    );
  });

  it('returns empty array when no agents have models', async () => {
    writeAgent('plain-agent', 'name: plain-agent\ndescription: Just a description');
    const { getAgentsWithModels } = await loadModule();
    expect(getAgentsWithModels()).toEqual([]);
  });

  it('returns empty array when agents dir does not exist', async () => {
    rmSync(agentsDir, { recursive: true, force: true });
    const { getAgentsWithModels } = await loadModule();
    expect(getAgentsWithModels()).toEqual([]);
  });
});

describe('resetAgentModelCache', () => {
  it('clears cache so new reads pick up changes', async () => {
    writeAgent('mut-agent', 'name: mut-agent\nmodel: google/gemini-2.5-flash');
    const { getAgentModel, resetAgentModelCache } = await loadModule();

    expect(getAgentModel('mut-agent')).toBe('google/gemini-2.5-flash');

    // Overwrite agent file with different model
    writeAgent('mut-agent', 'name: mut-agent\nmodel: openai/gpt-4o');
    // Still cached
    expect(getAgentModel('mut-agent')).toBe('google/gemini-2.5-flash');

    // Clear cache
    resetAgentModelCache();
    expect(getAgentModel('mut-agent')).toBe('openai/gpt-4o');
  });
});
