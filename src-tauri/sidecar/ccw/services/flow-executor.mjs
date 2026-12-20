/**
 * CCW Flow Executor
 *
 * DAG-based workflow execution engine for Claude Code Workflows.
 * Executes flow definitions using topological sort with dependency tracking,
 * variable interpolation between nodes, and injected SDK query callbacks.
 *
 * Ported from CCW flow-executor.ts (959 LOC) + orchestrator-routes.ts execution logic.
 * Adapted for Orion Agent:
 *   - TS -> MJS (no type annotations)
 *   - PTY/CLI executor -> injected executeQuery callback (DI pattern)
 *   - broadcastToClients() -> injected emit() callback
 *   - chalk -> injected log() callback
 *   - File paths -> getCcwProjectPaths() from ../config/paths.mjs
 */

import { existsSync } from 'fs';
import { writeFile, mkdir, readFile } from 'fs/promises';
import { join } from 'path';
import { getCcwProjectPaths, getCcwProjectPathsForRead, ensureCcwDir } from '../config/paths.mjs';

// ============================================================================
// Variable Interpolation
// ============================================================================

/**
 * Get a nested value from an object using dot notation.
 * e.g., getNestedValue({a: {b: 1}}, 'a.b') returns 1
 *
 * @param {object} obj
 * @param {string} path - Dot-separated path
 * @returns {*} The resolved value or undefined
 */
function getNestedValue(obj, path) {
  const parts = path.split('.');
  let current = obj;

  for (const part of parts) {
    if (current === null || current === undefined) {
      return undefined;
    }
    if (typeof current !== 'object') {
      return undefined;
    }
    current = current[part];
  }

  return current;
}

/**
 * Interpolate {{variable}} placeholders in a template string.
 * Supports nested access: {{result.output}}, {{prevResult.exitCode}}.
 *
 * @param {string} template - String containing {{variable}} placeholders
 * @param {object} variables - Object containing variable values
 * @returns {string} Interpolated string with placeholders replaced
 */
export function interpolate(template, variables) {
  if (!template || typeof template !== 'string') {
    return template;
  }

  return template.replace(/\{\{([^}]+)\}\}/g, (match, path) => {
    const trimmedPath = path.trim();
    const value = getNestedValue(variables, trimmedPath);

    if (value === undefined || value === null) {
      // Keep original placeholder if value not found
      return match;
    }

    // Convert to string
    if (typeof value === 'object') {
      return JSON.stringify(value);
    }
    return String(value);
  });
}

/**
 * Interpolate all string values in an object recursively.
 *
 * @param {*} obj - Value to interpolate (string, array, object, or primitive)
 * @param {object} variables - Variable values
 * @returns {*} Interpolated value
 */
export function interpolateObject(obj, variables) {
  if (typeof obj === 'string') {
    return interpolate(obj, variables);
  }

  if (Array.isArray(obj)) {
    return obj.map(item => interpolateObject(item, variables));
  }

  if (obj !== null && typeof obj === 'object') {
    const result = {};
    for (const [key, value] of Object.entries(obj)) {
      result[key] = interpolateObject(value, variables);
    }
    return result;
  }

  return obj;
}

// ============================================================================
// FlowExecutor - Main Execution Engine
// ============================================================================

/**
 * FlowExecutor orchestrates the execution of a flow definition
 * using DAG traversal with topological sorting.
 *
 * Uses dependency injection for all external interactions:
 *   - executeQuery: async (prompt, options) => { success, output, error }
 *   - emit: (eventObject) => void
 *   - log: (...args) => void
 */
