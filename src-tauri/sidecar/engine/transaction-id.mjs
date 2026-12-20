/**
 * Transaction ID — generate, inject, and parse TX-IDs for cross-CLI tracing.
 *
 * Uses node:crypto (no external deps) since nanoid is not in sidecar/package.json.
 * The character set (A-Za-z0-9_-) matches nanoid's URL-safe alphabet so IDs are
 * human-readable and regex-safe in log files.
 *
 * @module engine/transaction-id
 */

import { randomBytes } from "node:crypto";

/** URL-safe alphabet matching nanoid's default (A-Za-z0-9_-), 64 chars. */
const ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";
const TX_ID_REGEX = /\[TX-ID: (txn-[\w-]{12})\]/;

/**
 * Generate a new transaction ID: 'txn-' prefix + 12-char URL-safe random string.
 * Format: txn-XXXXXXXXXXXX (exactly 16 chars total, matches /^txn-[\w-]{12}$/).
 *
 * @returns {string}
 */
export function generateTransactionId() {
  const bytes = randomBytes(12);
  let id = "";
  for (let i = 0; i < 12; i++) {
    // Mask to 6 bits (0-63) to index into 64-char alphabet — no modulo bias.
    id += ALPHABET[bytes[i] & 63];
  }
  return `txn-${id}`;
}

/**
 * Inject a TX-ID marker into prompt content at the head.
 * Format: '[TX-ID: txn-xxx]\n\n<prompt>'
 *
 * Caller is responsible for deciding WHETHER to inject (gated by
 * ORION_TXN_ID_INJECT env, default false per Q4 resolution 2026-04-22).
 *
 * @param {string} prompt
 * @param {string} txnId
 * @returns {string}
 */
export function injectTransactionId(prompt, txnId) {
  return `[TX-ID: ${txnId}]\n\n${prompt}`;
}

/**
 * Parse a TX-ID from a prompt string. Returns txnId or null.
 * Matches anywhere in the string (not anchored to start).
 *
 * @param {string} prompt
 * @returns {string|null}
 */
export function parseTransactionId(prompt) {
  const m = prompt.match(TX_ID_REGEX);
  return m ? m[1] : null;
}

/**
 * Pure injection decision — extracted for unit testing without handler.mjs deps.
 *
 * Returns the (possibly modified) prompt string. Injection is gated behind
 * ORION_TXN_ID_INJECT env (default false per Q4 resolution 2026-04-22).
 * Review-mode queries (reviewMode=true or target!=null) are never injected.
 *
 * @param {string} prompt
 * @param {string} txnId
 * @param {{ reviewMode?: boolean, target?: unknown }} command
 * @param {Record<string, string | undefined>} env
 * @returns {string}
 */
export function maybeInjectTxnId(prompt, txnId, command, env) {
  const injectionEnabled = env.ORION_TXN_ID_INJECT === "true";
  const isReviewMode = command?.reviewMode === true || command?.target != null;
  if (injectionEnabled && !isReviewMode) {
    return injectTransactionId(prompt, txnId);
  }
  return prompt;
}
