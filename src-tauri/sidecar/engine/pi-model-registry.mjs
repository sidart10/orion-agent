/**
 * Pi Model Registry - Bridges Orion env vars to Pi SDK's ModelRegistry
 *
 * Creates a singleton ModelRegistry.inMemory() and registers providers
 * from process.env using the shared PROVIDER_ENV_MAP from pi-providers.mjs.
 *
 * Uses AuthStorage.inMemory() (not a custom shim) to satisfy the ModelRegistry
 * constructor. registerProvider() bypasses AuthStorage entirely by writing to
 * providerRequestConfigs (verified: hasConfiguredAuth checks both).
 *
 * Also supports Ollama (local models) — registered with baseUrl + dummy apiKey
 * when OLLAMA_BASE_URL is set. Pi SDK treats Ollama as an OpenAI-compatible
 * endpoint at http://localhost:11434/v1.
 *
 * @module engine/pi-model-registry
 */

import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ModelRegistry, AuthStorage } from '@earendil-works/pi-coding-agent';
import { getModel } from '@earendil-works/pi-ai/compat';
import { PROVIDER_ENV_MAP } from './pi-providers.mjs';
import { isPiProviderProxied, buildProxiedPiBaseUrl, getPiProxyIdentity } from './pi-proxy-config.mjs';
import { resolveCodexCliCredential } from './codex-cli-import.mjs';
import { getOrionHome } from '../lib/paths.mjs';
import {
  ORION_ANTHROPIC_BASE_CONTEXT,
  ORION_ANTHROPIC_1M_CONTEXT,
  ORION_ANTHROPIC_1M_BETA,
} from '../config/constants.mjs';

/**
 * Path to the Pi OAuth token store.
 *
 * Historical note: the directory is still named `codex-oauth` because the
 * ChatGPT/Codex account flow shipped first. The file is now the shared Pi
 * subscription auth store for built-in OAuth providers such as `openai-codex`
 * and `anthropic`.
 *
 * A FILE-backed AuthStorage at this path lets pi-coding-agent persist ROTATED
 * refresh tokens across sidecar restarts (refreshOAuthTokenWithLock writes back
 * here); an in-memory store would drop the rotated token and force re-auth every
 * launch.
 */
export function getPiOAuthAuthPath() {
  return join(getOrionHome(), '.orion', 'codex-oauth', 'auth.json');
}

/** Back-compat alias for existing Codex callers/tests. */
export function getCodexAuthPath() {
  return getPiOAuthAuthPath();
}

/** @type {{ modelRegistry: ModelRegistry, authStorage: AuthStorage } | null} */
let cached = null;

/** Default Ollama endpoint */
const DEFAULT_OLLAMA_URL = 'http://localhost:11434/v1';

// =============================================================================
// Internal `orion-anthropic` provider.
//
// The Orion-owned bare-claude transport: bare `claude-*` routes to this
// provider through pi-model-resolver. It
// is deliberately DISTINCT from Pi's built-in `anthropic` provider — that
// slug stays the explicit Claude-subscription OAuth route (D2, untouched).
// Not in PI_PROVIDERS and not in PROVIDER_ENV_MAP
// (its transport is typed below, never env-key registration — the 401 trap).
// =============================================================================

/** Internal provider slug for Orion-owned bare-claude traffic. */
export const ORION_ANTHROPIC_PROVIDER = 'orion-anthropic';

/**
 * The reachable bare-claude ids: the 4 chatSettingsStore MODEL_REGISTRY base
 * ids ([1m] variants are per-query clones, never separate registry entries)
 * plus the runtime-only cron default (BACKGROUND_MODEL_DEFAULTS). The
 * offered-models gate (scripts/check-offered-models.mjs) checks that every
 * offered claude id resolves in the pinned pi-ai catalog; it does NOT check
 * membership in this list — add new bare claude ids here by hand. Store <->
 * list parity is asserted by
 * tests/integration/sidecar/pi-claude-context-variants.spec.ts.
 */
