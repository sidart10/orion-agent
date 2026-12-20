/**
 * IPC wrappers for BYOK (Bring Your Own Key) credentials.
 *
 * Phase 0 of PLAN-byok-credentials-2026-05-19 — the frontend bridge to the
 * Rust `credentials` IPC commands.
 *
 * Secret material (raw API keys) is stored in the OS keychain by Rust; it is
 * NEVER returned to the frontend. `credentialsGetProviderStatus` returns only
 * a masked preview.
 */

import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

/**
 * Where a provider's requests get billed / authenticated.
 *
 * - `orionCredits` — route through Orion's pooled credits (the default).
 * - `byok` — use the user's own API key stored in the keychain.
 *
 * Matches the Rust `CredentialSource` enum (serde `rename_all = "camelCase"`).
 */
export type CredentialSource = 'orionCredits' | 'byok'

/**
 * Combined BYOK status for a single provider.
 *
 * Misconfigured-BYOK error state: when `credentialSource === 'byok'` but
 * `configured === false`, the user opted into BYOK without storing a key.
 * Callers MUST surface this as an explicit error — never a silent fallback
 * to Orion Credits.
 */
export interface ProviderStatusView {
  /** The provider slug (e.g. `"anthropic"`). */
  provider: string
  /** Whether a BYOK key is stored in the keychain for the current vault. */
  configured: boolean
  /** Masked preview (e.g. `"…aB3x"`) — `null` when not configured. Never the raw key. */
  maskedPreview: string | null
  /** Whether this provider routes through Orion credits or the user's key. */
  credentialSource: CredentialSource
}

/**
 * Result of a `credentialsVerify` call — a real authenticated probe outcome.
 *
 * - `valid === false` means the provider rejected the key (HTTP 401/403) or the
 *   key shape was rejected before the call.
 * - A network/timeout failure rejects the promise instead — so callers should
 *   distinguish "couldn't verify" (thrown) from "wrong key" (`valid: false`).
 */
export interface VerifyResult {
  /** Whether the key was accepted by the provider. */
  valid: boolean
  /** Human-readable detail (e.g. `"verified"`, `"invalid key (HTTP 401)"`). */
  detail: string
}

/**
 * Store a raw API key for a provider in the OS keychain.
 *
 * On success, Rust ALSO flips `credentialSource` to `byok` for that provider —
 * storing a key without flipping the source would leave the system silently
 * inconsistent (key present, still billing Orion credits).
 *
 * For the `anthropic` provider, Rust ALSO cold-restarts all three sidecar
 * processes once the write succeeds (VAL-012) — subscribe to
 * {@link subscribeToCredentialRestartEvents} to show a "restarting…" indicator.
 *
 * @param provider - A known provider slug (e.g. `"anthropic"`).
 * @param secret - The raw API key. Never logged.
 */
export async function credentialsSet(provider: string, secret: string): Promise<void> {
  return invoke<void>('credentials_set', { provider, secret })
}

/**
 * Report the combined BYOK status for one provider.
 *
 * NEVER returns the raw key — only a masked preview. Use the returned
 * `credentialSource` + `configured` pair to detect the misconfigured-BYOK
 * error state.
 */
export async function credentialsGetProviderStatus(
  provider: string,
): Promise<ProviderStatusView> {
  return invoke<ProviderStatusView>('credentials_get_provider_status', { provider })
}

/**
 * Report the combined BYOK status for every known provider in one round-trip.
 *
 * The batch form of {@link credentialsGetProviderStatus} — used to render the
 * AI Accounts tab. Never returns raw key material.
 */
export async function credentialsListStatus(): Promise<ProviderStatusView[]> {
  return invoke<ProviderStatusView[]>('credentials_list_status')
}

