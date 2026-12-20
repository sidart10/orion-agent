/**
 * AI Title Generator
 * Calls Claude Haiku to generate descriptive session titles
 * after the first message exchange completes.
 *
 * Fire-and-forget: never blocks the main response stream.
 * Falls back to heuristic extraction on failure.
 *
 * Spec 6 (C2 — adaptation 7, brief M19b/M20.3): the raw Worker-proxy
 * fetch moved onto the Pi utility transport — runPiCompletion with a
 * sidecar-minted utility policy and resolvePiModelRoute UNCONDITIONALLY
 * (claude-haiku → orion-anthropic, flag-independent). Metering stays
 * server-side `proxy-` (the transport rides the same Worker proxy;
 * runPiCompletion never enters the client-side lifecycle reporter).
 * Legacy gating preserved verbatim: no env pair / direct-API mode ⇒
 * disabled. The legacy per-call max_tokens cap (30) is not expressible
 * through the session transport; the ≤80-char validity rule below is the
 * output guard.
 */
import { emit, log } from '../protocol/emit.mjs';
import { resolvePiModelRoute } from '../engine/pi-model-resolver.mjs';
// reportAnthropicUsage import removed — proxy captures title usage server-side

const TITLE_MODEL = 'claude-haiku-4-5';
const TITLE_TIMEOUT_MS = 5000;

/**
 * Generate a title asynchronously via Haiku.
 * Emits a `titleGenerated` event on success.
 * Non-blocking -- caller should NOT await this.
 *
 * @param {string} requestId - The request ID for event correlation
 * @param {string} userMessage - The user's first message
 * @param {string} assistantResponse - The assistant's first response (first 500 chars)
 */
export async function generateTitle(requestId, userMessage, assistantResponse) {
  const baseUrl = process.env.ANTHROPIC_BASE_URL;
  const authToken = process.env.ANTHROPIC_AUTH_TOKEN;

  log(`[title-diag] generateTitle called: baseUrl=${baseUrl ? baseUrl.slice(0, 40) + '...' : 'UNSET'}, authToken=${authToken ? 'SET(' + authToken.length + ' chars)' : 'UNSET'}, requestId=${requestId}`);

  if (!baseUrl || !authToken) {
    log('[title-gen] Disabled -- no ANTHROPIC_BASE_URL or auth token');
    return;
  }

  // TIGER-2 mitigation: Direct API mode uses x-api-key header (not Bearer),
  // and there's no Worker proxy to route through. Same guard as usage-reporter.mjs.
  if (baseUrl === 'https://api.anthropic.com') {
    log('[title-gen] Disabled -- direct API mode (no Worker proxy)');
    return;
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), TITLE_TIMEOUT_MS);

    // Spec 6 (C2): Pi utility transport — minted authority + unconditional
    // Pi route; dispatches piAgentQuery directly (all profiles 'none').
    const { runPiCompletion } = await import('../engine/pi-session-host.mjs');
    const { mintBackgroundRunPolicyContext } = await import(
      '../permissions/background-policy.mjs'
    );
    const policy = mintBackgroundRunPolicyContext({
      containmentRoot: process.env.ORION_VAULT_ROOT || process.cwd(),
      sessionType: 'utility',
      entrypoint: 'utility',
    });
    let result;
    try {
      result = await runPiCompletion({
        prompt: `Generate a short, descriptive title (3-7 words) for this conversation. Only output the title, nothing else. No quotes, no punctuation at the end.\n\nUser: ${userMessage.slice(0, 500)}\n\nAssistant: ${(assistantResponse || '').slice(0, 500)}`,
        route: resolvePiModelRoute(TITLE_MODEL),
        runPolicyContext: policy,
        cwd: policy.executionCwd,
        abortSignal: controller.signal,
        deps: { requestId: `title-${requestId}` },
      });
    } finally {
      clearTimeout(timeout);
    }
    if (result?.error) {
      log(`[title-gen] completion error: ${result.error}`);
      return;
    }

    const title = result?.text?.trim();

    if (title && title.length > 0 && title.length <= 80) {
      // Strip surrounding quotes if Haiku adds them
      const cleaned = title.replace(/^["']|["']$/g, '').replace(/\.$/, '');
      emit({
        type: 'titleGenerated',
        id: requestId,
        title: cleaned,
      });

      // Sidecar text usage reporting DISABLED — title generation goes through
      // the Worker proxy, which captures usage server-side via SSE parsing.
      // The original TIGER-3 comment was correct when proxy billing was broken
      // (March 19-27), but now both paths active = double-billing.

      log(`[title-gen] Generated title: "${cleaned}"`);
    } else {
      log(`[title-gen] Invalid title response: ${JSON.stringify(title)}`);
    }
  } catch (err) {
    if (err.name === 'AbortError') {
      log('[title-gen] Timed out after 5s');
    } else {
      log(`[title-gen] Error: ${err.message}`);
    }
  }
}