export class FlowExecutor {
  /**
   * @param {object} deps - Injected dependencies
   * @param {string} deps.projectPath - Absolute path to the user's project
   * @param {Function} deps.emit - Emit function: (eventObject) => void
   * @param {Function} deps.executeQuery - SDK query callback: async (prompt, options) => result
   * @param {Function} [deps.log] - Logging function
   * @param {Function} [deps.getRequestId] - Returns current request ID for IPC routing
   * @param {Function} [deps.canUseTool] - Optional permission prompt closure (F-001 single-source).
   *   Forwarded into any downstream cli/executor.mjs::execute() invocation. When omitted,
   *   downstream CLI calls run in sandbox-only mode (no Windows-fallback prompt).
   */
  constructor({ projectPath, emit, executeQuery, log, getRequestId, canUseTool }) {
    this.projectPath = projectPath;
    this.emit = emit || (() => {});
    this.executeQuery = executeQuery;
    this.log = log || console.log;
    this._getRequestId = getRequestId || (() => 'unknown');
    // Closure-captured for IMPL-004 consumption. `undefined` = sandbox-only mode.
    this.canUseTool = canUseTool;

    // Execution control flags
    this._pauseRequested = false;
    this._stopRequested = false;

    // Current execution state (set during execute())
    this._state = null;
    this._dag = new Map();
  }

  /**
   * Emit helper for flow-update events.
   *
   * Emits the canonical `orionFlowUpdate` variant on the
   * `orion://ccw/flow-update` Tauri channel.
   *
   * @param {object} payload - Event fields (excluding `type` + `id`)
   */
  _emitFlowUpdate(payload) {
    try {
      this.emit({
        type: 'orionFlowUpdate',
        id: this._getRequestId(),
        ...payload,
      });
    } catch {
      // Ignore emit errors
    }
  }

  // ── DAG Construction ────────────────────────────────────────────────

  /**
   * Build a DAG (directed acyclic graph) from flow nodes and edges.
   * Returns a Map of nodeId -> { nodeId, node, incoming, outgoing }.
   *
   * @param {object} flow - Flow definition with nodes and edges
   * @returns {Map<string, object>} DAG adjacency list
   */
  buildDAG(flow) {
    this._dag = new Map();

    // Initialize DAG nodes
    for (const node of flow.nodes) {
      this._dag.set(node.id, {
        nodeId: node.id,
        node,
        incoming: [],
        outgoing: [],
      });
    }

    // Add edges
    for (const edge of flow.edges) {
      const sourceNode = this._dag.get(edge.source);
      const targetNode = this._dag.get(edge.target);

      if (sourceNode && targetNode) {
        sourceNode.outgoing.push(edge.target);
        targetNode.incoming.push(edge.source);
      }
    }

    return this._dag;
  }

  /**
   * Perform topological sort using Kahn's algorithm.
   * Returns nodes in execution order. Throws on cycles.
   *
   * @param {object} flow - Flow definition
   * @returns {Array} Nodes in topologically sorted order
   */
  topologicalSort(flow) {
    this.buildDAG(flow);

    if (this._dag.size === 0) {
      return [];
    }

    const sorted = [];
    const inDegree = new Map();
    const queue = [];

    // Calculate in-degrees
    for (const [nodeId, dagNode] of this._dag) {
      inDegree.set(nodeId, dagNode.incoming.length);
      if (dagNode.incoming.length === 0) {
        queue.push(nodeId);
      }
    }

    // Process nodes with zero in-degree
    while (queue.length > 0) {
      const nodeId = queue.shift();
      const dagNode = this._dag.get(nodeId);

      if (dagNode) {
        sorted.push(dagNode.node);

        // Reduce in-degree of dependents
        for (const dependentId of dagNode.outgoing) {
          const currentDegree = inDegree.get(dependentId) || 0;
          const newDegree = currentDegree - 1;
          inDegree.set(dependentId, newDegree);

          if (newDegree === 0) {
            queue.push(dependentId);
          }
        }
      }
    }

    // Check for cycles
    if (sorted.length !== flow.nodes.length) {
      throw new Error('Flow contains a cycle - cannot perform topological sort');
    }

    return sorted;
  }

  // ── Node Readiness ──────────────────────────────────────────────────