// ---------------------------------------------------------------------------
// MCP connector BYO-key storage (G1)
//
// MCP connectors (OAuth-DCR / BYO-API-key remotes + stdio servers) store a
// user-owned key in the OS keychain under `connector:<slug>`. Rust forwards it
// to the sidecar as `ORION_CONNECTOR_<SLUG>`; the sidecar's mcp-loader expands
// `${ORION_CONNECTOR_<SLUG>}` in the server's headers/env at connect time, so
// the raw key never lands in `.mcp.json`. There is no credits-vs-byok axis (a
// connector key always bills the user's own connector account).
//
// Env is frozen at spawn, so set/delete cold-restart the sidecars (mirrors
// Anthropic VAL-012) — subscribe to {@link subscribeToCredentialRestartEvents}
// to show a "restarting…" indicator. A newly-set key takes effect on the next
// (re)launch.
// ---------------------------------------------------------------------------

/**
 * Stored-key status for a single connector. No `credentialSource` field — a
 * connector key has no Orion-credits axis. Matches the Rust `ConnectorStatusView`
 * (serde `rename_all = "camelCase"`). Never carries raw key material.
 */
export interface ConnectorStatusView {
  /** The connector slug (e.g. `"notion"`). */
  connector: string
  /** Whether a key is stored in the keychain for the current vault. */
  configured: boolean
  /** Masked preview (e.g. `"…aB3x"`) — `null` when not configured. Never the raw key. */
  maskedPreview: string | null
}

/**
 * Store a BYO key for an MCP connector in the OS keychain.
 *
 * On success Rust records a configured-marker and cold-restarts the sidecars so
 * the new `ORION_CONNECTOR_<SLUG>` reaches the children. The dialog should warn
 * that the key takes effect on the next (re)launch.
 *
 * @param connector - A connector slug (lowercase `[a-z0-9-]`, e.g. `"notion"`).
 * @param secret - The raw key. Never logged.
 */
export async function connectorCredentialsSet(
  connector: string,
  secret: string,
): Promise<void> {
  return invoke<void>('connector_credentials_set', { connector, secret })
}

/**
 * Delete a connector's stored key from the keychain.
 *
 * Idempotent. Removes the configured-marker and cold-restarts the sidecars so
 * the now-removed `ORION_CONNECTOR_<SLUG>` is dropped on respawn.
 */
export async function connectorCredentialsDelete(connector: string): Promise<void> {
  return invoke<void>('connector_credentials_delete', { connector })
}

/** Report the stored-key status for one connector. Never returns the key. */
export async function connectorCredentialsGetStatus(
  connector: string,
): Promise<ConnectorStatusView> {
  return invoke<ConnectorStatusView>('connector_credentials_get_status', { connector })
}

/**
 * Report the stored-key status for every configured connector in one round-trip.
 * Never returns raw key material.
 */
export async function connectorCredentialsListStatus(): Promise<ConnectorStatusView[]> {
  return invoke<ConnectorStatusView[]>('connector_credentials_list_status')
}

/**
 * Delete the stored key for a provider from the keychain.
 *
 * Idempotent. On success, Rust ALSO resets `credentialSource` back to
 * `orionCredits` — once the key is gone, falling back to Orion credits is the
 * correct and explicit behavior.
 *
 * For the `anthropic` provider, Rust ALSO cold-restarts all three sidecar
 * processes once the delete succeeds (VAL-012) — subscribe to
 * {@link subscribeToCredentialRestartEvents} to show a "restarting…" indicator.
 */
export async function credentialsDelete(provider: string): Promise<void> {
  return invoke<void>('credentials_delete', { provider })
}

/**
 * Verify a candidate API key with a real authenticated HTTPS probe.
 *
 * Resolves with `{ valid: true }` on HTTP 200, `{ valid: false }` on HTTP
 * 401/403. Rejects (throws) on a network/timeout failure — distinct from an
 * invalid key, so the UI can show "couldn't verify" rather than "wrong key".
 *
 * For `anthropic`, an `sk-ant-oat01-` prefixed secret resolves with
 * `{ valid: false }` (OAuth tokens are not supported for BYOK).
 *
 * @param provider - A known provider slug.
 * @param secret - The raw API key to verify. Never logged.
 */