export const ORION_ANTHROPIC_MODEL_IDS = Object.freeze([
  'claude-sonnet-4-6',
  'claude-opus-4-8',
  'claude-opus-4-7',
  'claude-opus-4-6',
  'claude-haiku-4-5-20251001',
]);

/**
 * Typed configuration error for the orion-anthropic transport. Fail-closed:
 * a misconfigured env throws at registry build instead of interpolating an
 * absent token into requests. `code` values:
 *   ORION_ANTHROPIC_NO_TRANSPORT       neither Credits pair nor BYOK key
 *   ORION_ANTHROPIC_TRANSPORT_CONFLICT partial Credits pair, or BYOK key
 *                                      alongside the Credits pair (Rust
 *                                      guarantees mutual exclusivity — both
 *                                      present means a broken env)
 *   ORION_ANTHROPIC_IDENTITY_MISMATCH  device identity != ANTHROPIC_AUTH_TOKEN
 *   ORION_ANTHROPIC_MODEL_UNKNOWN      required id absent from the pinned
 *                                      pi-ai catalog (no hand-typed facts)
 */
export class OrionAnthropicConfigurationError extends Error {
  /**
   * @param {string} message
   * @param {string} code
   */
  constructor(message, code) {
    super(message);
    this.name = 'OrionAnthropicConfigurationError';
    this.code = code;
  }
}

/**
 * Register the internal `orion-anthropic` provider on a ModelRegistry.
 *
 * Transport detection is typed and fail-closed (Rust stages exactly one mode
 * per H5/VAL-010: Credits stages ANTHROPIC_BASE_URL + ANTHROPIC_AUTH_TOKEN
 * and never ANTHROPIC_API_KEY; BYOK/DirectApi stages the key and env_removes
 * the pair):
 *
 *   Credits: baseUrl = ANTHROPIC_BASE_URL (the Worker Anthropic text proxy),
 *     apiKey = ANTHROPIC_AUTH_TOKEN (the device id — a UUID, never
 *     `sk-ant-oat*`, so pi-ai's anthropic-messages stays on the API-key
 *     branch: no claude-code/oauth beta injection). `authHeader: true` makes
 *     the registry inject `Authorization: Bearer <device>` — the header the
 *     Worker authenticates.
 *   BYOK: baseUrl = https://api.anthropic.com, apiKey = ANTHROPIC_API_KEY
 *     (x-api-key branch; user's own key, never Orion-billed).
 *
 * Model descriptors are CLONED from the pinned pi-ai bundled catalog
 * (getModel('anthropic', id)) — no hand-typed provider facts — with two
 * route-controlled overrides: `contextWindow` pinned to the documented
 * 200K base (the bundled sonnet/opus descriptors ship 1M; Orion's base/1M
 * split is a routing constant, and 1M arrives only via the per-query
 * wants1M clone in pi-session), and per-model `baseUrl` left unset so the
 * provider baseUrl wins in both modes.
 *
 * `registerProvider` with `models[]` is a FULL REPLACEMENT of the provider's
 * catalog — safe here because `orion-anthropic` is a new slug with no
 * built-in models; Pi's global registry state for other providers (including
 * `anthropic`) is never mutated.
 *
 * @param {ModelRegistry} modelRegistry - Registry to register on.
 * @param {NodeJS.ProcessEnv} [env=process.env] - Injectable env (test seam).
 * @throws {OrionAnthropicConfigurationError}
 */
/**
 * Classify the `orion-anthropic` transport staged in `env`, WITHOUT
 * registering anything.
 *
 * Spec 9 Task 16. This detection used to exist only as control flow inside
 * `registerOrionAnthropicProvider`, while the decision of WHETHER to register
 * was a separate boolean at the call site. The two drifted: the call site
 * gated on "any ANTHROPIC_* var is set", so a half-staged Credits pair (or a
 * conflicting pair) skipped registration silently instead of raising the typed
 * error this function names. Callers that need the DISTINCTION — notably the
 * installed smoke, which must tell "the owner staged no credentials"
 * (BLOCKED_CREDENTIALS) apart from "the runtime is broken" (FAIL) — can now
 * ask directly instead of inferring it from a downstream lookup miss.
 *
 * CONTRACT: `mode` and `code` are mutually exclusive. A non-null `code` always
 * comes with a null `mode`, and vice versa; exactly one is non-null.
 *
 * @param {NodeJS.ProcessEnv} [env=process.env]
 * @returns {{ mode: 'credits'|'byok'|null, code: string|null, message: string|null }}
 */
