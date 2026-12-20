/**
 * CCW Hook Context Builder
 *
 * Builds context objects that hooks inject via additionalContext.
 * Consolidates formatting logic used by continuation-hook and recovery-handler.
 */

// ── Continuation Context ─────────────────────────────────────────────────

/**
 * Build a continuation context block for hook injection.
 *
 * @param {object} opts
 * @param {string} opts.reason - Why continuation was triggered
 * @param {string} [opts.sessionId] - Previous session ID
 * @param {string} [opts.activeMode] - Active execution mode
 * @param {object} [opts.checkpoint] - Checkpoint object
 * @returns {string} XML-tagged context block
 */
export function buildContinuationContext({ reason, sessionId, activeMode, checkpoint }) {
  const lines = ['<ccw-continuation>'];
  lines.push(`reason: ${reason}`);

  if (sessionId) {
    lines.push(`session: ${sessionId}`);
  }

  if (activeMode) {
    lines.push(`mode: ${activeMode}`);
  }

  if (checkpoint) {
    lines.push(`checkpoint: ${checkpoint.id}`);
    if (checkpoint.trigger) {
      lines.push(`checkpoint_trigger: ${checkpoint.trigger}`);
    }
  }

  lines.push('</ccw-continuation>');
  return lines.join('\n');
}

// ── Recovery Context ─────────────────────────────────────────────────────

/**
 * Format a checkpoint into a human-readable recovery message.
 *
 * @param {object} checkpoint
 * @returns {string} Markdown recovery message
 */
export function buildRecoveryContext(checkpoint) {
  if (!checkpoint) return '';

  const lines = ['# Session Recovery (CCW Checkpoint)'];
  lines.push(`**ID:** ${checkpoint.id}`);
  lines.push(`**Created:** ${checkpoint.created_at}`);
  lines.push(`**Trigger:** ${checkpoint.trigger}`);

  if (checkpoint.session_id) {
    lines.push(`**Session:** ${checkpoint.session_id}`);
  }

  if (checkpoint.mode_states) {
    const activeModes = Object.entries(checkpoint.mode_states)
      .filter(([, v]) => v?.active)
      .map(([k]) => k);

    if (activeModes.length > 0) {
      lines.push(`**Active Modes:** ${activeModes.join(', ')}`);
    }
  }

  if (checkpoint.workflow_state) {
    const ws = checkpoint.workflow_state;
    lines.push(`**Workflow:** ${ws.type} (phase: ${ws.phase})`);
  }

  if (checkpoint.todo_summary) {
    const todo = checkpoint.todo_summary;
    const total = (todo.pending || 0) + (todo.in_progress || 0) + (todo.completed || 0);
    if (total > 0) {
      lines.push(`**TODOs:** ${todo.pending} pending, ${todo.in_progress} in progress, ${todo.completed} completed`);
    }
  }

  return lines.join('\n');
}