export async function credentialsVerify(
  provider: string,
  secret: string,
): Promise<VerifyResult> {
  return invoke<VerifyResult>('credentials_verify', { provider, secret })
}

// ── VAL-023: OpenRouter PKCE OAuth sign-in ────────────────────────────────

/**
 * Result of {@link credentialsOpenrouterOauth} — the OpenRouter PKCE OAuth flow.
 *
 * Never carries the raw key — only a masked preview, the same shape the AI
 * Accounts card renders for a pasted key.
 */
export interface OpenRouterOAuthResult {
  /** Always `true` on resolve — a failure rejects the promise instead. */
  success: boolean
  /** Masked preview (e.g. `"…aB3x"`) of the stored key. Never the raw key. */
  maskedPreview: string
}

/**
 * Run the OpenRouter PKCE OAuth sign-in flow end-to-end (VAL-023).
 *
 * Rust generates the PKCE state, binds a one-shot `http://localhost:<port>`
 * loopback listener, opens the user's browser to `openrouter.ai/auth`, waits
 * for the callback (5-minute timeout), exchanges the authorization code for a
 * standard `sk-or-v1-…` key, and stores it EXACTLY like a pasted BYOK key
 * (provider `openrouter`, `credentialSource` flipped to `byok`, Pi hot-swap).
 *
 * The UI calls this single command and awaits. Show a "waiting for browser
 * authorization…" pending state; on resolve, refresh the OpenRouter row status.
 *
 * Rejects (throws) on timeout, a rejected authorization, or a network failure.
 * No raw key material ever crosses this boundary.
 */
export async function credentialsOpenrouterOauth(): Promise<OpenRouterOAuthResult> {
  return invoke<OpenRouterOAuthResult>('credentials_openrouter_oauth')
}

// ── VAL-012: sidecar cold-restart events ─────────────────────────────────────

/**
 * Tauri event name emitted when an Anthropic credential change starts a cold
 * restart of the three long-lived sidecar processes (main sidecar, cron
 * service, bot service).
 */
export const CREDENTIALS_SIDECAR_RESTARTING_EVENT =
  'orion://credentials/sidecar-restarting'

/**
 * Tauri event name emitted once the cron + bot services have finished
 * restarting after a credential change. The main sidecar respawns lazily on the
 * next query, so this signals the background processes are back.
 */
export const CREDENTIALS_SIDECAR_RESTARTED_EVENT =
  'orion://credentials/sidecar-restarted'

/**
 * Payload for both credential sidecar-restart events.
 *
 * camelCase per the SDK IPC naming convention.
 */
export interface CredentialSidecarRestartPayload {
  /** Why the restart happened — currently always `'anthropicCredentialChange'`. */
  reason: string
}

/**
 * Subscribe to the BYOK sidecar cold-restart lifecycle (VAL-012).
 *
 * A credential `set`/`delete` cold-restarts the sidecar hosts: a host receives
 * credentials only through the env staged at spawn, so a change takes effect
 * only in a fresh process. This helper lets the AI Accounts UX show a
 * "restarting…" indicator:
 *
 * - `onRestarting` fires the moment the restart begins.
 * - `onRestarted` fires once the cron + bot services are back (the main sidecar
 *   respawns lazily on the next query).
 *
 * @returns A cleanup function that unsubscribes both listeners.
 */
export async function subscribeToCredentialRestartEvents(handlers: {
  onRestarting?: (payload: CredentialSidecarRestartPayload) => void
  onRestarted?: (payload: CredentialSidecarRestartPayload) => void
}): Promise<() => void> {
  const unlistenRestarting = await listen<CredentialSidecarRestartPayload>(
    CREDENTIALS_SIDECAR_RESTARTING_EVENT,
    (event) => handlers.onRestarting?.(event.payload),
  )
  const unlistenRestarted = await listen<CredentialSidecarRestartPayload>(
    CREDENTIALS_SIDECAR_RESTARTED_EVENT,
    (event) => handlers.onRestarted?.(event.payload),
  )

  return () => {
    unlistenRestarting()
    unlistenRestarted()
  }
}

