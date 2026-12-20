/**
 * CCW (Claude Code Workflows) — Module Entry Point
 *
 * Re-exports all public APIs from config, hooks, and services submodules.
 */

// Config / paths
export {
  getCcwRoot,
  getCcwRootForRead,
  getCcwProjectPaths,
  getCcwProjectPathsForRead,
  ensureCcwDir,
  pathToFolderName,
} from './config/paths.mjs';

// Shared constants
export {
  LoopStatus,
  SkillAction,
  SkillMode,
  CliTool,
  CliStepMode,
  ErrorPolicy,
  KEYWORD_PRIORITY,
  ContinuationReason,
} from './types.mjs';

// Hooks (Phase 2)
export { isContextLimitStop, getMatchingContextPattern } from './hooks/context-limit-detector.mjs';
export { isUserAbort, shouldAllowContinuation } from './hooks/user-abort-detector.mjs';
export { detectKeywords, getAllKeywords, getPrimaryKeyword } from './hooks/keyword-detector.mjs';

// Services (Phase 3)
export {
  validateSessionId,
  getSessionStatePath,
  getSessionStatePathForRead,
  loadSessionState,
  saveSessionState,
  deleteSessionState,
  updateSessionState,
  incrementSessionLoad,
} from './services/session-state.mjs';

export {
  createCheckpointService,
  DEFAULT_MAX_CHECKPOINTS,
} from './services/checkpoint.mjs';

export {
  createModeRegistry,
  MODE_CONFIGS,
  EXCLUSIVE_MODES,
  STALE_MARKER_THRESHOLD,
} from './services/mode-registry.mjs';

export {
  KEYWORD_TO_MODE,
  getWorkflowConfig,
  isModeKeyword,
  getModeKeywords,
} from './services/mode-workflow-map.mjs';

export {
  buildContinuationContext,
  buildRecoveryContext,
} from './services/hook-context.mjs';

export {
  createSessionEndHandler,
} from './services/session-end.mjs';

// Orchestration Engine (Phase 4)
export { FlowExecutor, executeFlow, executeFlowById, interpolate, interpolateObject } from './services/flow-executor.mjs';
export { createFlow, getFlow, listFlows, updateFlow, deleteFlow, duplicateFlow } from './services/flow-crud.mjs';
export { QueueScheduler, QueueItemStatus, QueueSchedulerStatus } from './services/queue-scheduler.mjs';
export { assembleInstruction, interpolateTemplate, assembleInstructions } from './services/instruction-assembler.mjs';
export { getLaunchConfig, isKnownMode, getKnownModes, buildLaunchConfig } from './services/launch-registry.mjs';

// Loop Tools (Phase 4)
export { LoopManager } from './tools/loop-manager.mjs';
export { LoopStateManager } from './tools/loop-state-manager.mjs';
export { LoopTaskManager } from './tools/loop-task-manager.mjs';
