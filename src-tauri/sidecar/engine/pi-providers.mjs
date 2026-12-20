/**
 * Shared provider constants for Pi engine.
 * Single source of truth — imported by pi-auth.mjs and pi-model-registry.mjs.
 *
 * @module engine/pi-providers
 */

/**
 * Map of Pi AI provider names to their expected environment variable names.
 *
 * 'anthropic' is EXCLUDED from env-key registration because in Orion,
 * ANTHROPIC_API_KEY is either a direct SDK key (legacy) or a proxy placeholder
 * ("proxy-mode-no-key-needed"). Pi-routed Anthropic models are available only
 * through the file-backed Anthropic OAuth credential in AuthStorage.
 * Registering ANTHROPIC_API_KEY in Pi's ModelRegistry would cause 401s when
 * switch_model tries to use the proxy placeholder as a real API key.
 */
export const PROVIDER_ENV_MAP = {
  'azure-openai-responses': 'AZURE_OPENAI_API_KEY',
  'cerebras':               'CEREBRAS_API_KEY',
  'deepseek':               'DEEPSEEK_API_KEY',
  'google':                 'GEMINI_API_KEY',
  'groq':                   'GROQ_API_KEY',
  'minimax':                'MINIMAX_API_KEY',
  'mistral':                'MISTRAL_API_KEY',
  'openai':                 'OPENAI_API_KEY',
  'openrouter':             'OPENROUTER_API_KEY',
  'vercel-ai-gateway':      'AI_GATEWAY_API_KEY',
  'xai':                    'XAI_API_KEY',
  'zai':                    'ZAI_API_KEY',
};
