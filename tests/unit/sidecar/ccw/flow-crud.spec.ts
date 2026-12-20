/**
 * CCW Flow CRUD Service Tests
 *
 * Tests create, read, list, update, delete, and duplicate flow operations.
 * Follows vault-aware pattern: null-safe when no vault is active.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';

// ── Test helpers ─────────────────────────────────────────────────────────

function makeTmpDir(): string {
  const dir = join(tmpdir(), `ccw-flow-crud-test-${randomUUID().slice(0, 8)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

let mod: any;
let tmpVault: string;

beforeEach(async () => {
  vi.resetModules();
  tmpVault = makeTmpDir();
  process.env.ORION_VAULT_ROOT = tmpVault;
  mod = await import('../../../../src-tauri/sidecar/ccw/services/flow-crud.mjs');
});

afterEach(() => {
  delete process.env.ORION_VAULT_ROOT;
});

// ── createFlow ──────────────────────────────────────────────────────────

describe('createFlow', () => {
  it('creates a flow with generated ID and timestamps', async () => {
    const result = await mod.createFlow('/some/project', {
      name: 'Test Flow',
      description: 'A test',
    });

    expect(result).not.toBeNull();
    expect(result.id).toMatch(/^flow-/);
    expect(result.name).toBe('Test Flow');
    expect(result.description).toBe('A test');
    expect(result.version).toBe('1.0.0');
    expect(result.nodes).toEqual([]);
    expect(result.edges).toEqual([]);
    expect(result.variables).toEqual({});
    expect(result.created_at).toBeTruthy();
    expect(result.updated_at).toBeTruthy();
    expect(result.metadata).toEqual({ source: 'local' });
  });

  it('persists the flow as a JSON file in the flows directory', async () => {
    const result = await mod.createFlow('/some/project', {
      name: 'Persistent Flow',
    });

    // Read back the file to verify it was written
    const readBack = await mod.getFlow('/some/project', result.id);
    expect(readBack).not.toBeNull();
    expect(readBack.name).toBe('Persistent Flow');
  });

  it('accepts optional nodes, edges, variables, and metadata', async () => {
    const nodes = [{ id: 'n1', type: 'prompt-template', position: { x: 0, y: 0 }, data: { label: 'Step 1', instruction: 'Do X' } }];
    const edges = [{ id: 'e1', source: 'n1', target: 'n2' }];
    const variables = { key: 'value' };
    const metadata = { author: 'tester', tags: ['test'] };

    const result = await mod.createFlow('/some/project', {
      name: 'Full Flow',
      nodes,
      edges,
      variables,
      metadata,
    });

    expect(result.nodes).toEqual(nodes);
    expect(result.edges).toEqual(edges);
    expect(result.variables).toEqual(variables);
    expect(result.metadata).toEqual(metadata);
  });

  it('returns null when no vault is active', async () => {
    delete process.env.ORION_VAULT_ROOT;
    vi.resetModules();
    const freshMod = await import('../../../../src-tauri/sidecar/ccw/services/flow-crud.mjs');

    const result = await freshMod.createFlow('/some/project', { name: 'No Vault' });
    expect(result).toBeNull();
  });

  it('returns null when name is missing or empty', async () => {
    const r1 = await mod.createFlow('/some/project', { name: '' });
    expect(r1).toBeNull();

    const r2 = await mod.createFlow('/some/project', {});
    expect(r2).toBeNull();
  });
});

// ── getFlow ─────────────────────────────────────────────────────────────

describe('getFlow', () => {
  it('returns a flow by ID', async () => {
    const created = await mod.createFlow('/some/project', { name: 'Get Me' });
    const found = await mod.getFlow('/some/project', created.id);

    expect(found).not.toBeNull();
    expect(found.id).toBe(created.id);
    expect(found.name).toBe('Get Me');
  });

  it('returns null for non-existent flow ID', async () => {
    const result = await mod.getFlow('/some/project', 'flow-nonexistent-00000000');
    expect(result).toBeNull();
  });

  it('returns null for invalid flow ID (path traversal)', async () => {
    const result = await mod.getFlow('/some/project', '../../../etc/passwd');
    expect(result).toBeNull();
  });
});

// ── listFlows ───────────────────────────────────────────────────────────

describe('listFlows', () => {
  it('returns empty array when no flows exist', async () => {
    const result = await mod.listFlows('/some/project');
    expect(result).toEqual([]);
  });

  it('returns all flows sorted by updated_at (most recent first)', async () => {
    const f1 = await mod.createFlow('/some/project', { name: 'First' });
    // Small delay to ensure different timestamps
    await new Promise(r => setTimeout(r, 10));
    const f2 = await mod.createFlow('/some/project', { name: 'Second' });

    const list = await mod.listFlows('/some/project');
    expect(list).toHaveLength(2);
    expect(list[0].name).toBe('Second');
    expect(list[1].name).toBe('First');
  });

  it('returns empty array when no vault is active', async () => {
    delete process.env.ORION_VAULT_ROOT;
    vi.resetModules();
    const freshMod = await import('../../../../src-tauri/sidecar/ccw/services/flow-crud.mjs');

    const result = await freshMod.listFlows('/some/project');
    expect(result).toEqual([]);
  });
});

// ── updateFlow ──────────────────────────────────────────────────────────

describe('updateFlow', () => {
  it('partially updates a flow and bumps updated_at', async () => {
    const created = await mod.createFlow('/some/project', { name: 'Original' });
    const originalUpdatedAt = created.updated_at;

    await new Promise(r => setTimeout(r, 10));
    const updated = await mod.updateFlow('/some/project', created.id, { name: 'Renamed' });

    expect(updated).not.toBeNull();
    expect(updated.name).toBe('Renamed');
    expect(updated.updated_at).not.toBe(originalUpdatedAt);
  });

  it('can update nodes, edges, and variables', async () => {
    const created = await mod.createFlow('/some/project', { name: 'Updatable' });
    const newNodes = [{ id: 'n1', type: 'prompt-template', position: { x: 0, y: 0 }, data: { label: 'New', instruction: 'Do Y' } }];

    const updated = await mod.updateFlow('/some/project', created.id, { nodes: newNodes });
    expect(updated.nodes).toEqual(newNodes);
    // Original fields preserved
    expect(updated.name).toBe('Updatable');
  });

  it('returns null for non-existent flow', async () => {
    const result = await mod.updateFlow('/some/project', 'flow-nonexistent-00000000', { name: 'Nope' });
    expect(result).toBeNull();
  });

  it('returns null when no vault is active', async () => {
    delete process.env.ORION_VAULT_ROOT;
    vi.resetModules();
    const freshMod = await import('../../../../src-tauri/sidecar/ccw/services/flow-crud.mjs');

    const result = await freshMod.updateFlow('/some/project', 'flow-x', { name: 'Nope' });
    expect(result).toBeNull();
  });
});

// ── deleteFlow ──────────────────────────────────────────────────────────

describe('deleteFlow', () => {
  it('deletes an existing flow', async () => {
    const created = await mod.createFlow('/some/project', { name: 'Delete Me' });
    const deleted = await mod.deleteFlow('/some/project', created.id);
    expect(deleted).toBe(true);

    const found = await mod.getFlow('/some/project', created.id);
    expect(found).toBeNull();
  });

  it('returns false for non-existent flow', async () => {
    const result = await mod.deleteFlow('/some/project', 'flow-nonexistent-00000000');
    expect(result).toBe(false);
  });

  it('returns false when no vault is active', async () => {
    delete process.env.ORION_VAULT_ROOT;
    vi.resetModules();
    const freshMod = await import('../../../../src-tauri/sidecar/ccw/services/flow-crud.mjs');

    const result = await freshMod.deleteFlow('/some/project', 'flow-x');
    expect(result).toBe(false);
  });
});

// ── duplicateFlow ───────────────────────────────────────────────────────

describe('duplicateFlow', () => {
  it('creates a copy with a new ID and "(Copy)" suffix', async () => {
    const original = await mod.createFlow('/some/project', {
      name: 'Original',
      description: 'The original',
    });

    const copy = await mod.duplicateFlow('/some/project', original.id);
    expect(copy).not.toBeNull();
    expect(copy.id).not.toBe(original.id);
    expect(copy.id).toMatch(/^flow-/);
    expect(copy.name).toBe('Original (Copy)');
    expect(copy.description).toBe('The original');
  });

  it('uses custom name when provided', async () => {
    const original = await mod.createFlow('/some/project', { name: 'Original' });
    const copy = await mod.duplicateFlow('/some/project', original.id, 'Custom Name');

    expect(copy.name).toBe('Custom Name');
  });

  it('copies nodes, edges, and variables from original', async () => {
    const nodes = [{ id: 'n1', type: 'prompt-template', position: { x: 0, y: 0 }, data: { label: 'X', instruction: 'Do X' } }];
    const original = await mod.createFlow('/some/project', {
      name: 'With Nodes',
      nodes,
      variables: { key: 'val' },
    });

    const copy = await mod.duplicateFlow('/some/project', original.id);
    expect(copy.nodes).toEqual(nodes);
    expect(copy.variables).toEqual({ key: 'val' });
  });

  it('returns null for non-existent flow', async () => {
    const result = await mod.duplicateFlow('/some/project', 'flow-nonexistent-00000000');
    expect(result).toBeNull();
  });

  it('returns null when no vault is active', async () => {
    delete process.env.ORION_VAULT_ROOT;
    vi.resetModules();
    const freshMod = await import('../../../../src-tauri/sidecar/ccw/services/flow-crud.mjs');

    const result = await freshMod.duplicateFlow('/some/project', 'flow-x');
    expect(result).toBeNull();
  });
});

// ── isValidFlowId ───────────────────────────────────────────────────────

describe('isValidFlowId', () => {
  it('accepts valid flow IDs', () => {
    expect(mod.isValidFlowId('flow-20260321T120000-ab12cd34')).toBe(true);
    expect(mod.isValidFlowId('flow-test-123')).toBe(true);
  });

  it('rejects IDs that do not start with flow-', () => {
    expect(mod.isValidFlowId('exec-123')).toBe(false);
    expect(mod.isValidFlowId('notaflow')).toBe(false);
  });

  it('rejects path traversal patterns', () => {
    expect(mod.isValidFlowId('../etc')).toBe(false);
    expect(mod.isValidFlowId('flow-../../etc')).toBe(false);
    expect(mod.isValidFlowId('flow-\0evil')).toBe(false);
  });

  it('rejects empty/falsy values', () => {
    expect(mod.isValidFlowId('')).toBe(false);
    expect(mod.isValidFlowId(null)).toBe(false);
    expect(mod.isValidFlowId(undefined)).toBe(false);
  });
});
