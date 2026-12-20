// @ts-check

/**
 * Tool-call evidence for offered Pi ids that the vendored models.dev snapshot
 * does not contain. Catalog-backed models MUST use `tool_call: true` instead.
 *
 * @typedef {Readonly<{
 *   toolCall: true,
 *   apiFamily: string,
 *   source: string,
 *   runtimeSource: string,
 *   evidence: string,
 *   reviewedAt: `${number}-${number}-${number}`,
 * }>} ToolCallCapabilityOverride
 */

const OPENAI_FUNCTION_CALLING = 'https://platform.openai.com/docs/guides/function-calling'
const CODEX_RUNTIME = 'exact pinned @earendil-works/pi-ai openai-codex-responses provider'

/** @type {Readonly<Record<string, ToolCallCapabilityOverride>>} */
export const TOOL_CALL_CAPABILITY_OVERRIDES = Object.freeze({
  'openai-codex/gpt-5.4': {
    toolCall: true,
    apiFamily: 'openai-codex-responses',
    source: OPENAI_FUNCTION_CALLING,
    runtimeSource: CODEX_RUNTIME,
    evidence: 'The pinned Codex Responses provider serializes context.tools and structured function calls.',
    reviewedAt: '2026-07-09',
  },
  'openai-codex/gpt-5.4-mini': {
    toolCall: true,
    apiFamily: 'openai-codex-responses',
    source: OPENAI_FUNCTION_CALLING,
    runtimeSource: CODEX_RUNTIME,
    evidence: 'The pinned Codex Responses provider serializes context.tools and structured function calls.',
    reviewedAt: '2026-07-09',
  },
  'openai-codex/gpt-5.3-codex-spark': {
    toolCall: true,
    apiFamily: 'openai-codex-responses',
    source: OPENAI_FUNCTION_CALLING,
    runtimeSource: CODEX_RUNTIME,
    evidence: 'The pinned Codex Responses provider serializes context.tools and structured function calls.',
    reviewedAt: '2026-07-09',
  },
})
