/**
 * CCW Checkpoint Service
 *
 * Creates and manages session checkpoints for state preservation during
 * context compaction and workflow transitions.
 *
 * Features:
 *   - Checkpoint creation with workflow and mode state
 *   - Vault-aware storage via getCcwProjectPaths()
 *   - Automatic cleanup of old checkpoints (keeps last N, default 10)
 *   - Recovery message formatting for context injection
 *
 * Ported from CCW: ccw/src/core/services/checkpoint-service.ts
 * Adapted for Orion Agent vault-aware storage.
 */

import {
  existsSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  unlinkSync,
} from 'fs';
import { join } from 'path';
import {
  getCcwProjectPaths,
  getCcwProjectPathsForRead,
  ensureCcwDir,
} from '../config/paths.mjs';

// ── Constants ────────────────────────────────────────────────────────────

const DEFAULT_MAX_CHECKPOINTS = 10;

// ── Factory ──────────────────────────────────────────────────────────────

/**
 * Create a checkpoint service for a project.
 *
 * @param {object} opts
 * @param {string} opts.projectPath - Absolute path to the user's project
 * @param {number} [opts.maxCheckpoints=10] - Max checkpoints to keep per session
 * @param {Function} [opts.log] - Logging function
 * @returns {object} Checkpoint service API
 */