/** Exhausted forward-recovery event emitted after a committed auth transition. */
export const CREDENTIALS_SIDECAR_RECOVERY_REQUIRED_EVENT =
  'orion://credentials/sidecar-recovery-required'

export interface AuthLifecycleRecoverySuccessPayload {
  attemptId: string
  requestedGeneration: string
  generation: number
  recoveredCommittedGeneration: number
}

export interface AuthLifecycleRecoveryRequiredPayload {
  attemptId: string
  requestedGeneration: string
  committedGeneration: number
  degradation: {
    failedPhase: 'forwardRecovery'
    code: string
    recoveryState: 'exhausted'
    retryable: false
    message: string
  }
}

export interface AuthLifecycleRecoveryBinding {
  attemptId: string
  generation: string
}

export type AuthLifecycleRecoveryOutcome =
  | { status: 'recovered'; payload: AuthLifecycleRecoverySuccessPayload }
  | { status: 'exhausted'; payload: AuthLifecycleRecoveryRequiredPayload }

interface TrackedAuthLifecycleRecovery {
  outcome: AuthLifecycleRecoveryOutcome | null
}

const trackedAuthLifecycleRecoveries = new Map<string, TrackedAuthLifecycleRecovery>()

function authLifecycleRecoveryKey(attemptId: string, requestedGeneration: string): string {
  return `${attemptId}\u0000${requestedGeneration}`
}

/** Track one exact serialized auth lifecycle until its terminal outcome is consumed or released. */
export function trackAuthLifecycleRecoveryBinding(
  binding: AuthLifecycleRecoveryBinding,
): () => void {
  const key = authLifecycleRecoveryKey(binding.attemptId, binding.generation)
  if (trackedAuthLifecycleRecoveries.has(key)) {
    throw new Error('Authentication lifecycle binding is already tracked')
  }
  const tracked: TrackedAuthLifecycleRecovery = { outcome: null }
  trackedAuthLifecycleRecoveries.set(key, tracked)
  return () => {
    if (trackedAuthLifecycleRecoveries.get(key) === tracked) {
      trackedAuthLifecycleRecoveries.delete(key)
    }
  }
}

export function releaseAuthLifecycleRecoveryBinding(
  binding: AuthLifecycleRecoveryBinding,
): void {
  trackedAuthLifecycleRecoveries.delete(
    authLifecycleRecoveryKey(binding.attemptId, binding.generation),
  )
}

export type AuthLifecycleRecoveryConsumption =
  | { status: 'pending' }
  | { status: 'matched'; outcome: AuthLifecycleRecoveryOutcome }
  | { status: 'committedGenerationMismatch'; outcome: AuthLifecycleRecoveryOutcome }

export function consumeAuthLifecycleRecoveryOutcome(
  binding: AuthLifecycleRecoveryBinding,
  committedGeneration: number,
): AuthLifecycleRecoveryConsumption {
  const key = authLifecycleRecoveryKey(binding.attemptId, binding.generation)
  const tracked = trackedAuthLifecycleRecoveries.get(key)
  if (!tracked?.outcome) return { status: 'pending' }
  trackedAuthLifecycleRecoveries.delete(key)
  const outcomeGeneration = tracked.outcome.status === 'recovered'
    ? tracked.outcome.payload.recoveredCommittedGeneration
    : tracked.outcome.payload.committedGeneration
  return outcomeGeneration === committedGeneration
    ? { status: 'matched', outcome: tracked.outcome }
    : { status: 'committedGenerationMismatch', outcome: tracked.outcome }
}

export function recordAuthLifecycleRecoveryOutcome(
  outcome: AuthLifecycleRecoveryOutcome,
): boolean {
  const payload = outcome.payload
  const key = authLifecycleRecoveryKey(payload.attemptId, payload.requestedGeneration)
  const tracked = trackedAuthLifecycleRecoveries.get(key)
  if (!tracked) return false
  if (tracked.outcome) {
    return tracked.outcome.status === outcome.status
      && tracked.outcome.payload === outcome.payload
  }
  tracked.outcome = outcome
  return true
}

