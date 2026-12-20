/**
 * Fail-closed provider containment shared by every Pi model-selection path.
 *
 * A provider must never be hidden only at the UI or top-level query boundary:
 * switch_model and delegated subagents can otherwise re-enter the same route.
 */

export const PI_PROVIDER_CONTAINMENT_ERROR_CODE = "CODEX_ROUTE_CONTAINED";

export class PiProviderContainedError extends Error {
  constructor(provider, { contextLabel = "pi-session" } = {}) {
    super(
      "OpenAI Codex subscription models are temporarily unavailable while Orion validates their production transport.",
    );
    this.name = "PiProviderContainedError";
    this.code = PI_PROVIDER_CONTAINMENT_ERROR_CODE;
    this.provider = provider;
    this.contextLabel = contextLabel;
  }
}

export function isPiProviderContained(provider, env = process.env) {
  return (
    provider === "openai-codex" &&
    env.ORION_CONTAIN_CODEX === "1" &&
    env.ORION_CODEX_LIVE_SMOKE !== "1"
  );
}

export function assertPiProviderAllowed(
  provider,
  { contextLabel = "pi-session", env = process.env } = {},
) {
  if (isPiProviderContained(provider, env)) {
    throw new PiProviderContainedError(provider, { contextLabel });
  }
}
