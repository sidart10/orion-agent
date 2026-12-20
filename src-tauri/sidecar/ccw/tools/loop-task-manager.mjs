/**
 * CCW Loop Task Manager
 *
 * JSONL task persistence layer for loop iterations.
 * Each loop stores its tasks in: {loops}/{loopId}/tasks.jsonl
 * One JSON object per line for efficient append-only operations.
 * Supports backup/recovery for crash resilience.
 *
 * Ported from CCW: ccw/src/tools/loop-task-manager.ts
 * Adapted for Orion Agent vault-aware storage.
 */

import { readFile, writeFile, unlink, copyFile } from 'fs/promises';
import { join } from 'path';
import { existsSync } from 'fs';
import { randomUUID } from 'crypto';
import { getCcwProjectPaths, getCcwProjectPathsForRead, ensureCcwDir } from '../config/paths.mjs';

export class LoopTaskManager {
  /**
   * @param {string} projectPath - Absolute path to the user's project
   */
  constructor(projectPath) {
    this.projectPath = projectPath;
  }

  // ── Path helpers ─────────────────────────────────────────────────────

  /**
   * Sanitize a loop ID for safe filesystem usage.
   * Prevents path traversal (e.g. "../../etc").
   *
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
   * Get the tasks file path (WRITE).
   * Returns null when no vault is active.
   *
   * @param {string} loopId
   * @returns {string|null}
   */
  getTasksPath(loopId) {
    const paths = getCcwProjectPaths(this.projectPath);
    if (!paths) return null;
    return join(paths.loops, this._sanitizeLoopId(loopId), 'tasks.jsonl');
  }

  /**
   * Get the tasks file path (READ with fallback).
   *
   * @param {string} loopId
   * @returns {string}
   */
  _getTasksPathForRead(loopId) {
    const paths = getCcwProjectPathsForRead(this.projectPath);
    return join(paths.loops, this._sanitizeLoopId(loopId), 'tasks.jsonl');
  }

  /**
   * Get the loop directory path (WRITE).
   *
   * @param {string} loopId
   * @returns {string|null}
   */
  _getLoopDir(loopId) {
    const paths = getCcwProjectPaths(this.projectPath);
    if (!paths) return null;
    return join(paths.loops, this._sanitizeLoopId(loopId));
  }

  // ── CRUD ─────────────────────────────────────────────────────────────

  /**
   * Add a new task to a loop.
   *
   * @param {string} loopId
   * @param {object} request - { description, tool, mode, promptTemplate, command?, onError? }
   * @returns {object|null} The created task, or null if no vault
   */
  async addTask(loopId, request) {
    const tasksPath = this.getTasksPath(loopId);
    if (!tasksPath) return null;

    // Read existing tasks to determine next order
    const existingTasks = await this._readTasks(loopId);
    const nextOrder = existingTasks.length > 0
      ? Math.max(...existingTasks.map(t => t.order)) + 1
      : 0;

    const now = new Date().toISOString();
    const task = {
      taskId: this._generateTaskId(),
      description: request.description,
      tool: request.tool,
      mode: request.mode,
      promptTemplate: request.promptTemplate,
      order: nextOrder,
      createdAt: now,
      updatedAt: now,
      command: request.command,
      onError: request.onError,
    };

    await this._appendTask(loopId, task);
    return task;
  }

  /**
   * Get all tasks for a loop.
   *
   * @param {string} loopId
   * @returns {Array<object>}
   */
  async getTasks(loopId) {
    return this._readTasks(loopId);
  }

  /**
   * Get a single task by ID.
   *
   * @param {string} loopId
   * @param {string} taskId
   * @returns {object|null}
   */
  async getTask(loopId, taskId) {
    const tasks = await this._readTasks(loopId);
    return tasks.find(t => t.taskId === taskId) || null;
  }

  /**
   * Update an existing task.
   *
   * @param {string} loopId
   * @param {string} taskId
   * @param {object} updates - Partial task fields to merge
   * @returns {object|null} The updated task, or null if not found
   */
  async updateTask(loopId, taskId, updates) {
    const tasks = await this._readTasks(loopId);
    const taskIndex = tasks.findIndex(t => t.taskId === taskId);

    if (taskIndex === -1) {
      return null;
    }

    const task = tasks[taskIndex];
    const updatedTask = {
      ...task,
      description: updates.description ?? task.description,
      tool: updates.tool ?? task.tool,
      mode: updates.mode ?? task.mode,
      promptTemplate: updates.promptTemplate ?? task.promptTemplate,
      command: updates.command ?? task.command,
      onError: updates.onError ?? task.onError,
      updatedAt: new Date().toISOString(),
    };

    tasks[taskIndex] = updatedTask;
    await this._writeTasks(loopId, tasks);
    return updatedTask;
  }

  /**
   * Delete a task and reorder remaining tasks.
   *
   * @param {string} loopId
   * @param {string} taskId
   * @returns {boolean} true if deleted, false if not found
   */
  async deleteTask(loopId, taskId) {
    const tasks = await this._readTasks(loopId);
    const filteredTasks = tasks.filter(t => t.taskId !== taskId);

    if (filteredTasks.length === tasks.length) {
      return false; // Task not found
    }

    // Reorder remaining tasks
    const reorderedTasks = this._reorderTasksByOrder(filteredTasks);
    await this._writeTasks(loopId, reorderedTasks);
    return true;
  }

