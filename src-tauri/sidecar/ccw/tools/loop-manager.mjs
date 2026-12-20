/**
 * CCW Loop Manager
 *
 * Core orchestration engine for multi-step loops with retry, pause/resume,
 * and termination conditions. Executes steps sequentially via an injected
 * executeQuery callback (Orion SDK integration).
 *
 * Ported from CCW: ccw/src/tools/loop-manager.ts
 * Adapted for Orion Agent:
 *   - PTY/cliExecutor replaced with injected executeQuery callback
 *   - broadcastToClients replaced with emit('orionLoopUpdate', payload)
 *   - chalk replaced with plain log()
 *   - Vault-aware storage via getCcwProjectPaths
 */

import { getCcwProjectPaths } from '../config/paths.mjs';
import { LoopStatus } from '../types.mjs';
import { LoopStateManager } from './loop-state-manager.mjs';
import { LoopTaskManager } from './loop-task-manager.mjs';

export class LoopManager {
  /**
   * @param {object} deps
   * @param {string} deps.projectPath - Absolute path to the user's project
   * @param {Function} deps.emit - Event emitter: (eventObject) => void
   * @param {Function} deps.executeQuery - SDK query executor: (prompt, meta) => Promise<{output, exitCode, durationMs}>
   * @param {Function} deps.log - Logger: (...args) => void
   */
  constructor({ projectPath, emit, executeQuery, log, getRequestId }) {
    this.projectPath = projectPath;
    this.emit = emit || (() => {});
    this.executeQuery = executeQuery;
    this.log = log || console.log;
    this._getRequestId = getRequestId || (() => 'unknown');

    this.stateManager = new LoopStateManager(projectPath);
    this.taskManager = new LoopTaskManager(projectPath);
  }

  /**
   * Emit helper for loop-update events.
   *
   * Emits the canonical `orionLoopUpdate` variant on the
   * `orion://ccw/loop-update` Tauri channel.
   *
   * @param {object} payload - Event fields (excluding `type` + `id`)
   */
  _emitLoopUpdate(payload) {
    try {
      this.emit({
        type: 'orionLoopUpdate',
        id: this._getRequestId(),
        ...payload,
      });
    } catch {
      // Silently ignore broadcast errors
    }
  }

  // ── Public API ───────────────────────────────────────────────────────

  /**
   * Start a new loop.
   *
   * @param {object} config
   * @param {string} config.taskId - The parent task ID
   * @param {number} config.maxIterations - Maximum loop iterations
   * @param {Array<object>} config.cliSequence - Steps to execute per iteration
   * @param {string} [config.successCondition] - JS expression for early exit
   * @param {object} config.errorPolicy - { onFailure: 'pause'|'retry'|'fail_fast', maxRetries?: number }
   * @returns {string|null} The loop ID, or null if no vault active
   */
  async startLoop(config) {
    if (!config.cliSequence || config.cliSequence.length === 0) {
      this.log('[LoopManager] Cannot start loop with empty cliSequence');
      return null;
    }

    const paths = getCcwProjectPaths(this.projectPath);
    if (!paths) return null;

    const loopId = this._generateLoopId(config.taskId);
    this.log(`Starting loop: ${loopId}`);

    // Create initial state
    const state = await this.stateManager.createState(loopId, config.taskId, {
      maxIterations: config.maxIterations,
      cliSequence: config.cliSequence,
      successCondition: config.successCondition,
      errorPolicy: config.errorPolicy,
    });

    if (!state) return null;

    // Update to running
    const runningState = await this.stateManager.updateState(loopId, {
      status: LoopStatus.RUNNING,
    });

    // Broadcast initial state
    this._broadcastStateUpdate(runningState);

    // Start execution (non-blocking)
    this._runLoop(loopId).catch(err => {
      this.log(`Loop execution error: ${err}`);
    });

    return loopId;
  }

  /**
   * Pause a running loop.
   *
   * @param {string} loopId
   * @param {string} [reason]
   */
  async pauseLoop(loopId, reason) {
    this.log(`Pausing loop: ${loopId}`);
    if (reason) {
      this.log(`Reason: ${reason}`);
    }

    const state = await this.stateManager.updateState(loopId, {
      status: LoopStatus.PAUSED,
      failureReason: reason,
    });

    if (state) {
      this._broadcastStateUpdate(state);
    }
  }