export function classifyOrionAnthropicTransport(env = process.env) {
  const baseUrl = env.ANTHROPIC_BASE_URL;
  const authToken = env.ANTHROPIC_AUTH_TOKEN;
  const byokKey = env.ANTHROPIC_API_KEY;

  const hasCreditsPair = Boolean(baseUrl && authToken);
  const hasPartialPair = Boolean(baseUrl || authToken) && !hasCreditsPair;

  if (byokKey && (baseUrl || authToken)) {
    return {
      mode: null,
      code: 'ORION_ANTHROPIC_TRANSPORT_CONFLICT',
      message:
        'orion-anthropic: ANTHROPIC_API_KEY and the Credits proxy pair are both staged — ' +
        'Rust guarantees mutual exclusivity (H5/VAL-010); refusing to pick a transport',
    };
  }
  if (hasPartialPair) {
    return {
      mode: null,
      code: 'ORION_ANTHROPIC_TRANSPORT_CONFLICT',
      message:
        `orion-anthropic: partial Credits pair (${baseUrl ? 'ANTHROPIC_BASE_URL' : 'ANTHROPIC_AUTH_TOKEN'} ` +
        'without its counterpart) — refusing to register a half-configured transport',
    };
  }
  if (!hasCreditsPair && !byokKey) {
    return {
      mode: null,
      code: 'ORION_ANTHROPIC_NO_TRANSPORT',
      message:
        'orion-anthropic: no transport configured (need ANTHROPIC_BASE_URL + ANTHROPIC_AUTH_TOKEN ' +
        'for Orion Credits, or ANTHROPIC_API_KEY for Anthropic BYOK)',
    };
  }
  return { mode: hasCreditsPair ? 'credits' : 'byok', code: null, message: null };
}

export function registerOrionAnthropicProvider(modelRegistry, env = process.env) {
  const baseUrl = env.ANTHROPIC_BASE_URL;
  const authToken = env.ANTHROPIC_AUTH_TOKEN;
  const byokKey = env.ANTHROPIC_API_KEY;

  // Spec 9 Task 16: one source of truth, shared with the registration gate.
  const transport = classifyOrionAnthropicTransport(env);
  if (transport.code) {
    throw new OrionAnthropicConfigurationError(transport.message, transport.code);
  }
  const hasCreditsPair = transport.mode === 'credits';

  if (hasCreditsPair) {
    // Identity agreement: when a device identity is resolvable from the same
    // env, it MUST match ANTHROPIC_AUTH_TOKEN (config.rs stages both from
    // get_or_create_device_id — disagreement means a spliced/stale env).
    const identity = getPiProxyIdentity(env);
    if (identity && identity.deviceId !== authToken) {
      throw new OrionAnthropicConfigurationError(
        'orion-anthropic: device identity disagrees with ANTHROPIC_AUTH_TOKEN — refusing to ' +
          'register with an ambiguous Credits identity',
        'ORION_ANTHROPIC_IDENTITY_MISMATCH',
      );
    }
  }

  const models = ORION_ANTHROPIC_MODEL_IDS.map((id) => {
    const bundled = getModel('anthropic', id);
    if (!bundled) {
      throw new OrionAnthropicConfigurationError(
        `orion-anthropic: ${id} is absent from the pinned pi-ai anthropic catalog — ` +
          'refusing to hand-author a descriptor (update the pi-ai pin or the id list)',
        'ORION_ANTHROPIC_MODEL_UNKNOWN',
      );
    }
    return {
      id,
      name: bundled.name,
      api: bundled.api, // 'anthropic-messages' — cloned, not hand-typed
      reasoning: bundled.reasoning,
      ...(bundled.thinkingLevelMap ? { thinkingLevelMap: bundled.thinkingLevelMap } : {}),
      input: bundled.input,
      cost: bundled.cost, // billing-inert (Pi-side display only; §6 invariants)
      contextWindow: ORION_ANTHROPIC_BASE_CONTEXT,
      maxTokens: bundled.maxTokens,
      ...(bundled.compat ? { compat: bundled.compat } : {}),
      // NO per-model baseUrl: the provider baseUrl (proxy or api.anthropic.com)
      // must win. NO headers here: the 1M beta is a per-query clone.
    };
  });

  if (hasCreditsPair) {
    modelRegistry.registerProvider(ORION_ANTHROPIC_PROVIDER, {
      name: 'Orion Anthropic (Credits)',
      baseUrl,
      apiKey: authToken,
      authHeader: true,
      models,
    });
  } else {
    modelRegistry.registerProvider(ORION_ANTHROPIC_PROVIDER, {
      name: 'Orion Anthropic (BYOK)',
      baseUrl: 'https://api.anthropic.com',
      apiKey: byokKey,
      models,
    });
  }
}

