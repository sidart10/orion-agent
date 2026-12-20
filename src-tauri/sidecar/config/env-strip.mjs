/**
 * Env vars stripped from the Pi Bash tool environment before running
 * user-controlled commands. Consumers:
 *  - engine/pi-sandbox/env-hardening.mjs::validateHostEnv (called from
 *    engine/pi-sandbox/bash-wrapper.mjs) deletes these keys, plus every key
 *    matching ENV_STRIP_PREFIXES, from a copy of the env passed to Bash, and
 *    hardens PATH as a separate concern.
 *  - engine/pi-hooks.mjs::createEnvIsolationMiddleware, via the
 *    query/handler.mjs ORION_INTERNAL_ENV_VARS re-export, joins ENV_STRIP_LIST
 *    with spaces into an `unset X Y Z 2>/dev/null` prefix on every Bash command.
 * query/handler.mjs::createEnvIsolationHook (from the removed Claude Agent SDK
 * runtime, ADR-008) has no production caller; it is the only caller of
 * resolveStripNames.
 *
 * @module config/env-strip
 */

/**
 * Orion-internal env vars: API keys, proxy config, identity, observability
 * secrets. These are set by Rust (configure_sidecar_env) for provider/proxy
 * communication but would (a) break user commands by routing pip/curl/npm
 * through Orion's proxy and (b) leak secrets if exposed to user Bash.
 */
export const ORION_INTERNAL_STRIP = Object.freeze([
  // Anthropic proxy
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_API_KEY",
  // Observability
  "LANGFUSE_PUBLIC_KEY",
  "LANGFUSE_SECRET_KEY",
  "LANGFUSE_BASE_URL",
  "LANGFUSE_MASK_CONTENT",
  // Identity / device
  "DEVICE_ID",
  "FIREBASE_UID",
  "FIREBASE_EMAIL",
  "FIREBASE_TOKEN",
  // Orion runtime paths + flags
  "ORION_DB_PATH",
  "ORION_CRON_JOB",
  "ORION_PROXY_URL",
  "ORION_ACTIVE_PROJECT_DIR",
  "ORION_SESSION_TYPE",
  "ORION_ACTIVE_PROJECT_NAME",
  "ORION_ONBOARDING_NAME",
  "ORION_ONBOARDING_STEPS",
  "ORION_APP_DATA_DIR",
  "ORION_VAULT_ROOT",
  // Feature flag from the former Claude Agent SDK runtime (removed, ADR-008)
  // NOTE: CLAUDE_PROJECT_DIR and CLAUDE_CONFIG_DIR are intentionally NOT in
  // this list. Subprocesses (uv, skills, CLI runners) need CLAUDE_PROJECT_DIR
  // to locate the active project root.
  // See tests/unit/sidecar/env-isolation-hook.spec.ts excludedVars.
  "CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING",
  // Pi / provider API keys
  "GEMINI_API_KEY",
  "OPENAI_API_KEY",
  "GROQ_API_KEY",
  "XAI_API_KEY",
  "OPENROUTER_API_KEY",
  "MISTRAL_API_KEY",
  "CEREBRAS_API_KEY",
  "DEEPSEEK_API_KEY",
  "MINIMAX_API_KEY",
  "ZAI_API_KEY",
  // Azure + Vercel AI Gateway: Rust injects these at spawn either from the
  // Worker's /config `piProviderKeys` (Orion-held keys) or the developer's own
  // env, and credentials_apply hot-swaps them into process.env. Pi's bash
  // tool hands the full process.env to the wrapper, so without these entries
  // they reached every Bash child. Every PROVIDER_ENV_MAP key must be listed
  // here (drift guard: tests/unit/sidecar/pi-sandbox/env-hardening.spec.ts).
  "AZURE_OPENAI_API_KEY",
  "AZURE_OPENAI_BASE_URL",
  "AI_GATEWAY_API_KEY",
  // Search / scraping / media provider keys
  "EXA_API_KEY",
  "FIRECRAWL_API_KEY",
  "MUAPI_API_KEY",
]);