  /**
   * Resume a paused loop.
   *
   * @param {string} loopId
   */
  async resumeLoop(loopId) {
    this.log(`Resuming loop: ${loopId}`);

    const currentState = await this.stateManager.readState(loopId);
    if (!currentState || currentState.status !== LoopStatus.PAUSED) {
      this.log(`[LoopManager] Cannot resume loop ${loopId}: not paused (status: ${currentState?.status})`);
      return null;
    }

    const state = await this.stateManager.updateState(loopId, {
      status: LoopStatus.RUNNING,
      errorPolicy: {
        ...currentState.errorPolicy,
        retryCount: 0,
      },
    });

    if (state) {
      this._broadcastStateUpdate(state);
    }

    // Continue execution
    this._runLoop(loopId).catch(err => {
      this.log(`Resume execution error: ${err}`);
    });
  }

  /**
   * Cancel/stop a loop.
   *
   * @param {string} loopId
   */
  async cancelLoop(loopId) {
    this.log(`Cancelling loop: ${loopId}`);

    const state = await this.stateManager.updateState(loopId, {
      status: LoopStatus.FAILED,
      failureReason: 'Manually cancelled by user',
      completedAt: new Date().toISOString(),
    });

    if (state) {
      this._broadcastCompletion(state);
    }
  }

  /**
   * Get loop status.
   *
   * @param {string} loopId
   * @returns {object} LoopState
   */
  async getLoopStatus(loopId) {
    return this.stateManager.readState(loopId);
  }

  /**
   * List all loops.
   *
   * @returns {Array<object>}
   */
  async listLoops() {
    return this.stateManager.listStates();
  }

  // ── Step Execution (public for testing, called internally) ───────────

  /**
   * Execute a single step within a loop iteration.
   * Handles the full lifecycle: prepare prompt, execute, update state, handle errors.
   *
   * @param {string} loopId
   * @param {number} stepIndex
   */
  async executeStep(loopId, stepIndex) {
    const state = await this.stateManager.readState(loopId);
    const stepConfig = state.cliSequence[stepIndex];

    if (!stepConfig) {
      this.log(`Invalid step index: ${stepIndex}`);
      await this._markFailed(loopId, 'Invalid step configuration');
      return;
    }

    this.log(
      `[Iteration ${state.currentIteration}] Step ${stepIndex + 1}/${state.cliSequence.length}: ${stepConfig.stepId}`
    );

    const startTime = Date.now();

    try {
      // Prepare prompt (replace variables)
      const prompt = stepConfig.promptTemplate
        ? this._replaceVariables(stepConfig.promptTemplate, state.stateVariables)
        : '';

      // Execute via injected callback
      const result = await this.executeQuery(prompt, {
        loopId,
        stepIndex,
        stepId: stepConfig.stepId,
        tool: stepConfig.tool,
        mode: stepConfig.mode || 'analysis',
      });

      const durationMs = Date.now() - startTime;

      // Update state after step
      await this._updateStateAfterStep(loopId, stepConfig, {
        output: result.output || '',
        exitCode: result.exitCode || 0,
        durationMs,
      });

      // Broadcast step completion
      this._broadcastStepCompletion(loopId, stepConfig.stepId, result.exitCode || 0, durationMs, result.output || '');

    } catch (error) {
      await this._handleError(loopId, stepConfig, error);
    }
  }

  /**
   * Check if the loop should terminate.
   * Public for testing — called internally by _runLoop.
   *
   * @param {string} loopId
   * @returns {boolean}
   */
  async checkTermination(loopId) {
    const state = await this.stateManager.readState(loopId);

    // Completed or failed
    if (state.status === LoopStatus.COMPLETED || state.status === LoopStatus.FAILED) {
      return true;
    }

    // Paused
    if (state.status === LoopStatus.PAUSED) {
      this.log(`Loop is paused: ${loopId}`);
      return true;
    }

    // Max iterations exceeded
    if (state.currentIteration > state.maxIterations) {
      this.log(`Max iterations reached: ${state.maxIterations}`);
      await this._markCompleted(loopId, 'Max iterations reached');
      return true;
    }

    return false;
  }

  // ── Internal: Loop execution ─────────────────────────────────────────