/**
 * Per-query context-variant clone for orion-anthropic routes (Spec 3).
 *
 * `[1m]` variants share ONE registry entry (base descriptor, 200K window);
 * the 1M shape is produced here as a per-query clone: `contextWindow`
 * becomes the documented 1M constant and the `context-1m-2025-08-07` beta
 * is set via `model.headers` (pi-ai's anthropic-messages merges
 * `model.headers` into the request client's default headers; on the
 * API-key branch — the only branch a UUID/`sk-ant-api` key can take — a
 * model-owned `anthropic-beta` REPLACES the branch's built-in beta list).
 * That REPLACE is safe ONLY for models with `compat.forceAdaptiveThinking`
 * (sonnet/opus families), where pi-ai skips the interleaved-thinking beta;
 * for models WITHOUT it (claude-haiku-4-5-*) the clone would clobber a
 * needed beta — which is why the resolver's ORION_ANTHROPIC_1M_CAPABLE_IDS
 * allowlist rejects `[1m]` on those ids upstream, so a non-capable route
 * can never reach this clone with wants1M set. The transport integration
 * spec pins the exact wire value.
 *
 * Pure and non-mutating: the shared registry descriptor is never touched
 * (same discipline as the VAL-033 OpenRouter guard clone). Returns the
 * input unchanged for bare routes, foreign providers, or missing input.
 *
 * MUST agree with the pi-query-lifecycle gauge resolver so descriptor,
 * compaction (Pi SDK derives thresholds from the descriptor window),
 * contextTokens, and complete.contextWindow line up.
 *
 * @param {object|null|undefined} model - Resolved registry model descriptor.
 * @param {{ provider?: string, wants1M?: boolean }|null|undefined} route
 * @returns {object|null|undefined} The clone (wants1M) or the input model.
 */
export function applyOrionAnthropicContextVariant(model, route) {
  if (!model || route?.provider !== ORION_ANTHROPIC_PROVIDER || !route.wants1M) {
    return model;
  }
  return {
    ...model,
    contextWindow: ORION_ANTHROPIC_1M_CONTEXT,
    headers: { ...model.headers, 'anthropic-beta': ORION_ANTHROPIC_1M_BETA },
  };
}

/**
 * Get or create the singleton ModelRegistry.
 *
 * On first call, creates ModelRegistry.inMemory() and registers all providers
 * that have API keys in process.env. Subsequent calls return the cached instance.
 *
 * @returns {{ modelRegistry: ModelRegistry, authStorage: AuthStorage }}
 */
