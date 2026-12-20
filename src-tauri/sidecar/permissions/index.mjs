// Permissions module barrel export

// Context (minimal - only request ID for hook error routing)
export {
  getCurrentRequestId,
  setCurrentRequestId,
} from './context.mjs';

// Pending permissions
export {
  waitForPermissionResponse,
  waitForQuestionResponse,
  handlePermissionResponse,
  preparePermissionResponse,
  abortPermissionResponse,
  cancelPermissionResponsesForOwner,
  handleQuestionResponse,
  cleanupPending,
} from './pending.mjs';

// Danger detection
export {
  getDangerLevel,
  getMcpToolDangerLevel,
  extractDangerPatterns,
  sanitizeInput,
} from './danger.mjs';

// Main callback factory + helpers
export { createCanUseTool, extractToolPath, isWithinProject } from './canUseTool.mjs';
export {
  decideToolAccess,
  findActiveToolRule,
  isCanonicalToolKey,
  ACCESS_DECISION_REASONS,
} from './decide-tool-access.mjs';