  /**
   * Main loop execution driver.
   * Runs steps sequentially until termination.
   *
   * @param {string} loopId
   */
  async _runLoop(loopId) {
    while (true) {
      // Check termination before each step
      if (await this.checkTermination(loopId)) {
        return;
      }

      const state = await this.stateManager.readState(loopId);
      const stepIndex = state.currentCliStep;

      await this.executeStep(loopId, stepIndex);

      // Re-read state to check if error handler changed status
      const updatedState = await this.stateManager.readState(loopId);
      if (
        updatedState.status === LoopStatus.PAUSED ||
        updatedState.status === LoopStatus.FAILED ||
        updatedState.status === LoopStatus.COMPLETED
      ) {
        return;
      }

      // Check if iteration completed (step rolled back to 0)
      if (updatedState.currentCliStep === 0 && stepIndex !== 0) {
        this.log(`Iteration ${updatedState.currentIteration - 1} completed`);

        // Evaluate success condition
        if (await this._evaluateSuccessCondition(updatedState)) {
          await this._markCompleted(loopId);
          return;
        }
      }
    }
  }

  // ── Internal: State updates ──────────────────────────────────────────

  /**
   * Update state after a successful step execution.
   *
   * @param {string} loopId
   * @param {object} stepConfig
   * @param {object} result - { output, exitCode, durationMs }
   */
  async _updateStateAfterStep(loopId, stepConfig, result) {
    const state = await this.stateManager.readState(loopId);

    // Update session mapping
    const sessionKey = `${stepConfig.tool}_${state.currentCliStep}`;
    const newSessionMapping = {
      ...state.sessionMapping,
      [sessionKey]: `${loopId}_step_${state.currentCliStep}`,
    };

    // Update state variables (capture step output)
    const newStateVariables = {
      ...state.stateVariables,
      [`${stepConfig.stepId}_stdout`]: result.output,
    };

    // Add execution record
    const executionRecord = {
      iteration: state.currentIteration,
      stepIndex: state.currentCliStep,
      stepId: stepConfig.stepId,
      tool: stepConfig.tool,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      timestamp: new Date().toISOString(),
    };

    const newExecutionHistory = [...(state.executionHistory || []), executionRecord];

    // Calculate next step
    let nextStep = state.currentCliStep + 1;
    let nextIteration = state.currentIteration;

    // If round complete, reset step and increment iteration
    if (nextStep >= state.cliSequence.length) {
      nextStep = 0;
      nextIteration += 1;
    }

    await this.stateManager.updateState(loopId, {
      sessionMapping: newSessionMapping,
      stateVariables: newStateVariables,
      executionHistory: newExecutionHistory,
      currentCliStep: nextStep,
      currentIteration: nextIteration,
    });
  }

  // ── Internal: Variable replacement ───────────────────────────────────

  /**
   * Replace [variable_name] placeholders in a template string.
   *
   * @param {string} template
   * @param {object} variables - Key-value pairs
   * @returns {string}
   */
  _replaceVariables(template, variables) {
    let result = template;

    for (const [key, value] of Object.entries(variables || {})) {
      const regex = new RegExp(`\\[${key}\\]`, 'g');
      result = result.replace(regex, String(value));
    }

    return result;
  }

  // ── Internal: Success condition evaluation ───────────────────────────