export function getOrCreateModelRegistry() {
  if (cached) return cached;

  // Prefer the OFFICIAL Codex CLI token. `codex login` (and the Codex VS Code
  // extension) write ~/.codex/auth.json with a ChatGPT-subscription token whose
  // JWT carries the real `chatgpt_plan_type='plus'` entitlement. pi-coding-agent's
  // own in-app PKCE login mints a DIFFERENT token OpenAI tags 'prolite' and
  // throttles. When the official token is present + unexpired, SYNC it into Orion's
  // file-backed store so the Plus token replaces any self-minted prolite one.
  //
  // ~/.codex/auth.json is the source of truth — we re-import on each build and
  // NEVER write back to it (the codex CLI / VS Code keeps it fresh). This is the
  // dueling-refresh mitigation: only one party rotates the shared file.
  const codexAuthPathForSync = getPiOAuthAuthPath();
  const cliCred = resolveCodexCliCredential();
  if (cliCred) {
    mkdirSync(dirname(codexAuthPathForSync), { recursive: true, mode: 0o700 });
    const store = AuthStorage.create(codexAuthPathForSync);
    const existing = store.get('openai-codex');
    // Idempotent: only write when absent or the access token differs — avoids
    // needless rewrites + churning the file on every registry build.
    if (!existing || existing.access !== cliCred.access) {
      store.set('openai-codex', {
        type: 'oauth',
        access: cliCred.access,
        refresh: cliCred.refresh,
        expires: cliCred.expires,
      });
      // NEVER log the token — only the non-secret plan type.
      console.error(
        `[pi-model-registry] Synced Codex CLI token (plan=${cliCred.planType ?? 'unknown'}) — using official ~/.codex login`,
      );
    }
  }

  // Pi subscription OAuth: when the user has signed in to any built-in Pi OAuth
  // provider, tokens live in a 0600 file-backed store. `openai-codex` and
  // `anthropic` are BUILT-IN pi OAuth providers, so simply pointing AuthStorage
  // at that file surfaces their models — AuthStorage's ctor reload() reads the
  // file, and ModelRegistry's ctor loadModels() consults provider auth. No
  // registerOAuthProvider / refresh() needed. Falls back to the in-memory store
  // when the file is absent (incl. cron/no-vault).
  const piOAuthAuthPath = getPiOAuthAuthPath();
  const piOAuthSignedIn = existsSync(piOAuthAuthPath);
  const authStorage = piOAuthSignedIn ? AuthStorage.create(piOAuthAuthPath) : AuthStorage.inMemory();
  const modelRegistry = ModelRegistry.inMemory(authStorage);

  let registered = 0;
  const registeredNames = [];
  for (const [provider, envVar] of Object.entries(PROVIDER_ENV_MAP)) {
    const apiKey = process.env[envVar];
    // Phase 2 (PLAN-billing-enforcement-hardening §7 2.2): a PROXIED pooled
    // provider routes through the Worker /pi/:provider chokepoint — baseUrl
    // is rewritten to the proxy and the DEVICE identity replaces the key
    // (the Worker swaps in the real pooled key server-side). BYOK providers
    // never take this branch (isPiProviderProxied excludes them, E3).
    // registerProvider with baseUrl-only config takes pi-coding-agent's
    // "override existing models' URLs" path, so every catalog model for the
    // provider re-derives — and every resetModelRegistry() call re-evaluates
    // this branch on the next build (E4).
    if (isPiProviderProxied(provider)) {
      const identity = getPiProxyIdentity();
      const baseUrl = buildProxiedPiBaseUrl(provider);
      modelRegistry.registerProvider(provider, { apiKey: identity.deviceId, baseUrl });
      // AuthStorage resolves keys env-var-BEFORE-providerConfig, so the pooled
      // env key (e.g. GEMINI_API_KEY from /config) would out-rank the device
      // identity and reach the Worker as a non-UUID → 401. The runtime
      // override is AuthStorage's highest-priority source — it pins the
      // device identity for the proxied provider without touching env.
      authStorage.setRuntimeApiKey(provider, identity.deviceId);
      registeredNames.push(`${provider}(proxied)`);
      registered++;
    } else if (apiKey) {
      modelRegistry.registerProvider(provider, { apiKey });
      registeredNames.push(provider);
      registered++;
    }
  }
  console.error(`[pi-model-registry] Registered ${registered} providers: [${registeredNames.join(', ')}]`);

  // Register the internal orion-anthropic provider whenever ANY transport
  // material is staged. The attempt gates on baseUrl/auth token/BYOK presence
  // so a partial Credits pair reaches the provider's typed validation instead
  // of silently early-outing. This lives inside the singleton builder so it
  // survives resetModelRegistry() and credential hot-swaps.
  // Cross-provider substitution is closed one layer down: pi-session's
  // PI_MODEL_UNRESOLVED guard (F4) throws before createAgentSession when an
  // orion-anthropic route fails to resolve, so an unregistered transport can
  // never reach findInitialModel's silent provider substitution.
  // Spec 9 Task 16: gate on the CLASSIFIER, not on "any ANTHROPIC_* var is
  // set". The old boolean and registerOrionAnthropicProvider's own checks had
  // drifted apart: a half-staged Credits pair (base URL without auth token, or
  // vice versa) satisfied the boolean, entered registration, and threw
  // ORION_ANTHROPIC_TRANSPORT_CONFLICT — while a conflicting pair did the
  // same — so the two failure identities depended on which check ran first.
  // Now both come from one verdict, and a genuinely unstaged environment
  // simply does not register (no throw), which is what leaves the typed
  // NO_TRANSPORT signal available to callers that ask directly.
  const anthropicTransport = classifyOrionAnthropicTransport(process.env);
  // A genuine "nothing staged" env SKIPS registration — that is the normal
  // path for a subscription-OAuth or third-party-provider run, and it leaves
  // the typed NO_TRANSPORT signal available to callers that ask directly.
  // A MISCONFIGURED env (half-staged Credits pair, or a BYOK key alongside the
  // proxy pair) must still FAIL CLOSED with the typed error — silently
  // skipping it would let a half-configured transport look identical to an
  // intentionally unconfigured one.
  if (anthropicTransport.code === 'ORION_ANTHROPIC_TRANSPORT_CONFLICT') {
    throw new OrionAnthropicConfigurationError(
      anthropicTransport.message,
      anthropicTransport.code,
    );
  }
  if (anthropicTransport.mode !== null) {
    registerOrionAnthropicProvider(modelRegistry, process.env);
    registeredNames.push(ORION_ANTHROPIC_PROVIDER);
    registered++;
    console.error('[pi-model-registry] Registered orion-anthropic (bare-Claude Pi transport)');
  }

  // Ollama: local models via OpenAI-compatible endpoint.
  // Enabled when OLLAMA_ENABLED=true is set (forwarded from settings).
  const ollamaEnabled = process.env.OLLAMA_ENABLED === 'true';
  if (ollamaEnabled) {
    const baseUrl = process.env.OLLAMA_BASE_URL || DEFAULT_OLLAMA_URL;
    modelRegistry.registerProvider('ollama', {
      apiKey: 'ollama', // Required by SDK but ignored by Ollama
      baseUrl,
      api: 'openai-completions',
      compat: {
        supportsDeveloperRole: false,
        supportsReasoningEffort: false,
      },
    });
    registered++;
  }

  if (piOAuthSignedIn) {
    const hasCodexCred = authStorage.get('openai-codex')?.type === 'oauth';
    const hasAnthropicCred = authStorage.get('anthropic')?.type === 'oauth';
    console.error(
      `[pi-model-registry] Pi OAuth store at ${piOAuthAuthPath} (` +
        `openai-codex ${hasCodexCred ? 'loaded' : 'absent/invalid'}, ` +
        `anthropic ${hasAnthropicCred ? 'loaded' : 'absent/invalid'})`,
    );
  }

  cached = { modelRegistry, authStorage };
  return cached;
}

