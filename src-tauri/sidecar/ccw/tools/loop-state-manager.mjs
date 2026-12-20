/**
 * CCW Loop State Manager
 *
 * JSON state persistence layer for CCW loops.
 * Each loop gets its own directory: {loops}/{loopId}/state.json
 * Supports backup/recovery for crash resilience.
 *
 * Ported from CCW: ccw/src/tools/loop-state-manager.ts
 * Adapted for Orion Agent vault-aware storage.
 */

import { readFile, writeFile, unlink, copyFile, readdir } from 'fs/promises';
import { join } from 'path';
import { existsSync } from 'fs';
import { getCcwProjectPaths, getCcwProjectPathsForRead, ensureCcwDir } from '../config/paths.mjs';

export class LoopStateManager {
  /**
   * @param {string} projectPath - Absolute path to the user's project
   */
  constructor(projectPath) {
    this.projectPath = projectPath;
  }

  // ── Path helpers ─────────────────────────────────────────────────────

  /**
   * Sanitize a loop ID to prevent path traversal.
   * @param {string} loopId
   * @returns {string}
   */
  _sanitizeLoopId(loopId) {
    return loopId
      .replace(/[/\\]/g, '-')
      .replace(/\.\./g, '')
      .replace(/^\./, '');
  }

  /**
   * Get the directory for a specific loop (WRITE path).
   * Returns null when no vault is active.
   *
   * @param {string} loopId
   * @returns {string|null}
   */
  _getLoopDir(loopId) {
    const paths = getCcwProjectPaths(this.projectPath);
    if (!paths) return null;
    return join(paths.loops, this._sanitizeLoopId(loopId));
  }

  /**
   * Get the directory for a specific loop (READ path with fallback).
   *
   * @param {string} loopId
   * @returns {string}
   */
  _getLoopDirForRead(loopId) {
    const paths = getCcwProjectPathsForRead(this.projectPath);
    return join(paths.loops, this._sanitizeLoopId(loopId));
  }

  /**
   * Get the state file path (WRITE).
   *
   * @param {string} loopId
   * @returns {string|null}
   */
  getStateFilePath(loopId) {
    const dir = this._getLoopDir(loopId);
    if (!dir) return null;
    return join(dir, 'state.json');
  }

  /**
   * Get the state file path (READ with fallback).
   *
   * @param {string} loopId
   * @returns {string}
   */
  _getStateFilePathForRead(loopId) {
    return join(this._getLoopDirForRead(loopId), 'state.json');
  }

  // ── CRUD ─────────────────────────────────────────────────────────────

  /**
   * Create a new loop state.
   *
   * @param {string} loopId
   * @param {string} taskId
   * @param {object} config - { maxIterations, cliSequence, successCondition?, errorPolicy }
   * @returns {object|null} The created LoopState, or null if no vault
   */
  async createState(loopId, taskId, config) {
    const filePath = this.getStateFilePath(loopId);
    if (!filePath) return null;

    const now = new Date().toISOString();

    const state = {
      loopId,
      taskId,
      status: 'created',
      currentIteration: 1,
      maxIterations: config.maxIterations,
      currentCliStep: 0,
      cliSequence: config.cliSequence,
      sessionMapping: {},
      stateVariables: {},
      successCondition: config.successCondition || null,
      errorPolicy: {
        onFailure: config.errorPolicy.onFailure,
        retryCount: 0,
        maxRetries: config.errorPolicy.maxRetries || 3,
      },
      createdAt: now,
      updatedAt: now,
      executionHistory: [],
    };

    await this._writeState(loopId, state);
    return state;
  }

  /**
   * Read a loop state from file.
   * Uses the READ path (with fallback to ~/Orion/).
   *
   * @param {string} loopId
   * @returns {object} LoopState
   * @throws {Error} If state file not found
   */
  async readState(loopId) {
    const filePath = this._getStateFilePathForRead(loopId);

    if (!existsSync(filePath)) {
      throw new Error(`Loop state not found: ${loopId}`);
    }

    const content = await readFile(filePath, 'utf-8');
    return JSON.parse(content);
  }

  /**
   * Update a loop state by merging partial updates.
   *
   * @param {string} loopId
   * @param {object} updates - Partial state to merge
   * @returns {object|null} The updated state, or null if no vault
   */
  async updateState(loopId, updates) {
    const filePath = this.getStateFilePath(loopId);
    if (!filePath) return null;

    const currentState = await this.readState(loopId);

    const newState = {
      ...currentState,
      ...updates,
      updatedAt: new Date().toISOString(),
    };

    await this._writeState(loopId, newState);
    return newState;
  }

  /**
   * Delete a loop state file.
   *
   * @param {string} loopId
   */
  async deleteState(loopId) {
    const filePath = this.getStateFilePath(loopId);
    if (filePath && existsSync(filePath)) {
      await unlink(filePath);
    }
  }

  /**
   * List all loop states by scanning the loops directory.
   *
   * @returns {Array<object>} Array of LoopState objects
   */
  async listStates() {
    const paths = getCcwProjectPathsForRead(this.projectPath);
    const loopsDir = paths.loops;

    if (!existsSync(loopsDir)) {
      return [];
    }

    const entries = await readdir(loopsDir, { withFileTypes: true });
    const dirs = entries.filter(e => e.isDirectory());

    const states = [];
    for (const dir of dirs) {
      try {
        const state = await this.readState(dir.name);
        states.push(state);
      } catch {
        // Skip unreadable states
      }
    }

    return states;
  }

  /**
   * Read state with recovery from backup.
   * Falls back to .backup file if primary is corrupted.
   *
   * @param {string} loopId
   * @returns {object} LoopState
   */
  async readStateWithRecovery(loopId) {
    try {
      return await this.readState(loopId);
    } catch (error) {
      // Try reading from backup
      const primaryPath = this._getStateFilePathForRead(loopId);
      const backupPath = `${primaryPath}.backup`;

      if (existsSync(backupPath)) {
        const content = await readFile(backupPath, 'utf-8');
        const state = JSON.parse(content);
        // Restore from backup
        await this._writeState(loopId, state);
        return state;
      }

      throw error;
    }
  }

  // ── Internal ─────────────────────────────────────────────────────────

  /**
   * Write state to disk with automatic backup of previous version.
   *
   * @param {string} loopId
   * @param {object} state
   */
  async _writeState(loopId, state) {
    const filePath = this.getStateFilePath(loopId);
    if (!filePath) return;

    // Ensure the loop directory exists
    const dir = this._getLoopDir(loopId);
    ensureCcwDir(dir);

    // Create backup if file exists
    if (existsSync(filePath)) {
      const backupPath = `${filePath}.backup`;
      await copyFile(filePath, backupPath).catch(() => {
        // Ignore backup errors
      });
    }

    await writeFile(filePath, JSON.stringify(state, null, 2), 'utf-8');
  }
}