  /**
   * Reorder tasks based on provided task ID sequence.
   *
   * @param {string} loopId
   * @param {object} request - { orderedTaskIds: string[] }
   * @returns {Array<object>} The reordered tasks
   * @throws {Error} If any task ID is not found
   */
  async reorderTasks(loopId, request) {
    const tasks = await this._readTasks(loopId);
    const taskMap = new Map(tasks.map(t => [t.taskId, t]));

    // Verify all provided task IDs exist
    for (const taskId of request.orderedTaskIds) {
      if (!taskMap.has(taskId)) {
        throw new Error(`Task not found: ${taskId}`);
      }
    }

    // Reorder tasks and update order indices
    const reorderedTasks = [];
    for (let i = 0; i < request.orderedTaskIds.length; i++) {
      const task = taskMap.get(request.orderedTaskIds[i]);
      reorderedTasks.push({
        ...task,
        order: i,
        updatedAt: new Date().toISOString(),
      });
    }

    // Add any tasks not in the reorder list (shouldn't happen normally)
    for (const task of tasks) {
      if (!request.orderedTaskIds.includes(task.taskId)) {
        reorderedTasks.push({
          ...task,
          order: reorderedTasks.length,
          updatedAt: new Date().toISOString(),
        });
      }
    }

    await this._writeTasks(loopId, reorderedTasks);
    return reorderedTasks;
  }

  /**
   * Delete all tasks for a loop.
   *
   * @param {string} loopId
   */
  async deleteAllTasks(loopId) {
    const tasksPath = this.getTasksPath(loopId);
    if (tasksPath && existsSync(tasksPath)) {
      await unlink(tasksPath).catch(() => {});
    }

    // Also delete backup
    if (tasksPath) {
      const backupPath = `${tasksPath}.backup`;
      if (existsSync(backupPath)) {
        await unlink(backupPath).catch(() => {});
      }
    }
  }

  /**
   * Read tasks with recovery from backup.
   *
   * @param {string} loopId
   * @returns {Array<object>}
   */
  async readTasksWithRecovery(loopId) {
    try {
      return await this._readTasks(loopId);
    } catch (error) {
      const tasksPath = this._getTasksPathForRead(loopId);
      const backupPath = `${tasksPath}.backup`;

      if (existsSync(backupPath)) {
        const content = await readFile(backupPath, 'utf-8');
        const tasks = this._parseTasksJsonl(content);
        // Restore from backup
        await this._writeTasks(loopId, tasks);
        return tasks;
      }

      throw error;
    }
  }

  // ── Internal ─────────────────────────────────────────────────────────

  /**
   * Read tasks from JSONL file.
   *
   * @param {string} loopId
   * @returns {Array<object>}
   */
  async _readTasks(loopId) {
    const filePath = this._getTasksPathForRead(loopId);

    if (!existsSync(filePath)) {
      return [];
    }

    const content = await readFile(filePath, 'utf-8');
    return this._parseTasksJsonl(content);
  }

  /**
   * Parse JSONL content into tasks array.
   * Skips malformed lines gracefully.
   *
   * @param {string} content
   * @returns {Array<object>}
   */
  _parseTasksJsonl(content) {
    const tasks = [];
    const lines = content.split('\n').filter(line => line.trim().length > 0);

    for (const line of lines) {
      try {
        const task = JSON.parse(line);
        tasks.push(task);
      } catch {
        // Skip malformed lines
      }
    }

    return tasks;
  }

  /**
   * Write tasks array to JSONL file (full rewrite).
   *
   * @param {string} loopId
   * @param {Array<object>} tasks
   */
  async _writeTasks(loopId, tasks) {
    const filePath = this.getTasksPath(loopId);
    if (!filePath) return;

    const dir = this._getLoopDir(loopId);
    if (dir) ensureCcwDir(dir);

    // Create backup if file exists
    if (existsSync(filePath)) {
      const backupPath = `${filePath}.backup`;
      await copyFile(filePath, backupPath).catch(() => {});
    }

    // Write each task as a JSON line
    const jsonlContent = tasks.map(t => JSON.stringify(t)).join('\n') + '\n';
    await writeFile(filePath, jsonlContent, 'utf-8');
  }

  /**
   * Append a single task to the JSONL file.
   *
   * @param {string} loopId
   * @param {object} task
   */
  async _appendTask(loopId, task) {
    const filePath = this.getTasksPath(loopId);
    if (!filePath) return;

    const dir = this._getLoopDir(loopId);
    if (dir) ensureCcwDir(dir);

    // Create backup if file exists
    if (existsSync(filePath)) {
      const backupPath = `${filePath}.backup`;
      await copyFile(filePath, backupPath).catch(() => {});
    }

    // Append task as new line
    const line = JSON.stringify(task) + '\n';
    await writeFile(filePath, line, { flag: 'a' });
  }

  /**
   * Generate a unique task ID.
   *
   * @returns {string}
   */
  _generateTaskId() {
    return `task-${randomUUID()}`;
  }

  /**
   * Reorder tasks by their current order field, then reassign sequential indices.
   *
   * @param {Array<object>} tasks
   * @returns {Array<object>}
   */
  _reorderTasksByOrder(tasks) {
    return tasks
      .sort((a, b) => a.order - b.order)
      .map((task, index) => ({
        ...task,
        order: index,
      }));
  }
}