/**
 * Reset the cached registry (for testing or auth change).
 */
export function resetModelRegistry() {
  cached = null;
}

/**
 * Get the number of providers with configured auth.
 * Useful for diagnostics without exposing the registry.
 *
 * @returns {number}
 */
export function getConfiguredProviderCount() {
  if (!cached) return 0;
  return cached.modelRegistry.getAvailable().length;
}

/**
 * VAL-013 — apply a Pi credential HOT-SWAP in this process.
 *
 * The Rust parent cannot mutate a child process's env, so the `credentials_apply`
 * IPC command would be handled by the three long-lived sidecar processes (main
 * sidecar, cron service, bot service), each calling THIS helper to mutate its
 * OWN `process.env` and reset the cached Pi model registry. No Rust code sends
 * the command (src-tauri/tests/credential_hotswap_disabled.rs asserts the
 * producer is absent); credential changes restart the hosts instead.
 *
 * After this runs, the next uncached `getOrCreateModelRegistry()` build re-reads
 * `process.env` for every provider — so the new Pi-provider key takes effect on
 * the very next Pi query.
 *
 * Behaviour:
 *   - `cmd.value == null`  -> delete `process.env[cmd.envVar]` (BYOK deleted with
 *     no Orion-Credits pool key to fall back to).
 *   - `cmd.value` set      -> `process.env[cmd.envVar] = cmd.value` (a BYOK key
 *     was set, OR a deleted BYOK provider fell back to the pool key).
 *   - `cmd.orionPiByok`    -> when present (including the empty string, which
 *     means "no Pi provider is BYOK"), `process.env.ORION_PI_BYOK` is updated so
 *     the VAL-014 billing-skip stays correct after the swap.
 *
 * SECURITY: the raw key (`cmd.value`) is NEVER logged — only the env var NAME.
 *
 * @param {{ envVar: string, value: (string|null), orionPiByok?: string }} cmd
 * @returns {{ envVar: string, applied: ('set'|'delete'), orionPiByok: (string|undefined) }}
 */
