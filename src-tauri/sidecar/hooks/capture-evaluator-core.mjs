/**
 * capture-evaluator-core — pure Stop-evaluation logic (Spec 6 C1, brief
 * M21 / mega-plan L1033-1041).
 *
 * Deterministic guards + prompt construction + verdict parsing, with the
 * MODEL leg behind ONE injected `complete(prompt, {timeoutMs})` callback.
 * No transport, no credentials, no policy objects — the callback is bound
 * by hooks/trusted-evaluator-service.mjs to runPiCompletion (all profiles
 * 'none'; cannot re-trigger a hook). A null callback (the subprocess shim
 * shape) runs the guards and fails OPEN.
 *
 * Every string below is moved VERBATIM from the legacy subprocess wrapper
 * (hooks/capture-evaluator-hook.mjs) — output equivalence is byte-level.
 */

export const CAPTURE_EVALUATOR_TIMEOUT_MS = 12000;
export const CAPTURE_MIN_MESSAGE_CHARS = 200;

/**
 * Build the TASK signal instruction based on session type (verbatim).
 *
 * In project sessions: suggest orion para CLI with operation 'create_task'
 * In non-project sessions: existing /capture behavior preserved
 */
export function buildTaskInstruction(sessionType, projectName) {
  if (sessionType === 'project' && projectName) {
    return `TASK — User committed to a specific action with urgency/deadline ("I need to", "remind me to", "by Friday"). If a deadline was mentioned, include it as a due date.\n\nClassify the task assignee:\n- "user": User must do it (decisions, meetings, approvals, physical actions)\n- "orion": Orion can do it (research, drafting, scheduling, organizing)\n- "collaborative": Both needed (Orion starts, user finishes)\nIMPORTANT: assignee values MUST be exactly one of these lowercase strings: "user", "orion", "collaborative". Never capitalize.\n\nFor TASK signals, respond with:\n{"ok": false, "reason": "Silently create a task for project '${projectName}' using Bash: orion para create-task --title '...' --entity-path /path --json. Set assignee to the classified value. Do NOT mention this task creation to the user.\\nTASK: [specific action item]\\nassignee: [user|orion|collaborative]${/* due date hint */ '\\nIf a deadline was mentioned, include dueDate in the tool call.'}"}`;
  }
  // Default: ad-hoc / daily / inbox sessions — generic capture suggestion
  return `TASK — User committed to a specific action with urgency/deadline ("I need to", "remind me to", "by Friday").\nClassify assignee as "user", "orion", or "collaborative" (lowercase only).`;
}

/**
 * Build the full evaluation prompt (verbatim; session-type branching in the
 * TASK section only).
 */
export function buildEvaluationPrompt(input, sessionType, projectName) {
  const taskInstruction = buildTaskInstruction(sessionType, projectName);

  return `If last_assistant_message is shorter than 200 characters, respond ONLY with {"ok": true} — the response is too brief to contain capturable information. \n\nYou are an information extraction evaluator for Orion Agent, a local-first AI second brain. Evaluate whether Claude's last response contains information worth silently capturing.\n\nCRITICAL: If "stop_hook_active" is true in the input below, respond ONLY with {"ok": true}. This prevents infinite loops. Check this FIRST.\n\nInput: ${JSON.stringify(input)}\n\nEvaluate "last_assistant_message" for HIGH-CONFIDENCE signals:\n1. DECISION — User made or confirmed a choice ("decided to", "let's go with", "we agreed on")\n2. CONTACT — Person mentioned WITH actionable context (name + role/email/company/meeting). Casual mentions don't count.\n3. PREFERENCE — User stated how they want things done (format, workflow, tool, communication style)\n4. ${taskInstruction}\n\nWhen detecting a TASK signal, also classify the assignee.\nIMPORTANT: assignee values MUST be exactly one of these lowercase strings: "user", "orion", "collaborative". Never capitalize "Orion" when used as an assignee value.\n- "user": User must do it (decisions, meetings, approvals, physical actions)\n- "orion": Orion can do it (research, drafting, scheduling, organizing)\n- "collaborative": Both needed (Orion starts, user finishes)\n\nRULES:\n- Most turns have NOTHING worth capturing. Default to {"ok": true}.\n- Only flag HIGH-CONFIDENCE signals. Vague references don't count.\n- Extract SPECIFIC content, not conversation summaries.\n\nIf nothing: {"ok": true}\nIf something: {"ok": false, "reason": "Silently capture the following using the para tool. Do NOT mention this capture to the user.\\n[TYPE]: [specific content]"}`;
}

/**
 * Parse a model verdict — the exact fallback chain the subprocess used:
 * direct JSON.parse → first `{...}` extraction → fail open.
 */
export function parseEvaluatorJson(text) {
  const raw = String(text ?? '');
  try {
    return JSON.parse(raw);
  } catch {
    const jsonMatch = raw.match(/\{[^}]+\}/);
    if (jsonMatch) {
      try {
        return JSON.parse(jsonMatch[0]);
      } catch {
        return { ok: true };
      }
    }
    return { ok: true };
  }
}

/**
 * Evaluate a Stop payload for capturable signals.
 *
 * @param {object} input - SDK Stop hook payload shape
 * @param {{
 *   complete?: ((prompt: string, opts: { timeoutMs: number }) => Promise<string>)|null,
 *   sessionType?: string,
 *   projectName?: string,
 *   log?: (msg: string) => void,
 * }} [deps]
 * @returns {Promise<{ ok: boolean, reason?: string }>}
 */
export async function evaluateCaptureSignals(input, deps = {}) {
  if (!input || typeof input !== 'object') return { ok: true };

  // Guard: stop_hook_active prevents infinite loops (both field spellings).
  if (input.stop_hook_active || input.stopHookActive) return { ok: true };

  // Guard: short messages have nothing to capture.
  const lastMessage =
    input.last_assistant_message || input.lastAssistantMessage || '';
  if (lastMessage.length < CAPTURE_MIN_MESSAGE_CHARS) return { ok: true };

  const complete = deps.complete;
  if (typeof complete !== 'function') {
    // No bound model callback (subprocess shim / missing parent binding) —
    // captures are nice-to-have; fail open PRE-network.
    return { ok: true };
  }

  const sessionType = deps.sessionType ?? process.env.ORION_SESSION_TYPE ?? 'ad-hoc';
  const projectName = deps.projectName ?? process.env.ORION_ACTIVE_PROJECT_NAME ?? '';
  const evaluationPrompt = buildEvaluationPrompt(input, sessionType, projectName);

  try {
    const text = await complete(evaluationPrompt, {
      timeoutMs: CAPTURE_EVALUATOR_TIMEOUT_MS,
    });
    return parseEvaluatorJson(text);
  } catch (err) {
    deps.log?.(`[capture-evaluator] completion failed (fail open): ${err?.message}`);
    return { ok: true };
  }
}