/**
 * Process-injection / linker-hijack vectors. An LLM-supplied Bash command
 * that modifies env (via the tool's env parameter or via command injection)
 * could use these to hijack subprocess behavior or exfiltrate data. Defense
 * in depth — the OS sandbox is the primary boundary; this strips additional
 * escape vectors.
 */
export const LINKER_HIJACK_STRIP = Object.freeze([
  // Dynamic linker hijack (Linux)
  "LD_PRELOAD",
  "LD_AUDIT",
  "LD_LIBRARY_PATH",
  // macOS equivalents
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "DYLD_FALLBACK_LIBRARY_PATH",
  "DYLD_FRAMEWORK_PATH",
  // Node.js injection
  "NODE_OPTIONS",
  "NODE_PATH",
  // Python injection
  "PYTHONPATH",
  "PYTHONSTARTUP",
  // Perl / Ruby injection
  "PERL5OPT",
  "PERL5LIB",
  "RUBYOPT",
  "RUBYLIB",
  // Shell parsing + tracing
  "IFS",
  "BASH_ENV",
  "ENV",
  "PS4", // can exec via $(...) under set -x
  "PROMPT_COMMAND",
  "HISTFILE",
  // Git hooks / exec
  "GIT_SSH_COMMAND",
  "GIT_EXEC_PATH",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_SYSTEM",
  // TLS / MITM
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "CURL_CA_BUNDLE",
  "REQUESTS_CA_BUNDLE",
  "NODE_EXTRA_CA_CERTS",
]);

/**
 * System / VPN proxy vars. These can be set by user's system or VPN and
 * legitimately exist in the parent env, but must be stripped before
 * user-controlled Bash so an attacker-controlled proxy cannot MITM the
 * subprocess, and so that the subprocess does not route pip/curl/npm through
 * Orion's proxy if Orion set them.
 *
 * Includes both upper and lowercase variants — curl + most HTTP libs respect
 * lowercase; some Java/.NET respect uppercase only.
 */
export const PROXY_STRIP = Object.freeze([
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "NO_PROXY",
  "no_proxy",
]);

/**
 * Single source of truth — unified strip list. Pi validateHostEnv and the Pi
 * env-isolation middleware (through handler.mjs ORION_INTERNAL_ENV_VARS) both
 * read THIS constant.
 *
 * Order is stable: Orion-internal first, then linker-hijack, then proxy.
 * Stability matters because pi-hooks.mjs joins this with spaces into a shell
 * `unset` command — diff-stability is friendly to git/code review.
 */
export const ENV_STRIP_LIST = Object.freeze([
  ...ORION_INTERNAL_STRIP,
  ...LINKER_HIJACK_STRIP,
  ...PROXY_STRIP,
]);

/**
 * Prefix-matched strip rules for DYNAMIC secret families that cannot be
 * enumerated statically. `ORION_CONNECTOR_<SLUG>` carries BYOK connector
 * secrets (one var per connector slug, forwarded by Rust
 * `forward_connector_keys()`); before this rule they were NOT stripped and
 * leaked into user Bash. Wave 2 MCP secrets (`ORION_CONNECTOR_MCP_<SLUG>`)
 * ride the same prefix.
 */
export const ENV_STRIP_PREFIXES = Object.freeze(["ORION_CONNECTOR_"]);

/**
 * Full strip set for a concrete env: the static list plus every env key
 * matching a strip prefix, resolved against the live env so a shell `unset`
 * line can name every key. Sorted for stable output. Its only caller is
 * query/handler.mjs::createEnvIsolationHook (legacy, removed Claude Agent SDK
 * runtime, ADR-008), which has no production caller.
 *
 * @param {NodeJS.ProcessEnv} env - Source env (typically process.env)
 * @returns {string[]}
 */
export function resolveStripNames(env = process.env) {
  const prefixMatched = Object.keys(env)
    .filter(
      (k) =>
        ENV_STRIP_PREFIXES.some((p) => k.startsWith(p)) &&
        !ENV_STRIP_LIST.includes(k),
    )
    .sort();
  return [...ENV_STRIP_LIST, ...prefixMatched];
}
