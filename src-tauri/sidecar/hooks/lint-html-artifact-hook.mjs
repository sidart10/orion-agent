#!/usr/bin/env node
/**
 * Anti-slop HTML-artifact lint hook (PostToolUse).
 *
 * Fires after a `mcp__canvas__canvas` tool call. When the action is 'html'
 * (the agent rendered an HTML artifact to the canvas), it runs the
 * anti-slop linter against the generated HTML (which lives in the tool
 * INPUT — Orion's HTML artifacts are render-only and never persisted) and
 * rounds actionable findings back to the agent so it can self-correct on
 * the next turn.
 *
 * AI-WITH-YOU: this hook NEVER mutates the artifact. It only surfaces a
 * `<artifact-lint>` system reminder. The user already has v1 on the canvas;
 * the agent re-emits a corrected `<artifact>` and the USER owns the send.
 *
 * DUAL-ENGINE PARITY: the return shape is
 * `{ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext } }`.
 * This is the ONE shape both engines honor on PostToolUse:
 *   - Pi: engine/pi-hook-adapter.mjs reads `hookSpecificOutput.additionalContext`
 *     and appends it to the tool result (it does NOT forward `systemMessage`).
 *   - Claude SDK: PostToolUse honors `hookSpecificOutput.additionalContext`.
 * Returning `systemMessage` instead would silently drop the reminder on Pi.
 *
 * Triggering: only when there is at least one P0 or P1 finding. P2-only
 * ("nice to have", e.g. a missing data-od-id anchor) does not warrant
 * prompting a full re-emit — surfacing it would be nagging, not helping.
 * When P0/P1 exists, ALL findings (incl. any P2) are bundled into the
 * single reminder so the agent sees the full picture.
 *
 * Input (stdin): JSON with { tool_name, tool_input, ... }
 * Output (stdout): JSON, optionally with hookSpecificOutput.additionalContext
 */

import { lintArtifact, renderFindingsForAgent } from '../design-systems/lint-artifact.mjs';

// Read stdin
let inputData = '';
process.stdin.setEncoding('utf-8');
for await (const chunk of process.stdin) {
  inputData += chunk;
}

function emitNothing() {
  console.log(JSON.stringify({}));
  process.exit(0);
}

let input;
try {
  input = JSON.parse(inputData);
} catch {
  // Invalid input — exit silently (never block the tool).
  emitNothing();
}

// Defensive field access — both engines normalize to snake_case, but the
// Claude SDK occasionally surfaces camelCase, so accept both (mirrors
// todo-reminder-hook.mjs).
const toolName = input.tool_name || input.toolName || '';
const toolInput = input.tool_input || input.toolInput || {};

// Only lint the canvas tool's html action.
if (toolName !== 'mcp__canvas__canvas' || toolInput.action !== 'html') {
  emitNothing();
}

const html = typeof toolInput.html === 'string' ? toolInput.html : '';
if (!html) emitNothing();

let findings = [];
try {
  findings = lintArtifact(html);
} catch {
  // The linter is best-effort — never block on a lint failure.
  emitNothing();
}

// Round-trip only when something is actually worth fixing (P0/P1). P2-only
// findings are advisories and must not nag a re-emit.
const actionable = findings.some((f) => f.severity === 'P0' || f.severity === 'P1');
if (!actionable) {
  emitNothing();
}

const body = renderFindingsForAgent(findings);
console.log(
  JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PostToolUse',
      additionalContext: body,
    },
  }),
);
process.exit(0);
