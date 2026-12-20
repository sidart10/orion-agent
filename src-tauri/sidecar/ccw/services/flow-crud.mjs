/**
 * CCW Flow CRUD Service
 *
 * Vault-aware CRUD operations for CCW flow definitions.
 * Flows are stored as JSON files at .orion/ccw/projects/{id}/flows/{flowId}.json.
 *
 * Ported from CCW orchestrator-routes.ts (flow storage helpers + route handlers).
 * Adapted for Orion Agent vault-aware storage via getCcwProjectPaths.
 */

import { existsSync } from 'fs';
import { readFile, writeFile, readdir, unlink } from 'fs/promises';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { getCcwProjectPaths, getCcwProjectPathsForRead, ensureCcwDir } from '../config/paths.mjs';

// ── ID Generation ───────────────────────────────────────────────────────

/**
 * Generate a unique flow ID.
 * Format: flow-{timestamp}-{random8hex}
 *
 * @returns {string}
 */
function generateFlowId() {
  const timestamp = new Date().toISOString().replace(/[-:]/g, '').split('.')[0];
  const random = randomUUID().slice(0, 8);
  return `flow-${timestamp}-${random}`;
}

// ── Validation ──────────────────────────────────────────────────────────

/**
 * Validate flow ID format to prevent path traversal.
 *
 * @param {string} id
 * @returns {boolean}
 */
export function isValidFlowId(id) {
  if (!id || typeof id !== 'string') return false;
  // Block path traversal attempts and null bytes
  if (id.includes('/') || id.includes('\\') || id === '..' || id === '.') return false;
  if (id.includes('\0')) return false;
  // Must start with 'flow-'
  if (!id.startsWith('flow-')) return false;
  return true;
}

// ── CRUD Operations ─────────────────────────────────────────────────────

/**
 * Create a new flow definition and persist it to storage.
 *
 * @param {string} projectPath - Absolute path to the user's project
 * @param {object} flowDef - Flow definition
 * @param {string} flowDef.name - Flow name (required, non-empty)
 * @param {string} [flowDef.description] - Flow description
 * @param {string} [flowDef.version] - Version string (default '1.0.0')
 * @param {Array} [flowDef.nodes] - Flow nodes
 * @param {Array} [flowDef.edges] - Flow edges
 * @param {object} [flowDef.variables] - Flow variables
 * @param {object} [flowDef.metadata] - Flow metadata
 * @returns {Promise<object|null>} Created flow or null on failure
 */
export async function createFlow(projectPath, flowDef) {
  // Validate name
  if (!flowDef || !flowDef.name || typeof flowDef.name !== 'string' || flowDef.name.trim().length === 0) {
    return null;
  }

  const paths = getCcwProjectPaths(projectPath);
  if (!paths) return null;

  const flowId = generateFlowId();
  const now = new Date().toISOString();

  const flow = {
    id: flowId,
    name: flowDef.name.trim(),
    description: flowDef.description != null ? String(flowDef.description).trim() : '',
    version: flowDef.version || '1.0.0',
    created_at: now,
    updated_at: now,
    nodes: flowDef.nodes || [],
    edges: flowDef.edges || [],
    variables: flowDef.variables || {},
    metadata: flowDef.metadata || { source: 'local' },
  };

  try {
    ensureCcwDir(paths.flows);
    const filePath = join(paths.flows, `${flowId}.json`);
    await writeFile(filePath, JSON.stringify(flow, null, 2), 'utf-8');
    return flow;
  } catch {
    return null;
  }
}

/**
 * Read a single flow by ID.
 *
 * @param {string} projectPath - Absolute path to the user's project
 * @param {string} flowId - Flow ID
 * @returns {Promise<object|null>} Flow object or null
 */
export async function getFlow(projectPath, flowId) {
  if (!isValidFlowId(flowId)) return null;

  // Try write path first, then read fallback
  const writePaths = getCcwProjectPaths(projectPath);
  const readPaths = getCcwProjectPathsForRead(projectPath);

  for (const paths of [writePaths, readPaths]) {
    if (!paths) continue;
    const filePath = join(paths.flows, `${flowId}.json`);

    if (existsSync(filePath)) {
      try {
        const content = await readFile(filePath, 'utf-8');
        return JSON.parse(content);
      } catch {
        continue;
      }
    }
  }

  return null;
}

/**
 * List all flows for a project, sorted by updated_at (most recent first).
 *
 * @param {string} projectPath - Absolute path to the user's project
 * @returns {Promise<Array>} Array of flow objects
 */
