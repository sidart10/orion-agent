/**
 * Pi Session Utilities — shared helpers for Pi agent session management
 *
 * Spec 7 (A2/M12): `mapEffortToThinking` + `ensureNullAgentDir` moved here
 * from pi-session.mjs (which re-exports them for its existing callers) so
 * the subagent runner needs NO pi-session import — that is what lets the
 * transport-ownership allowlist (gate a) shrink in Task 11.
 *
 * @module engine/pi-session-utils
 */

import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { mapEffortToReasoningLevel } from "./pi-session-fingerprint.mjs";

/**
 * Map Pi ThinkingLevel names to Orion effort levels.
 * Orion uses: 'low', 'medium', 'high' (default 'high')
 * Pi uses: 'off', 'minimal', 'low', 'medium', 'high', 'xhigh'
 *
 * @param {string|undefined} effort - Orion effort level
 * @returns {string} Pi thinking level
 */
export function mapEffortToThinking(effort) {
  // Spec 5 (M11): the canonical mapping lives in the pure fingerprint leaf —
  // the MAPPED value is a session-cache execution-fingerprint input, so the
  // host and this module must never disagree.
  return mapEffortToReasoningLevel(effort);
}

// Null agent dir — blocks ~/.pi/agent/ global discovery.
// Eagerly resolved at module load; fall back to tmpdir if Rust hasn't asserted
// ORION_APP_DATA_DIR yet.
function getNullAgentDir() {
  const appDataDir = process.env.ORION_APP_DATA_DIR;
  if (appDataDir) {
    return join(appDataDir, "pi-null-agent");
  }
  console.warn(
    "[pi-session] ORION_APP_DATA_DIR missing during module init; falling back to tmpdir() for pi-null-agent",
  );
  return join(tmpdir(), "orion-pi-null");
}

const NULL_AGENT_DIR = getNullAgentDir();
let _nullAgentDirEnsured = false;

export function ensureNullAgentDir() {
  if (_nullAgentDirEnsured) return NULL_AGENT_DIR;
  try {
    mkdirSync(NULL_AGENT_DIR, { recursive: true });
    _nullAgentDirEnsured = true;
  } catch (err) {
    console.warn(
      `[pi-session] Failed to create NULL_AGENT_DIR at ${NULL_AGENT_DIR}: ${err?.message || err}. Pi agent discovery blocking may not work.`,
    );
  }
  return NULL_AGENT_DIR;
}

/**
 * Apply system prompt override to a Pi session using the triple-patch pattern.
 *
 * The Pi SDK's `_rebuildSystemPrompt()` is called by `setActiveToolsByName()`,
 * `extendResourcesFromExtensions()`, and `reload()` — all of which can fire
 * during or after session construction. A single `session.agent.state.systemPrompt`
 * mutation is overwritten by these calls because `_rebuildSystemPrompt` re-reads
 * from the ResourceLoader (which has no override for subagent sessions).
 *
 * This triple-patch ensures the prompt survives all rebuild triggers:
 * 1. `agent.state.systemPrompt` — immediate visible value
 * 2. `_baseSystemPrompt` — survives `setActiveToolsByName` calls
 * 3. `_rebuildSystemPrompt` — returns override regardless of ResourceLoader state
 *
 * Pattern source: OpenClaw src/agents/pi-embedded-runner/system-prompt.ts:99-110
 *
 * @param {import('@earendil-works/pi-coding-agent').AgentSession} session
 * @param {string} prompt - The system prompt to apply
 */
export function applySystemPromptOverride(session, prompt) {
  if (!prompt || !session?.agent?.state) return;

  session.agent.state.systemPrompt = prompt;

  // Patch private fields to prevent Pi SDK from overwriting on turn rebuild.
  // _baseSystemPrompt is the cached value that _rebuildSystemPrompt starts from.
  // _rebuildSystemPrompt is the function that re-assembles the prompt from
  // the ResourceLoader — we replace it to always return our override.
  session._baseSystemPrompt = prompt;
  session._rebuildSystemPrompt = () => prompt;
}