export function applyCredentialHotswap(cmd) {
  const envVar = cmd?.envVar;
  if (!envVar || typeof envVar !== 'string') {
    console.error('[pi-model-registry] credentials_apply: missing envVar — ignored');
    return { envVar: '', applied: 'delete', orionPiByok: undefined };
  }

  let applied;
  if (cmd.value == null) {
    delete process.env[envVar];
    applied = 'delete';
  } else {
    process.env[envVar] = cmd.value;
    applied = 'set';
  }

  // ORION_PI_BYOK: the empty string is a valid value (no Pi provider is BYOK),
  // so check for `!= null` rather than truthiness.
  if (cmd.orionPiByok != null) {
    process.env.ORION_PI_BYOK = cmd.orionPiByok;
  }

  // Drop the cached registry so the next build re-reads the new env.
  resetModelRegistry();

  // Spec 5 (M9): a LIVE cached Pi session created under the OLD transport
  // (env baked into its provider client) must die at swap time, not lazily.
  // Fire-and-forget via the host (the sole cache caller — M14); fully
  // error-tolerant so a hot-swap can never fail on cache cleanup.
  // F7: a host load failure means stale-transport sessions were NOT
  // evicted — log it (recognizable prefix), never swallow silently.
  try {
    import('./pi-session-host.mjs')
      .then(({ removeAllPiSessions }) => removeAllPiSessions('credential_hotswap'))
      .catch((err) => {
        console.error(
          `[pi-session-host:evict] credential-hotswap eviction skipped — host import failed: ${err?.message ?? err}`,
        );
      });
  } catch (err) {
    console.error(
      `[pi-session-host:evict] credential-hotswap eviction skipped: ${err?.message ?? err}`,
    );
  }

  // NEVER log cmd.value — only the env var NAME.
  console.error(
    `[pi-model-registry] credentials_apply: ${applied} ${envVar}` +
      (cmd.orionPiByok != null
        ? ` (ORION_PI_BYOK="${cmd.orionPiByok}")`
        : ''),
  );

  return { envVar, applied, orionPiByok: cmd.orionPiByok };
}