  /**
   * Get nodes ready for execution (all dependencies completed or skipped).
   *
   * @param {Array} sortedNodes - Topologically sorted nodes
   * @returns {Array} Nodes ready to execute
   */
  _getReadyNodes(sortedNodes) {
    const ready = [];

    for (const node of sortedNodes) {
      const nodeState = this._state.nodeStates[node.id];

      // Skip if already processed
      if (nodeState.status !== 'pending') {
        continue;
      }

      // Check if all dependencies are completed or skipped
      const dagNode = this._dag.get(node.id);
      if (!dagNode) continue;

      const allDepsResolved = dagNode.incoming.every(depId => {
        const depState = this._state.nodeStates[depId];
        // A dependency is "resolved" if it finished (completed, skipped, or failed).
        // Failed nodes with onError=continue still allow downstream execution.
        return depState && (
          depState.status === 'completed' ||
          depState.status === 'skipped' ||
          depState.status === 'failed'
        );
      });

      if (allDepsResolved) {
        ready.push(node);
      }
    }

    return ready;
  }

  // ── Main Execution ──────────────────────────────────────────────────

  /**
   * Execute a flow definition.
   *
   * @param {object} flow - Flow definition
   * @param {string} executionId - Unique execution ID
   * @param {object} [initialVariables] - Additional variables to merge
   * @returns {Promise<object>} Final execution state
   */
  async execute(flow, executionId, initialVariables) {
    // Guard state initialization: only for fresh executions, not resumes
    if (!this._state || this._state.id !== executionId) {
      // Fresh start — initialize all nodes
      const nodeStates = {};
      for (const node of flow.nodes) {
        nodeStates[node.id] = { status: 'pending' };
      }

      this._state = {
        id: executionId,
        flowId: flow.id,
        status: 'pending',
        variables: { ...flow.variables, ...(initialVariables || {}) },
        nodeStates,
        logs: [],
      };
    } else {
      // Resume — keep existing nodeStates, merge any new variables
      if (initialVariables) {
        this._state.variables = { ...this._state.variables, ...initialVariables };
      }
    }

    this._pauseRequested = false;
    this._stopRequested = false;

    // Handle empty flow
    if (flow.nodes.length === 0) {
      this._state.status = 'completed';
      this._state.startedAt = new Date().toISOString();
      this._state.completedAt = new Date().toISOString();
      this._addLog('info', 'Flow has no nodes - completed immediately');
      return { ...this._state };
    }

    // Build DAG and get execution order
    const sortedNodes = this.topologicalSort(flow);

    // Start execution
    this._state.status = 'running';
    this._state.startedAt = new Date().toISOString();
    this._addLog('info', `Starting execution of flow: ${flow.name}`);
    this._emitStateUpdate();

    try {
      // Main execution loop
      while (true) {
        // Check for stop request
        if (this._stopRequested) {
          this._state.status = 'failed';
          this._addLog('warn', 'Execution stopped by user');
          break;
        }

        // Check for pause request
        if (this._pauseRequested) {
          this._state.status = 'paused';
          this._addLog('info', 'Execution paused');
          this._emitStateUpdate();
          await this._persistState(executionId);
          return { ...this._state };
        }

        // Get nodes ready for execution
        const readyNodes = this._getReadyNodes(sortedNodes);

        // If no ready nodes, check for completion
        if (readyNodes.length === 0) {
          const allCompleted = Object.values(this._state.nodeStates).every(
            s => s.status === 'completed' || s.status === 'failed' || s.status === 'skipped'
          );

          if (allCompleted) {
            const anyFailed = Object.values(this._state.nodeStates).some(s => s.status === 'failed');
            this._state.status = anyFailed ? 'failed' : 'completed';
            break;
          }

          // Should not happen with valid DAG
          throw new Error('Execution stuck: no ready nodes but not all completed');
        }

        // Execute ready nodes sequentially
        for (const node of readyNodes) {
          if (this._stopRequested || this._pauseRequested) break;
          await this._executeNode(node);
        }
      }
    } catch (error) {
      this._state.status = 'failed';
      this._addLog('error', `Execution failed: ${error.message}`);
    }

    // Finalize
    this._state.completedAt = new Date().toISOString();
    this._addLog('info', `Execution ${this._state.status}: ${flow.name}`);
    this._emitStateUpdate();
    await this._persistState(executionId);

    return { ...this._state };
  }

