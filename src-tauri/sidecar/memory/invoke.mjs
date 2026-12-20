/**
 * Memory Invoke Bridge (Epic 6, Phase 4)
 *
 * Allows MCP tool handlers to call Rust memory functions via the sidecar IPC protocol.
 * Uses pending promises with timeout, same pattern as permissions RPC.
 *
 * Flow:
 *   MCP tool handler calls invoke('memory_search', args)
 *   → emit({ type: 'invokeMemoryRequest', id, command, args }) to Rust via stdout
 *   → Rust calls memory function, sends { type: 'invokeMemoryResult', id, result } via stdin
 *   → handleResult() resolves the pending promise
 */

import crypto from 'node:crypto';

export function createInvokeBridge(emit, options = {}) {
  // Default 15s — strictly ABOVE Rust's 8s memory-invoke ceiling (see
  // src-tauri/src/sidecar/registry/routing.rs). When Rust times out at 8s it
  // sends back a structured InvokeMemoryResult error ("Memory invoke timed out
  // after 8s ..."); keeping this JS deadline well above 8s ensures that
  // structured error wins instead of this opaque "Invoke timeout" firing first.
  const timeoutMs = options.timeoutMs || 15_000;
  // Optional structured logger — emits round-trip timing on the invoke path.
  const log = typeof options.log === 'function' ? options.log : null;
  const pendingInvokes = new Map();
  // Timed-out ids kept so a reply that arrives AFTER the JS deadline is logged
  // instead of silently discarded — a late reply is the one signal that
  // distinguishes "Rust was slow" from "reply genuinely lost" when diagnosing
  // the user-facing "Invoke timeout ... reply likely dropped" error.
  const recentTimeouts = new Map();
  const RECENT_TIMEOUTS_MAX = 50;

  function rememberTimeout(id, command, sentAt) {
    recentTimeouts.set(id, { command, sentAt, timedOutAt: Date.now() });
    if (recentTimeouts.size > RECENT_TIMEOUTS_MAX) {
      const oldest = recentTimeouts.keys().next().value;
      recentTimeouts.delete(oldest);
    }
  }

  function invoke(command, args) {
    const id = `inv_${crypto.randomUUID()}`;
    const sentAt = Date.now();
    if (log) {
      log(`[memory-invoke] request-sent id=${id} command=${command}`);
    }
    return new Promise((resolve, reject) => {
      const timeoutHandle = setTimeout(() => {
        if (pendingInvokes.has(id)) {
          pendingInvokes.delete(id);
          const elapsedMs = Date.now() - sentAt;
          rememberTimeout(id, command, sentAt);
          // Unconditional stderr — cron path constructs the bridge without a
          // logger, and a dropped reply must never be invisible.
          console.error(
            `[memory-invoke] timeout id=${id} command=${command} elapsedMs=${elapsedMs}`,
          );
          if (log) {
            log(
              `[memory-invoke] timeout id=${id} command=${command} elapsedMs=${elapsedMs}`,
            );
          }
          reject(
            new Error(
              `Invoke timeout: ${command} (no reply after ${elapsedMs}ms; Rust ceiling is 8s — reply likely dropped)`,
            ),
          );
        }
      }, timeoutMs);
      pendingInvokes.set(id, { resolve, reject, timeoutHandle, sentAt });
      emit({ type: 'invokeMemoryRequest', id, command, args });
    });
  }

  function handleResult(command) {
    const { id, result, error } = command;
    const pending = pendingInvokes.get(id);
    if (!pending) {
      const late = recentTimeouts.get(id);
      if (late) {
        recentTimeouts.delete(id);
        const totalMs = Date.now() - late.sentAt;
        console.error(
          `[memory-invoke] LATE reply id=${id} command=${late.command} arrived ${totalMs}ms after send (deadline ${timeoutMs}ms)${error ? ` error=${error}` : ''} — Rust replied but too slowly; caller already saw a timeout`,
        );
      }
      return;
    }
    clearTimeout(pending.timeoutHandle);
    pendingInvokes.delete(id);
    if (log) {
      const elapsedMs = Date.now() - pending.sentAt;
      log(
        `[memory-invoke] reply-received id=${id} elapsedMs=${elapsedMs}${error ? ' (error)' : ''}`,
      );
    }
    if (error) {
      pending.reject(new Error(error));
    } else {
      pending.resolve(result);
    }
  }

  return { invoke, handleResult };
}
