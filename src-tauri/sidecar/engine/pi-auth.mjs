/**
 * Pi AI Auth - Provider key detection from environment variables
 *
 * Checks which Pi-supported providers have API keys configured in process.env.
 * The @earendil-works/pi-ai/compat SDK auto-reads these same env vars when available,
 * so no explicit AuthStorage injection is needed. This module provides
 * discovery utilities so the model router (IMPL-002) can determine which
 * providers are available.
 *
 * @module engine/pi-auth
 */

import { PROVIDER_ENV_MAP } from './pi-providers.mjs';

// pi-auth also needs Anthropic for auth *detection* (listing which providers have keys).
// The shared PROVIDER_ENV_MAP excludes anthropic (Pi can't route to it), so we extend locally.
const AUTH_DETECTION_MAP = {
  ...PROVIDER_ENV_MAP,
  'anthropic':              'ANTHROPIC_API_KEY',
};

const ASCII_WHITESPACE_BYTES = new Set([9, 10, 11, 12, 13, 32]);
const AZURE_HOST_SUFFIXES = ['openai.azure.com', 'cognitiveservices.azure.com', 'ai.azure.com'];

export function isOpaqueProviderKey(value) {
  if (typeof value !== 'string') return false;
  const bytes = Buffer.from(value, 'utf8');
  return bytes.length >= 1 && bytes.length <= 8192
    && bytes.every(byte => byte >= 0x21 && byte <= 0x7e);
}

export function isWorkerCandidateAbsent(value) {
  if (value === undefined || value === null) return true;
  if (typeof value !== 'string') return false;
  const bytes = Buffer.from(value, 'utf8');
  return bytes.length === 0 || bytes.every(byte => ASCII_WHITESPACE_BYTES.has(byte));
}

export function normalizeAzureOpenAIBaseUrl(value) {
  if (typeof value !== 'string') return undefined;
  let parsed;
  try { parsed = new URL(value); } catch { return undefined; }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password
      || parsed.search || parsed.hash || parsed.port || parsed.pathname !== '/') return undefined;
  const host = parsed.hostname.toLowerCase();
  if (!AZURE_HOST_SUFFIXES.some(suffix => host.endsWith(`.${suffix}`))) return undefined;
  return parsed.origin;
}

/**
 * Ordered list of provider names that Orion supports routing to via Pi AI.
 */
const SUPPORTED_PROVIDERS = Object.keys(AUTH_DETECTION_MAP);

/**
 * Returns an array of supported providers that have API keys configured
 * in the current process environment.
 *
 * @returns {Array<{ provider: string, envVar: string, hasKey: boolean }>}
 */
export function getConfiguredProviders() {
  return SUPPORTED_PROVIDERS
    .filter(provider => hasProviderKey(provider))
    .map(provider => ({
      provider,
      envVar: AUTH_DETECTION_MAP[provider],
      hasKey: true,
    }));
}

/**
 * Quick check whether a specific provider has an API key set.
 *
 * @param {string} provider - Pi AI provider name (e.g. 'openai', 'google')
 * @returns {boolean}
 */
export function hasProviderKey(provider) {
  const envVar = AUTH_DETECTION_MAP[provider];
  if (!envVar) return false;
  const key = process.env[envVar];
  if (provider === 'vercel-ai-gateway') return isOpaqueProviderKey(key);
  if (provider === 'azure-openai-responses') {
    return isOpaqueProviderKey(key)
      && normalizeAzureOpenAIBaseUrl(process.env.AZURE_OPENAI_BASE_URL) !== undefined;
  }
  return key !== undefined && key !== null && key !== '';
}

/**
 * Returns the full list of providers Orion supports via Pi AI.
 * Useful for UI rendering (grayed-out unconfigured providers).
 *
 * @returns {string[]}
 */
export function getSupportedProviders() {
  return [...SUPPORTED_PROVIDERS];
}

/**
 * Returns the env var name for a given provider.
 *
 * @param {string} provider - Pi AI provider name
 * @returns {string|undefined}
 */
export function getProviderEnvVar(provider) {
  return AUTH_DETECTION_MAP[provider];
}