  /**
   * Execute a single node using the injected executeQuery callback.
   *
   * @param {object} node - Flow node to execute
   */
  async _executeNode(node) {
    const nodeState = this._state.nodeStates[node.id];
    const data = node.data || {};

    // Update state to running
    nodeState.status = 'running';
    nodeState.startedAt = new Date().toISOString();
    this._state.currentNodeId = node.id;
    this._addLog('info', `Starting node: ${node.id} (${data.label || node.type})`, node.id);
    this._emitStateUpdate();

    try {
      // Build the instruction with interpolation
      let instruction = this._buildInstruction(data);

      // Resolve context references
      if (data.contextRefs && data.contextRefs.length > 0) {
        const contextContent = this._resolveContextRefs(data.contextRefs);
        if (contextContent) {
          instruction = `${contextContent}\n\n${instruction}`;
        }
      }

      // Call the injected executeQuery callback
      const result = await this.executeQuery(instruction, {
        nodeId: node.id,
        flowId: this._state.flowId,
        executionId: this._state.id,
        mode: data.mode || 'analysis',
        tool: data.tool,
      });

      // Update node state
      nodeState.status = result.success ? 'completed' : 'failed';
      nodeState.completedAt = new Date().toISOString();
      nodeState.result = result;

      if (!result.success && result.error) {
        nodeState.error = result.error;
      }

      // Store output in variables for downstream nodes
      const outputKey = data.outputName || `${node.id}_output`;
      this._state.variables[outputKey] = result.output;
      this._state.variables[`${node.id}_result`] = result.output;
      this._state.variables[`${node.id}_success`] = result.success;

      this._emitStateUpdate();

      if (result.success) {
        this._addLog('info', `Completed node: ${node.id}`, node.id);
      } else {
        // Handle error based on node's onError setting
        const onError = data.onError || 'fail';
        this._addLog('error', `Node failed: ${node.id} - ${result.error}`, node.id);

        if (onError === 'fail') {
          throw new Error(`Node ${node.id} failed: ${result.error}`);
        } else if (onError === 'pause') {
          this._pauseRequested = true;
        }
        // 'continue' - just move on to next node
      }
    } catch (error) {
      // Only update state if not already set by the above logic
      if (nodeState.status === 'running') {
        nodeState.status = 'failed';
        nodeState.completedAt = new Date().toISOString();
        nodeState.error = error.message;
      }

      this._emitStateUpdate();
      throw error;
    }
  }

  /**
   * Build the instruction string from node data, handling slash commands
   * and variable interpolation.
   *
   * @param {object} data - Node data
   * @returns {string} The assembled instruction
   */
  _buildInstruction(data) {
    let instruction;

    if (data.slashCommand) {
      const args = data.slashArgs
        ? interpolate(data.slashArgs, this._state.variables)
        : '';
      instruction = `/${data.slashCommand}${args ? ' ' + args : ''}`;
      // Append additional instruction if provided
      if (data.instruction) {
        const additional = interpolate(data.instruction, this._state.variables);
        instruction = `${instruction}\n\n${additional}`;
      }
    } else {
      instruction = interpolate(data.instruction || '', this._state.variables);
    }

    return instruction;
  }

  /**
   * Resolve context references to actual output values from previous nodes.
   *
   * @param {Array<string>} refs - Output names to resolve
   * @returns {string} Resolved context content
   */
  _resolveContextRefs(refs) {
    const resolvedParts = [];

    for (const ref of refs) {
      const value = this._state.variables[ref];
      if (value !== undefined && value !== null) {
        const valueStr = typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value);
        resolvedParts.push(`=== Context: ${ref} ===\n${valueStr}`);
      }
    }

