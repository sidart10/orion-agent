/**
 * SidecarSpawner - Spawns and manages the Orion sidecar process for eval runs.
 *
 * Handles the JSON-line IPC protocol:
 * 1. Spawns sdk-runner.mjs as a child process
 * 2. Waits for the `hello` handshake
 * 3. Sends `query` commands and collects response events
 * 4. Graceful shutdown with Langfuse flush
 *
 * Usage:
 *   const spawner = new SidecarSpawner({ sidecarDir, projectDir, anthropicApiKey, ... });
 *   await spawner.start();
 *   const result = await spawner.sendQuery('What is 2+2?');
 *   console.log(result.traceId, result.costUsd);
 *   await spawner.close();
 */

import { spawn as _defaultSpawn } from 'child_process';
import { join } from 'path';
import { mkdtempSync as _defaultMkdtempSync, rmSync as _defaultRmSync } from 'fs';
import { tmpdir } from 'os';
import { createInterface } from 'readline';
import { createEvalEnvironment } from './eval-environment.mjs';

export class SidecarSpawner {
  /**
   * @param {Object} config
   * @param {string} config.sidecarDir - Path to src-tauri/sidecar/
   * @param {string} config.projectDir - Path to the project root (used as cwd)
   * @param {string} config.anthropicApiKey - Anthropic API key
   * @param {string} [config.langfusePublicKey] - Langfuse public key
   * @param {string} [config.langfuseSecretKey] - Langfuse secret key
   * @param {string} [config.langfuseBaseUrl] - Langfuse base URL
   * @param {string} [config.appDataDir] - App data directory (unused if eval temp dir created)
   * @param {Object} [config._deps] - Internal: dependency injection for testing
   */
  constructor(config) {
    this.sidecarDir = config.sidecarDir;
    this.projectDir = config.projectDir;
    this.anthropicApiKey = config.anthropicApiKey;
    this.langfusePublicKey = config.langfusePublicKey || '';
    this.langfuseSecretKey = config.langfuseSecretKey || '';
    this.langfuseBaseUrl = config.langfuseBaseUrl || 'https://us.cloud.langfuse.com';
    this.appDataDir = config.appDataDir || '';

    // Dependency injection for testing — defaults to real implementations
    const deps = config._deps || {};
    this._spawn = deps.spawn || _defaultSpawn;
    this._mkdtempSync = deps.mkdtempSync || _defaultMkdtempSync;
    this._rmSync = deps.rmSync || _defaultRmSync;

    this.process = null;
    this.ready = false;
    this.evalTmpDir = null;

    // Map of queryId -> { resolve, reject, events, timeout }
    this._pendingQueries = new Map();

    // Readline interface for parsing stdout lines
    this._rl = null;

    // Stderr buffer for debug logging
    this._stderrChunks = [];

    // Hello handshake waiter
    this._helloWaiter = null;
  }

