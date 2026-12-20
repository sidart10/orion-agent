/**
 * Engine barrel export
 *
 * Re-exports all engine modules for convenient imports.
 *
 * @module engine
 */

export { routeModel } from './model-router.mjs';
export { translatePiEvent } from './pi-events.mjs';
export { stripClaudePatterns, adaptPromptForPi } from './pi-prompt-adapter.mjs';
export { createOrionTools } from './pi-tools.mjs';
export { loadAgentCatalog, getAgentDef, formatAgentCatalogForPrompt, clearAgentCache } from './pi-agent-loader.mjs';
export { bridgeMcpTools } from './mcp-bridge.mjs';
export {
  hasProviderKey,
  getConfiguredProviders,
  getSupportedProviders,
  getProviderEnvVar,
} from './pi-auth.mjs';
export {
  getAgentModel,
  getAgentsWithModels,
  resetAgentModelCache,
} from './agent-model.mjs';
export {
  createOrResumeSession,
  getSessionDir,
  hasSessionFiles,
  hasUsableSessionFiles,
  disposeSession,
  deleteSession,
  buildCrossEngineContext,
} from './pi-session-manager.mjs';
export { createOrionHookExtension, loadHooksConfig, pruneOldToolResults } from './pi-hook-adapter.mjs';