function hasExactKeys(value: Record<string, unknown>, expected: string[]): boolean {
  const keys = Object.keys(value).sort()
  return keys.length === expected.length
    && keys.every((key, index) => key === expected[index])
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function isAuthLifecycleAttemptId(value: unknown): value is string {
  return typeof value === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
}

function isCanonicalPositiveDecimal(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9]\d*$/.test(value)
}

function parseAuthLifecycleRecoverySuccess(
  value: unknown,
): AuthLifecycleRecoverySuccessPayload | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const payload = value as Record<string, unknown>
  if (
    !hasExactKeys(payload, [
      'attemptId',
      'generation',
      'recoveredCommittedGeneration',
      'requestedGeneration',
    ])
    || !isAuthLifecycleAttemptId(payload.attemptId)
    || !isCanonicalPositiveDecimal(payload.requestedGeneration)
    || !isPositiveSafeInteger(payload.generation)
    || !isPositiveSafeInteger(payload.recoveredCommittedGeneration)
  ) return null
  return payload as unknown as AuthLifecycleRecoverySuccessPayload
}

function parseAuthLifecycleRecoveryRequired(
  value: unknown,
): AuthLifecycleRecoveryRequiredPayload | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const payload = value as Record<string, unknown>
  if (!hasExactKeys(payload, [
    'attemptId',
    'committedGeneration',
    'degradation',
    'requestedGeneration',
  ])) return null
  const degradation = payload.degradation
  if (!degradation || typeof degradation !== 'object' || Array.isArray(degradation)) return null
  const detail = degradation as Record<string, unknown>
  if (
    !isAuthLifecycleAttemptId(payload.attemptId)
    || !isCanonicalPositiveDecimal(payload.requestedGeneration)
    || !isPositiveSafeInteger(payload.committedGeneration)
    || !hasExactKeys(detail, [
      'code',
      'failedPhase',
      'message',
      'recoveryState',
      'retryable',
    ])
    || detail.failedPhase !== 'forwardRecovery'
    || typeof detail.code !== 'string'
    || detail.recoveryState !== 'exhausted'
    || detail.retryable !== false
    || typeof detail.message !== 'string'
  ) return null
  return payload as unknown as AuthLifecycleRecoveryRequiredPayload
}

/** Subscribe only to correlated auth forward-recovery outcomes. */
export async function subscribeToAuthLifecycleRecoveryEvents(handlers: {
  onRecovered?: (payload: AuthLifecycleRecoverySuccessPayload) => void
  onRecoveryRequired?: (payload: AuthLifecycleRecoveryRequiredPayload) => void
}): Promise<() => void> {
  const unlistenRestarted = await listen<unknown>(
    CREDENTIALS_SIDECAR_RESTARTED_EVENT,
    (event) => {
      const payload = parseAuthLifecycleRecoverySuccess(event.payload)
      if (
        payload
        && recordAuthLifecycleRecoveryOutcome({ status: 'recovered', payload })
      ) handlers.onRecovered?.(payload)
    },
  )
  try {
    const unlistenRequired = await listen<unknown>(
      CREDENTIALS_SIDECAR_RECOVERY_REQUIRED_EVENT,
      (event) => {
        const payload = parseAuthLifecycleRecoveryRequired(event.payload)
        if (
          payload
          && recordAuthLifecycleRecoveryOutcome({ status: 'exhausted', payload })
        ) handlers.onRecoveryRequired?.(payload)
      },
    )
    return () => {
      unlistenRestarted()
      unlistenRequired()
    }
  } catch (error) {
    unlistenRestarted()
    throw error
  }
}

// ── VAL-032: credential audit log ────────────────────────────────────────────