  /**
   * Start the sidecar process and wait for the hello handshake.
   * @returns {Promise<void>} Resolves when sidecar is ready to accept queries.
   */
  async start() {
    // Create fully scaffolded eval environment: DB, vault, PARA structure, seed data
    const evalEnv = createEvalEnvironment({
      projectDir: this.projectDir,
      sidecarDir: this.sidecarDir,
    });
    this.evalTmpDir = evalEnv.tmpDir;
    this._evalEnv = evalEnv;

    this.process = this._spawn('node', [join(this.sidecarDir, 'sdk-runner.mjs')], {
      env: {
        // System essentials
        PATH: `${join(this.sidecarDir, 'bin')}:${process.env.PATH}`,
        HOME: process.env.HOME,
        NODE_PATH: join(this.sidecarDir, 'node_modules'),

        // API access
        ANTHROPIC_API_KEY: this.anthropicApiKey,

        // Langfuse tracing
        LANGFUSE_PUBLIC_KEY: this.langfusePublicKey,
        LANGFUSE_SECRET_KEY: this.langfuseSecretKey,
        LANGFUSE_BASE_URL: this.langfuseBaseUrl,

        // Full Orion runtime environment (vault, DB, identity, isolation)
        ...evalEnv.envVars,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: this.projectDir,
    });

    // Set up stderr collection (debug logging only)
    if (this.process.stderr) {
      this.process.stderr.on('data', (chunk) => {
        this._stderrChunks.push(chunk.toString());
      });
    }

    // Set up line-by-line stdout parsing
    this._rl = createInterface({ input: this.process.stdout, terminal: false });

    this._rl.on('line', (line) => {
      this._handleLine(line);
    });

    // Listen for unexpected process exit to reject pending queries
    this.process.on('exit', (code, signal) => {
      this._handleProcessExit(code, signal);
    });

    // Wait for hello handshake
    return new Promise((resolve, reject) => {
      const HELLO_TIMEOUT_MS = 30_000;

      const timeout = setTimeout(() => {
        reject(new Error(`Timeout waiting for hello handshake after ${HELLO_TIMEOUT_MS / 1000}s`));
      }, HELLO_TIMEOUT_MS);

      // Store the hello waiter so _handleLine can resolve it
      this._helloWaiter = { resolve, reject, timeout };
    });
  }

  /**
   * Send a query to the sidecar and collect the result.
   * @param {string} prompt - The prompt to send
   * @param {Object} [options={}] - Additional query options (merged with defaults)
   * @returns {Promise<Object>} Structured result with events, traceId, cost, etc.
   */
  sendQuery(prompt, options = {}) {
    const queryId = `eval-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const command = {
      type: 'query',
      id: queryId,
      prompt,
      options: {
        model: 'claude-sonnet-4-6',
        conversationId: queryId,
        permissionMode: 'bypassPermissions',
        maxTurns: 50,
        maxBudgetUsd: 3.00,
        forceTrace: true,
        sandbox: { enabled: false },
        sessionType: 'eval',
        disallowedTools: ['Write', 'Edit', 'NotebookEdit'],
        ...options,
      },
    };

    return new Promise((resolve, reject) => {
      const QUERY_TIMEOUT_MS = 600_000;

      const timeout = setTimeout(() => {
        this._pendingQueries.delete(queryId);
        reject(new Error(`Query timeout after ${QUERY_TIMEOUT_MS / 1000}s for query ${queryId}`));
      }, QUERY_TIMEOUT_MS);

      this._pendingQueries.set(queryId, {
        resolve,
        reject,
        events: [],
        timeout,
      });

      // Write the command to stdin
      const line = JSON.stringify(command) + '\n';
      try {
        if (!this.process || !this.process.stdin || this.process.stdin.destroyed) {
          clearTimeout(timeout);
          this._pendingQueries.delete(queryId);
          reject(new Error('Process stdin is not writable (process may be dead)'));
          return;
        }

        this.process.stdin.write(line, (err) => {
          if (err) {
            clearTimeout(timeout);
            this._pendingQueries.delete(queryId);
            reject(new Error(`Failed to write to stdin: ${err.message}`));
          }
        });
      } catch (writeErr) {
        clearTimeout(timeout);
        this._pendingQueries.delete(queryId);
        reject(new Error(`Failed to write to stdin: ${writeErr.message}`));
      }
    });
  }

  /**
   * Gracefully close the sidecar process.
   * Sends SIGTERM to trigger gracefulShutdown() which properly awaits Langfuse flush.
   * Note: closing stdin alone triggers rl.on('close') which has a race condition
   * where process.exit(0) can fire before the async forceFlush() HTTP completes.
   * SIGTERM triggers the onShutdown handler which properly awaits flush.
   * @returns {Promise<void>}
   */
  async close() {
    if (!this.process) {
      // Not started, nothing to do
      this._cleanupTmpDir();
      return;
    }

    const CLOSE_TIMEOUT_MS = 30_000;

    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        // Force kill if graceful shutdown didn't work
        try {
          this.process.kill('SIGKILL');
        } catch { /* already dead */ }
        this._cleanup();
        resolve();
      }, CLOSE_TIMEOUT_MS);

      this.process.on('exit', () => {
        clearTimeout(timeout);
        this._cleanup();
        resolve();
      });

      // Send SIGTERM to trigger gracefulShutdown() (proper Langfuse flush)
      // then close stdin as a backup signal
      try {
        this.process.kill('SIGTERM');
      } catch { /* already dead */ }
      try {
        this.process.stdin.end();
      } catch { /* already closed */ }
    });
  }

  // ---------- Internal methods ----------

  /**
   * Handle a single line from stdout.
   * @param {string} line - Raw JSON line
   */
  _handleLine(line) {
    if (!line.trim()) return;

    let event;
    try {
      event = JSON.parse(line);
    } catch {
      // Malformed JSON — log warning but don't crash
      this._stderrChunks.push(`[sidecar-spawner] Warning: malformed JSON line: ${line.slice(0, 100)}\n`);
      return;
    }

    // Handle hello handshake
    if (event.type === 'hello' && this._helloWaiter) {
      clearTimeout(this._helloWaiter.timeout);
      this.ready = true;
      this._helloWaiter.resolve();
      this._helloWaiter = null;
      return;
    }

    // Route event to the correct pending query
    const queryId = event.id;
    if (!queryId) return; // No ID — internal event, skip

    const pending = this._pendingQueries.get(queryId);
    if (!pending) return; // Unknown query ID — skip

    pending.events.push(event);

    // Check for terminal events
    if (event.type === 'complete' || event.type === 'error') {
      clearTimeout(pending.timeout);
      this._pendingQueries.delete(queryId);

      const completeEvent = event.type === 'complete' ? event : null;
      const errorEvent = event.type === 'error' ? event : null;

      pending.resolve({
        id: queryId,
        events: pending.events,
        traceId: completeEvent?.traceId || null,
        sessionId: completeEvent?.sessionId || null,
        costUsd: completeEvent?.costUsd || 0,
        durationMs: completeEvent?.durationMs || 0,
        tokenCount: completeEvent?.tokenCount || 0,
        stopReason: completeEvent?.stopReason || null,
        error: errorEvent?.message || null,
      });
    }
  }

  /**
   * Handle unexpected process exit.
   * Rejects all pending queries and the hello waiter.
   * @param {number|null} code - Exit code
   * @param {string|null} signal - Signal that killed the process
   */
  _handleProcessExit(code, signal) {
    const exitMsg = `Sidecar process exited unexpectedly (code=${code}, signal=${signal})`;

    // Reject hello waiter if still waiting
    if (this._helloWaiter) {
      clearTimeout(this._helloWaiter.timeout);
      this._helloWaiter.reject(new Error(exitMsg));
      this._helloWaiter = null;
    }

    // Reject all pending queries
    for (const [queryId, pending] of this._pendingQueries) {
      clearTimeout(pending.timeout);
      pending.reject(new Error(`${exitMsg} during query ${queryId}`));
    }
    this._pendingQueries.clear();
  }

  /**
   * Clean up resources (readline, temp dir).
   */
  _cleanup() {
    if (this._rl) {
      try { this._rl.close(); } catch { /* ignore */ }
      this._rl = null;
    }
    this._cleanupTmpDir();
  }

  /**
   * Remove the temporary eval directory.
   */
  _cleanupTmpDir() {
    if (this.evalTmpDir) {
      try {
        this._rmSync(this.evalTmpDir, { recursive: true, force: true });
      } catch {
        // Non-fatal — temp dir cleanup failure is acceptable
      }
      this.evalTmpDir = null;
    }
  }
}
