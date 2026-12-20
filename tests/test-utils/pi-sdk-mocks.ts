/**
 * Pi SDK Event Synthesizers
 *
 * Centralized helpers that emit Pi SDK-shaped events for unit tests. These
 * mirror the event shapes produced by `@earendil-works/pi-coding-agent` and
 * routed through `session.subscribe(cb)` in pi-session.mjs and
 * pi-subagent-runner.mjs.
 *
 * Tests typically wire these into the existing `mockSubscribe` / `mockPrompt`
 * scaffolding by capturing the subscribe callback in a closure, then iterating
 * the synthesized event array inside the prompt mock.
 *
 * Usage example (matches pi-subagent-runner.spec.ts pattern):
 *
 * ```ts
 * import { synthesizeEmptyAgentEnd } from '../../../test-utils/pi-sdk-mocks';
 *
 * mocks.mockSubscribe.mockImplementation((cb) => {
 *   (mocks.mockSession as any)._cb = cb;
 * });
 * mocks.mockPrompt.mockImplementation(async () => {
 *   const cb = (mocks.mockSession as any)._cb;
 *   for (const evt of synthesizeEmptyAgentEnd()) cb(evt);
 * });
 * ```
 *
 * VAL-001 (2026-05-05): added to support the Pi-subagent empty-result guard
 * spec. Empty-text + null-errorMessage exposes the regression where
 * runSingleAttempt returned success despite zero output.
 */

/**
 * Pi SDK event shapes used by the subagent runner subscribe handler.
 * Kept loose (Record-typed message bodies) because the runtime SDK emits
 * additional fields the runner ignores.
 */
export type PiSdkEvent =
  | {
      type: 'message_update';
      assistantMessageEvent: {
        type: 'text_delta' | 'thinking_delta' | 'text_end' | 'thinking_end';
        delta?: string;
        text?: string;
        content?: string;
      };
    }
  | {
      type: 'message_end';
      message: {
        errorMessage?: string | null;
        usage?: { input?: number; output?: number };
      };
    }
  | {
      type: 'agent_end';
      messages: unknown[];
    }
  | {
      type: 'tool_execution_start';
      toolCallId?: string;
      toolName?: string;
      args?: Record<string, unknown>;
    }
  | {
      type: 'tool_execution_end';
      toolCallId?: string;
      result?: unknown;
      isError?: boolean;
    };

export interface SynthesizeEmptyOptions {
  /** Input tokens to report on message_end.usage. Default 0. */
  input?: number;
}

export interface SynthesizeProviderErrorOptions {
  /** Input tokens to report on message_end.usage. Default 5. */
  input?: number;
}

/**
 * Emit a session that completes with NO text deltas, an empty-text
 * message_end carrying `errorMessage: null` (the silent-success path), and a
 * normal `agent_end`. Mirrors the Gemini-safety-filter shape and any provider
 * that returns zero output without surfacing an error.
 *
 * VAL-001 root cause: pi-subagent-runner.mjs:625-633 only sets `error` when
 * `msg.errorMessage` is truthy. Without the guard, runSingleAttempt returns
 * `{text: '', error: null}` → caller treats as success at line 1064.
 */
export function synthesizeEmptyAgentEnd(opts: SynthesizeEmptyOptions = {}): PiSdkEvent[] {
  const input = opts.input ?? 0;
  return [
    {
      type: 'message_end',
      message: { errorMessage: null, usage: { input, output: 0 } },
    },
    { type: 'agent_end', messages: [] },
  ];
}

/**
 * Emit a session that ends with an upstream provider error captured on
 * `message_end.message.errorMessage`. Mirrors xai/openai/google provider
 * failure paths where the SDK populates errorMessage but does not throw.
 */
export function synthesizeProviderError(
  errorMessage: string,
  opts: SynthesizeProviderErrorOptions = {},
): PiSdkEvent[] {
  const input = opts.input ?? 5;
  return [
    {
      type: 'message_end',
      message: { errorMessage, usage: { input, output: 0 } },
    },
    // Spec 7 (A4): pi-session derives errorMessage/stopReason from the LAST
    // assistant message in agent_end.messages (pi-session.mjs::lastMsg) —
    // mirror the real SDK shape so error-path simulations survive the
    // host-stack migration.
    {
      type: 'agent_end',
      messages: [
        {
          role: 'assistant',
          stopReason: 'error',
          errorMessage,
          content: [],
        },
      ],
    },
  ];
}

/**
 * Convenience wrapper for a Gemini-style safety-filter rejection. The
 * upstream string matches the regex bucket
 * `/safety|blocked|content policy/i` in pi-session.mjs::classifyErrorCode,
 * which routes to SAFETY_FILTER.
 */
export function synthesizeSafetyFilter(opts: SynthesizeProviderErrorOptions = {}): PiSdkEvent[] {
  return synthesizeProviderError('Response was blocked by safety filter (probability: HIGH)', opts);
}