/**
 * One row of the credential audit log — a single credential mutation.
 *
 * Carries NO key material and NO Firebase UID: the read path already scopes
 * rows to the current user. `success` is the OUTCOME of the action — for a
 * `'verify'`, `true` means the key validated.
 *
 * Matches the Rust `AuditLogEntryView` struct (serde `rename_all = "camelCase"`).
 */
export interface CredentialAuditEntry {
  /** ISO-8601 UTC timestamp of the mutation. */
  timestamp: string
  /** Provider slug (e.g. `"anthropic"`). */
  provider: string
  /** The mutation kind. */
  action: 'set' | 'delete' | 'verify'
  /** The OUTCOME — for `'verify'`, `true` means the key validated. */
  success: boolean
}

/**
 * Read the recent credential-mutation history for the current user (VAL-032).
 *
 * Powers the Settings → AI Accounts → Activity subsection. Rows are returned
 * most-recent-first and are scoped to the current Firebase UID by Rust — one
 * user never sees another's credential activity. The read also runs a 90-day
 * prune (`prune-on-read`) so stale rows are dropped without a background timer.
 *
 * No key material ever crosses this boundary — the audit table holds none.
 *
 * @param limit - Cap on returned rows. Defaults to 50 when omitted.
 */
export async function credentialsGetAuditLog(
  limit?: number,
): Promise<CredentialAuditEntry[]> {
  return invoke<CredentialAuditEntry[]>('credentials_get_audit_log', { limit })
}

// ── VAL-031: BYOK credential-failure → session fallback ────────────────────────

/**
 * Tauri event name emitted by the sidecar when a BYOK key fails with an auth
 * (401/403/invalid-key) or quota (quota-exceeded/rate-limit) error.
 *
 * Window-broadcast — drives the in-app {@link ByokFailureBanner}. The sidecar
 * never auto-falls-back; the banner is the user-owned seam (AI-WITH-YOU gate).
 */
export const BYOK_CREDENTIAL_FAILURE_EVENT = 'orion://credentials/byok-failure'

/** Why a BYOK key was rejected. */
export type ByokFailureReason = 'auth' | 'quota'

/**
 * Payload for {@link BYOK_CREDENTIAL_FAILURE_EVENT}.
 *
 * camelCase per the SDK IPC naming convention. Matches the Rust
 * `SidecarEvent::ByokCredentialFailure` variant.
 */
export interface ByokCredentialFailurePayload {
  /** Provider slug whose BYOK key failed (e.g. `"anthropic"`, `"openai"`). */
  provider: string
  /** `'auth'` (401/403/invalid-key) or `'quota'` (quota/rate-limit). */
  reason: ByokFailureReason
}

/**
 * Force `provider` to Orion Credits for the rest of this app session (VAL-031).
 *
 * Called when the user clicks "use Orion Credits for now" on the BYOK
 * credential-failure banner. The stored key and the DB `credentialSource` are
 * left untouched — only an in-memory, process-lifetime override is set, so a
 * restart restores the user's BYOK choice. The running sidecar processes are
 * re-pointed at Orion Credits immediately (Anthropic cold-restarts; Pi providers
 * hot-swap).
 *
 * This is a USER-initiated, explicit one-click action — never automatic.
 *
 * @param provider - A known provider slug (e.g. `"anthropic"`).
 */
export async function credentialsSessionFallback(
  provider: string,
): Promise<void> {
  return invoke<void>('credentials_session_fallback', { provider })
}

/**
 * Subscribe to BYOK credential-failure events (VAL-031).
 *
 * The handler fires every time a BYOK key is rejected mid-session. The
 * consumer (the ByokFailureBanner) renders an offer to fall back to Orion
 * Credits via {@link credentialsSessionFallback}.
 *
 * @param handler - Called with the failure payload on every event.
 * @returns A cleanup function that unsubscribes the listener.
 */
export async function subscribeToByokCredentialFailure(
  handler: (payload: ByokCredentialFailurePayload) => void,
): Promise<() => void> {
  return listen<ByokCredentialFailurePayload>(
    BYOK_CREDENTIAL_FAILURE_EVENT,
    (event) => handler(event.payload),
  )
}