export async function listFlows(projectPath) {
  // Try write paths first, then read fallback
  const writePaths = getCcwProjectPaths(projectPath);
  const readPaths = getCcwProjectPathsForRead(projectPath);

  for (const paths of [writePaths, readPaths]) {
    if (!paths) continue;
    if (!existsSync(paths.flows)) continue;

    try {
      const files = await readdir(paths.flows);
      const flowFiles = files.filter(f => f.endsWith('.json'));

      const flows = [];
      for (const file of flowFiles) {
        try {
          const content = await readFile(join(paths.flows, file), 'utf-8');
          const flow = JSON.parse(content);
          if (flow && flow.id) {
            flows.push(flow);
          }
        } catch {
          // Skip invalid files
        }
      }

      // Sort by updated_at (most recent first)
      flows.sort((a, b) =>
        new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()
      );

      return flows;
    } catch {
      continue;
    }
  }

  return [];
}

/**
 * Update a flow by merging partial updates.
 * Bumps updated_at automatically.
 *
 * @param {string} projectPath - Absolute path to the user's project
 * @param {string} flowId - Flow ID to update
 * @param {object} updates - Partial flow fields to merge
 * @returns {Promise<object|null>} Updated flow or null on failure
 */
export async function updateFlow(projectPath, flowId, updates) {
  if (!isValidFlowId(flowId)) return null;

  const paths = getCcwProjectPaths(projectPath);
  if (!paths) return null;

  const filePath = join(paths.flows, `${flowId}.json`);
  if (!existsSync(filePath)) return null;

  try {
    const content = await readFile(filePath, 'utf-8');
    const flow = JSON.parse(content);

    // Apply updates selectively
    if (updates.name !== undefined) {
      if (typeof updates.name !== 'string' || updates.name.trim().length === 0) {
        return null;
      }
      flow.name = updates.name.trim();
    }
    if (updates.description !== undefined) {
      flow.description = typeof updates.description === 'string' ? updates.description.trim() : '';
    }
    if (updates.version !== undefined) {
      flow.version = updates.version;
    }
    if (updates.nodes !== undefined) {
      flow.nodes = updates.nodes;
    }
    if (updates.edges !== undefined) {
      flow.edges = updates.edges;
    }
    if (updates.variables !== undefined) {
      flow.variables = updates.variables || {};
    }
    if (updates.metadata !== undefined) {
      flow.metadata = { ...flow.metadata, ...updates.metadata };
    }

    flow.updated_at = new Date().toISOString();

    await writeFile(filePath, JSON.stringify(flow, null, 2), 'utf-8');
    return flow;
  } catch {
    return null;
  }
}

/**
 * Delete a flow by ID.
 *
 * @param {string} projectPath - Absolute path to the user's project
 * @param {string} flowId - Flow ID to delete
 * @returns {Promise<boolean>} true if deleted, false if not found or error
 */
export async function deleteFlow(projectPath, flowId) {
  if (!isValidFlowId(flowId)) return false;

  const paths = getCcwProjectPaths(projectPath);
  if (!paths) return false;

  const filePath = join(paths.flows, `${flowId}.json`);
  if (!existsSync(filePath)) return false;

  try {
    await unlink(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Duplicate a flow with a new ID and optional custom name.
 *
 * @param {string} projectPath - Absolute path to the user's project
 * @param {string} flowId - ID of the flow to duplicate
 * @param {string} [newName] - Custom name for the copy (default: "{original} (Copy)")
 * @returns {Promise<object|null>} The duplicated flow or null on failure
 */
export async function duplicateFlow(projectPath, flowId, newName) {
  if (!isValidFlowId(flowId)) return null;

  const paths = getCcwProjectPaths(projectPath);
  if (!paths) return null;

  const original = await getFlow(projectPath, flowId);
  if (!original) return null;

  const newFlowId = generateFlowId();
  const now = new Date().toISOString();

  const duplicated = {
    ...original,
    id: newFlowId,
    name: newName ? newName.trim() : `${original.name} (Copy)`,
    created_at: now,
    updated_at: now,
    metadata: {
      ...original.metadata,
      source: 'local',
    },
  };

  try {
    ensureCcwDir(paths.flows);
    const filePath = join(paths.flows, `${newFlowId}.json`);
    await writeFile(filePath, JSON.stringify(duplicated, null, 2), 'utf-8');
    return duplicated;
  } catch {
    return null;
  }
}