  /**
   * Evaluate the success condition expression.
   * Uses a restricted sandbox context with only state_variables and current_iteration.
   *
   * @param {object} state
   * @returns {boolean}
   */
  _evaluateSuccessCondition(state) {
    if (!state.successCondition) {
      return false;
    }

    try {
      // Security: Validate condition characters
      const unsafePattern = /[^\w\s\.\(\)\[\]\{\}\'\"\!\=\>\<\&\|\+\-\*\/\?\:]/;
      if (unsafePattern.test(state.successCondition)) {
        this.log('Unsafe success condition contains invalid characters');
        return false;
      }

      // Block dangerous patterns
      const blockedPatterns = [
        /process\./,
        /require\(/,
        /import\s/,
        /eval\(/,
        /Function\(/,
        /__proto__/,
        /constructor\[/,
      ];

      for (const pattern of blockedPatterns) {
        if (pattern.test(state.successCondition)) {
          this.log('Blocked dangerous pattern in success condition');
          return false;
        }
      }

      // Evaluate in restricted context
      const conditionFn = new Function(
        'state_variables',
        'current_iteration',
        `return (${state.successCondition});`
      );

      const result = conditionFn(
        state.stateVariables,
        state.currentIteration
      );

      return Boolean(result);
    } catch (error) {
      this.log(`Failed to evaluate success condition: ${error instanceof Error ? error.message : error}`);
      return false;
    }
  }

  // ── Internal: Error handling ─────────────────────────────────────────

  /**
   * Handle a step execution error according to the loop's error policy.
   *
   * @param {string} loopId
   * @param {object} stepConfig
   * @param {Error} error
   */
  async _handleError(loopId, stepConfig, error) {
    this.log(`Step failed: ${stepConfig.stepId} - ${error.message || error}`);

    const state = await this.stateManager.readState(loopId);

    switch (state.errorPolicy.onFailure) {
      case 'pause':
        await this.pauseLoop(loopId, `Step ${stepConfig.stepId} failed: ${error.message || error}`);
        break;

      case 'retry':
        if (state.errorPolicy.retryCount < (state.errorPolicy.maxRetries || 3)) {
          this.log(
            `Retrying... (${state.errorPolicy.retryCount + 1}/${state.errorPolicy.maxRetries})`
          );
          await this.stateManager.updateState(loopId, {
            errorPolicy: {
              ...state.errorPolicy,
              retryCount: state.errorPolicy.retryCount + 1,
            },
          });
          // Re-execute current step (will happen on next loop iteration)
        } else {
          await this._markFailed(
            loopId,
            `Max retries exceeded for step ${stepConfig.stepId}`
          );
        }
        break;

      case 'fail_fast':
      default:
        await this._markFailed(
          loopId,
          `Step ${stepConfig.stepId} failed: ${error.message || error}`
        );
        break;
    }
  }

  // ── Internal: Status transitions ─────────────────────────────────────

  /**
   * Mark a loop as completed.
   *
   * @param {string} loopId
   * @param {string} [reason]
   */
  async _markCompleted(loopId, reason) {
    this.log(`Loop completed: ${loopId}`);
    if (reason) {
      this.log(reason);
    }

    const state = await this.stateManager.updateState(loopId, {
      status: LoopStatus.COMPLETED,
      completedAt: new Date().toISOString(),
    });

    if (state) {
      this._broadcastCompletion(state);
    }
  }

  /**
   * Mark a loop as failed.
   *
   * @param {string} loopId
   * @param {string} reason
   */
  async _markFailed(loopId, reason) {
    this.log(`Loop failed: ${loopId} - ${reason}`);

    const state = await this.stateManager.updateState(loopId, {
      status: LoopStatus.FAILED,
      failureReason: reason,
      completedAt: new Date().toISOString(),
    });

    if (state) {
      this._broadcastCompletion(state);
    }
  }

  // ── Internal: Event broadcasting ─────────────────────────────────────

  /**
   * Broadcast a loop state update event.
   *
   * @param {object} state
   */
  _broadcastStateUpdate(state) {
    this._emitLoopUpdate({
      action: 'LOOP_STATE_UPDATE',
      loopId: state.loopId,
      status: state.status,
      currentIteration: state.currentIteration,
      currentCliStep: state.currentCliStep,
      updatedAt: state.updatedAt,
    });
  }

  /**
   * Broadcast a loop completion event.
   *
   * @param {object} state
   */
  _broadcastCompletion(state) {
    this._emitLoopUpdate({
      action: 'LOOP_COMPLETED',
      loopId: state.loopId,
      finalStatus: state.status === LoopStatus.COMPLETED ? 'completed' : 'failed',
      totalIterations: state.currentIteration,
      reason: state.failureReason,
    });
  }

  /**
   * Broadcast a step completion event.
   *
   * @param {string} loopId
   * @param {string} stepId
   * @param {number} exitCode
   * @param {number} durationMs
   * @param {string} output
   */
  _broadcastStepCompletion(loopId, stepId, exitCode, durationMs, output) {
    this._emitLoopUpdate({
      action: 'LOOP_STEP_COMPLETED',
      loopId,
      stepId,
      exitCode,
      durationMs,
      output,
    });
  }

  // ── Internal: Utilities ──────────────────────────────────────────────

  /**
   * Generate a unique loop ID from the task ID and timestamp.
   *
   * @param {string} taskId
   * @returns {string}
   */
  _generateLoopId(taskId) {
    const timestamp = new Date().toISOString().replace(/[-:]/g, '').split('.')[0];
    return `loop-${taskId}-${timestamp}`;
  }
}