    return resolvedParts.join('\n\n');
  }

  // ── Pause / Stop / Resume ───────────────────────────────────────────

  /**
   * Request pause at next safe point.
   */
  pause() {
    this._pauseRequested = true;
    this._addLog('info', 'Pause requested');
  }

  /**
   * Request stop at next safe point.
   */
  stop() {
    this._stopRequested = true;
    this._addLog('warn', 'Stop requested');
  }

  /**
   * Resume from a paused state. Call execute() again with the same flow
   * after resetting the pause flag.
   *
   * @param {object} flow - The original flow definition
   * @param {object} [additionalVariables] - Extra variables to merge
   * @returns {Promise<object>} Final execution state
   */
  async resume(flow, additionalVariables) {
    if (!this._state || this._state.status !== 'paused') {
      throw new Error('Cannot resume: execution is not paused');
    }

    this._pauseRequested = false;

    if (additionalVariables) {
      this._state.variables = { ...this._state.variables, ...additionalVariables };
    }

    // Re-run the execute loop (it will pick up where it left off via nodeStates)
    return this.execute(flow, this._state.id);
  }

  /**
   * Get a copy of the current execution state.
   *
   * @returns {object} Execution state
   */
  getState() {
    return this._state ? { ...this._state } : null;
  }

  // ── Emit / Log / Persist ────────────────────────────────────────────

  /**
   * Emit a flow state-update event via _emitFlowUpdate() (canonical
   * orionFlowUpdate).
   */
  _emitStateUpdate() {
    if (!this._state) return;

    this._emitFlowUpdate({
      executionId: this._state.id,
      flowId: this._state.flowId,
      status: this._state.status,
      currentNodeId: this._state.currentNodeId,
      nodeStates: this._state.nodeStates,
      timestamp: new Date().toISOString(),
    });
  }

  /**
   * Add a log entry to the execution state.
   *
   * @param {string} level - 'info' | 'warn' | 'error' | 'debug'
   * @param {string} message - Log message
   * @param {string} [nodeId] - Associated node ID
   */
  _addLog(level, message, nodeId) {
    if (!this._state) return;

    const log = {
      timestamp: new Date().toISOString(),
      level,
      message,
      ...(nodeId && { nodeId }),
    };

    this._state.logs.push(log);

    // Also emit log event (uses orionFlowUpdate with action: 'log'
    // — no separate Rust variant). Routed through _emitFlowUpdate().
    this._emitFlowUpdate({
      action: 'log',
      executionId: this._state.id,
      log,
    });
  }

  /**
   * Persist execution state to disk (best-effort).
   *
   * @param {string} executionId
   */
  async _persistState(executionId) {
    const paths = getCcwProjectPaths(this.projectPath);
    if (!paths) return;

    try {
      const execDir = join(paths.root, 'executions', executionId);
      ensureCcwDir(execDir);
      const statusPath = join(execDir, 'status.json');
      await writeFile(statusPath, JSON.stringify(this._state, null, 2), 'utf-8');
    } catch (error) {
      this.log(`[FlowExecutor] Failed to persist state: ${error.message}`);
    }
  }
}

// ============================================================================
// Convenience Functions
// ============================================================================

/**
 * Create a FlowExecutor and run a flow in one call.
 *
 * @param {object} flow - Flow definition
 * @param {string} executionId - Unique execution ID
 * @param {object} deps - Dependencies (projectPath, emit, executeQuery, log, [canUseTool])
 *   `canUseTool` is optional — when present it is forwarded through the FlowExecutor
 *   to any downstream cli/executor.mjs::execute() invocation (sandbox-only otherwise).
 * @param {object} [initialVariables] - Additional variables
 * @returns {Promise<object>} Final execution state
 */
export async function executeFlow(flow, executionId, deps, initialVariables) {
  const executor = new FlowExecutor(deps);
  return executor.execute(flow, executionId, initialVariables);
}

/**
 * Load a flow by ID from storage and execute it.
 *
 * @param {string} flowId - Flow ID to load
 * @param {string} executionId - Unique execution ID
 * @param {object} deps - Dependencies (projectPath, emit, executeQuery, log, [canUseTool])
 *   `canUseTool` is optional — same semantics as executeFlow().
 * @param {object} [initialVariables] - Additional variables
 * @returns {Promise<object>} Final execution state
 */
export async function executeFlowById(flowId, executionId, deps, initialVariables) {
  const readPaths = getCcwProjectPathsForRead(deps.projectPath);
  const flowPath = join(readPaths.flows, `${flowId}.json`);

  if (!existsSync(flowPath)) {
    throw new Error(`Flow not found: ${flowId}`);
  }

  const content = await readFile(flowPath, 'utf-8');
  const flow = JSON.parse(content);

  return executeFlow(flow, executionId, deps, initialVariables);
}
