/**
 * CCW Shared Constants
 *
 * Mode types, status enums, keyword patterns, and other constants
 * shared across CCW hooks and services.
 */

// ── Loop / Session Status ───────────────────────────────────────────────

export const LoopStatus = {
  CREATED: 'created',
  RUNNING: 'running',
  PAUSED: 'paused',
  COMPLETED: 'completed',
  FAILED: 'failed',
};

// ── Skill State ─────────────────────────────────────────────────────────

export const SkillAction = {
  INIT: 'init',
  DEVELOP: 'develop',
  DEBUG: 'debug',
  VALIDATE: 'validate',
  COMPLETE: 'complete',
};

export const SkillMode = {
  INTERACTIVE: 'interactive',
  AUTO: 'auto',
};

// ── CLI Tool Types ──────────────────────────────────────────────────────

export const CliTool = {
  GEMINI: 'gemini',
  QWEN: 'qwen',
  CODEX: 'codex',
  BASH: 'bash',
};

export const CliStepMode = {
  ANALYSIS: 'analysis',
  WRITE: 'write',
  REVIEW: 'review',
};

// ── Error Policy ────────────────────────────────────────────────────────

export const ErrorPolicy = {
  PAUSE: 'pause',
  RETRY: 'retry',
  FAIL_FAST: 'fail_fast',
};

// ── Keyword Types (priority order — lower index = higher priority) ─────

export const KEYWORD_PRIORITY = [
  'cancel',
  'ralph',
  'autopilot',
  'ultrapilot',
  'team',
  'ultrawork',
  'swarm',
  'pipeline',
  'ralplan',
  'plan',
  'tdd',
  'ultrathink',
  'deepsearch',
  'analyze',
  'codex',
  'gemini',
];

// ── Continuation State ──────────────────────────────────────────────────

export const ContinuationReason = {
  CONTEXT_LIMIT: 'context_limit',
  USER_ABORT: 'user_abort',
  ERROR: 'error',
  CHECKPOINT: 'checkpoint',
};