export function createCheckpointService({ projectPath, maxCheckpoints, log }) {
  const _maxCheckpoints = maxCheckpoints ?? DEFAULT_MAX_CHECKPOINTS;

  // ── Internal helpers ──────────────────────────────────────────────────

  /**
   * Get the checkpoints directory (write path, may be null).
   */
  function _getCheckpointsDir() {
    const paths = getCcwProjectPaths(projectPath);
    return paths ? paths.checkpoints : null;
  }

  /**
   * Get the checkpoints directory (read path, always returns a path).
   */
  function _getCheckpointsDirForRead() {
    const paths = getCcwProjectPathsForRead(projectPath);
    return paths.checkpoints;
  }

  /**
   * Generate a unique checkpoint ID from session ID and timestamp.
   */
  function _generateCheckpointId(sessionId, timestamp) {
    const safeTimestamp = timestamp.replace(/[:.]/g, '-').substring(0, 19);
    return `${safeTimestamp}-${sessionId.substring(0, 8)}`;
  }

  // ── Public API ────────────────────────────────────────────────────────

  /**
   * Create a checkpoint object (does NOT persist — call saveCheckpoint).
   *
   * @param {string} sessionId
   * @param {string} trigger - 'manual' | 'auto' | 'compact' | 'mode-switch' | 'session-end'
   * @param {object} [opts]
   * @param {object|null} [opts.workflowState]
   * @param {object} [opts.modeStates]
   * @param {object|null} [opts.memoryContext]
   * @param {object} [opts.todoSummary]
   * @returns {object} Checkpoint object
   */
  function createCheckpoint(sessionId, trigger, opts) {
    const timestamp = new Date().toISOString();
    const checkpointId = _generateCheckpointId(sessionId, timestamp);

    return {
      id: checkpointId,
      created_at: timestamp,
      trigger,
      session_id: sessionId,
      project_path: projectPath,
      workflow_state: opts?.workflowState ?? null,
      mode_states: opts?.modeStates ?? {},
      memory_context: opts?.memoryContext ?? null,
      todo_summary: opts?.todoSummary ?? undefined,
    };
  }

  /**
   * Save a checkpoint to disk.
   *
   * @param {object} checkpoint
   * @returns {string|null} Checkpoint ID, or null if vault unavailable
   */
  function saveCheckpoint(checkpoint) {
    const checkpointsDir = _getCheckpointsDir();
    if (!checkpointsDir) {
      log?.('[ccw:checkpoint] No vault active — skipping checkpoint save');
      return null;
    }

    try {
      ensureCcwDir(checkpointsDir);
      const filepath = join(checkpointsDir, `${checkpoint.id}.json`);
      writeFileSync(filepath, JSON.stringify(checkpoint, null, 2), 'utf-8');
      log?.(`[ccw:checkpoint] Saved checkpoint ${checkpoint.id}`);

      // Clean up old checkpoints
      cleanupOldCheckpoints(checkpoint.session_id);

      return checkpoint.id;
    } catch (err) {
      log?.(`[ccw:checkpoint] Error saving checkpoint: ${err?.message || err}`);
      return null;
    }
  }

  /**
   * Load a checkpoint from disk.
   *
   * @param {string} checkpointId
   * @returns {object|null} Checkpoint or null
   */
  function loadCheckpoint(checkpointId) {
    const checkpointsDir = _getCheckpointsDirForRead();
    const filepath = join(checkpointsDir, `${checkpointId}.json`);

    if (!existsSync(filepath)) {
      return null;
    }

    try {
      const content = readFileSync(filepath, 'utf-8');
      return JSON.parse(content);
    } catch (err) {
      log?.(`[ccw:checkpoint] Error loading checkpoint ${checkpointId}: ${err?.message || err}`);
      return null;
    }
  }

  /**
   * List checkpoints, optionally filtered by session.
   *
   * @param {string} [sessionId] - Filter by session ID
   * @returns {Array<{ id: string, created_at: string, session_id: string, trigger: string, path: string }>}
   */
  function listCheckpoints(sessionId) {
    const checkpointsDir = _getCheckpointsDirForRead();
    if (!existsSync(checkpointsDir)) {
      return [];
    }

    try {
      const files = readdirSync(checkpointsDir)
        .filter(f => f.endsWith('.json'));

      const checkpoints = [];

      for (const filename of files) {
        try {
          const filepath = join(checkpointsDir, filename);
          const content = readFileSync(filepath, 'utf-8');
          const checkpoint = JSON.parse(content);

          // Filter by session if provided
          if (sessionId && checkpoint.session_id !== sessionId) {
            continue;
          }

          checkpoints.push({
            id: checkpoint.id,
            created_at: checkpoint.created_at,
            session_id: checkpoint.session_id,
            trigger: checkpoint.trigger,
            path: filepath,
          });
        } catch {
          // Skip invalid checkpoint files
        }
      }

      // Sort newest first
      checkpoints.sort((a, b) =>
        new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
      );

      return checkpoints;
    } catch (err) {
      log?.(`[ccw:checkpoint] Error listing checkpoints: ${err?.message || err}`);
      return [];
    }
  }

  /**
   * Get the most recent checkpoint for a session.
   *
   * @param {string} sessionId
   * @returns {object|null}
   */
  function getLatestCheckpoint(sessionId) {
    const list = listCheckpoints(sessionId);
    if (list.length === 0) return null;
    return loadCheckpoint(list[0].id);
  }

  /**
   * Delete a specific checkpoint.
   *
   * @param {string} checkpointId
   * @returns {boolean}
   */
  function deleteCheckpoint(checkpointId) {
    const checkpointsDir = _getCheckpointsDir();
    if (!checkpointsDir) return false;

    const filepath = join(checkpointsDir, `${checkpointId}.json`);
    if (!existsSync(filepath)) return false;

    try {
      unlinkSync(filepath);
      log?.(`[ccw:checkpoint] Deleted checkpoint ${checkpointId}`);
      return true;
    } catch (err) {
      log?.(`[ccw:checkpoint] Error deleting checkpoint ${checkpointId}: ${err?.message || err}`);
      return false;
    }
  }

  /**
   * Clean up old checkpoints for a session, keeping only the most recent N.
   *
   * @param {string} sessionId
   * @returns {number} Number of checkpoints removed
   */
  function cleanupOldCheckpoints(sessionId) {
    const list = listCheckpoints(sessionId);
    if (list.length <= _maxCheckpoints) return 0;

    const toRemove = list.slice(_maxCheckpoints);
    let removed = 0;

    for (const meta of toRemove) {
      if (deleteCheckpoint(meta.id)) {
        removed++;
      }
    }

    if (removed > 0) {
      log?.(`[ccw:checkpoint] Cleaned up ${removed} old checkpoints for session ${sessionId}`);
    }

    return removed;
  }

  /**
   * Format a checkpoint as a recovery message for context injection.
   *
   * @param {object} checkpoint
   * @returns {string} Formatted markdown
   */
  function formatRecoveryMessage(checkpoint) {
    const lines = [
      '# Session Checkpoint Recovery',
      '',
      `**Checkpoint ID:** ${checkpoint.id}`,
      `**Created:** ${checkpoint.created_at}`,
      `**Trigger:** ${checkpoint.trigger}`,
      `**Session:** ${checkpoint.session_id}`,
      '',
    ];

    // Workflow state section
    if (checkpoint.workflow_state) {
      const ws = checkpoint.workflow_state;
      lines.push('## Workflow State');
      lines.push('');
      lines.push(`- **Type:** ${ws.type}`);
      lines.push(`- **Phase:** ${ws.phase}`);
      if (ws.pending && ws.pending.length > 0) {
        lines.push(`- **Pending Tasks:** ${ws.pending.length}`);
      }
      if (ws.completed && ws.completed.length > 0) {
        lines.push(`- **Completed Tasks:** ${ws.completed.length}`);
      }
      lines.push('');
    }

    // Active modes section
    if (checkpoint.mode_states) {
      const activeModes = Object.entries(checkpoint.mode_states)
        .filter(([, state]) => state?.active);

      if (activeModes.length > 0) {
        lines.push('## Active Modes');
        lines.push('');

        for (const [mode, state] of activeModes) {
          lines.push(`- **${mode}**`);
          if (state.phase) {
            lines.push(`  - Phase: ${state.phase}`);
          }
          if (state.activatedAt) {
            const age = Math.round(
              (Date.now() - new Date(state.activatedAt).getTime()) / 60000
            );
            lines.push(`  - Active for: ${age} minutes`);
          }
        }
        lines.push('');
      }
    }

    // TODO summary section
    if (checkpoint.todo_summary) {
      const todo = checkpoint.todo_summary;
      const total = (todo.pending || 0) + (todo.in_progress || 0) + (todo.completed || 0);

      if (total > 0) {
        lines.push('## TODO Summary');
        lines.push('');
        lines.push(`- Pending: ${todo.pending}`);
        lines.push(`- In Progress: ${todo.in_progress}`);
        lines.push(`- Completed: ${todo.completed}`);
        lines.push('');
      }
    }

    // Memory context section
    if (checkpoint.memory_context) {
      const mem = checkpoint.memory_context;
      lines.push('## Context Memory');
      lines.push('');

      if (mem.summary) {
        lines.push(mem.summary);
        lines.push('');
      }

      if (mem.keyEntities && mem.keyEntities.length > 0) {
        lines.push(`**Key Entities:** ${mem.keyEntities.join(', ')}`);
        lines.push('');
      }

      if (mem.decisions && mem.decisions.length > 0) {
        lines.push('**Decisions Made:**');
        for (const decision of mem.decisions) {
          lines.push(`- ${decision}`);
        }
        lines.push('');
      }

      if (mem.openQuestions && mem.openQuestions.length > 0) {
        lines.push('**Open Questions:**');
        for (const question of mem.openQuestions) {
          lines.push(`- ${question}`);
        }
        lines.push('');
      }
    }

    // Recovery footer
    lines.push('---');
    lines.push('');
    lines.push('*This checkpoint was created to preserve session state.*');
    lines.push('*Review the information above to resume work effectively.*');

    return lines.join('\n');
  }

  return {
    createCheckpoint,
    saveCheckpoint,
    loadCheckpoint,
    listCheckpoints,
    getLatestCheckpoint,
    deleteCheckpoint,
    cleanupOldCheckpoints,
    formatRecoveryMessage,
  };
}

export { DEFAULT_MAX_CHECKPOINTS };
