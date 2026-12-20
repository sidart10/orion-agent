/**
 * Pi tool-complete PARA side-effects (dual-engine parity leaf).
 *
 * Runs the SAME three Claude-only side-effects the Claude path runs after a
 * tool_result (the pre-Spec-9 Claude path), in the SAME order, ALL
 * fail-safe. Factored into a leaf module so it can be imported and unit-tested
 * WITHOUT pulling pi-session's heavy `@earendil-works/pi-coding-agent` import
 * graph (same rationale as lib/para-command-detect.mjs). pi-session.mjs imports
 * + re-exports this and calls it once from its `tool_execution_end` handler.
 *
 * Only leaf-safe imports (the three shared detectors — none pull in the Pi SDK):
 *   - handleToolCompleteWithParaSync (para-sync-handler.mjs)
 *   - isKnowledgeStoreCommand / triggerEmbedPending (memory/embed-after-store.mjs)
 *   - isTaskParaCommand (lib/para-command-detect.mjs)
 *
 * @module engine/pi-tool-complete-side-effects
 */

import { handleToolCompleteWithParaSync } from "../para-sync-handler.mjs";
import {
  isKnowledgeStoreCommand,
  triggerEmbedPending,
} from "../memory/embed-after-store.mjs";
import { isTaskParaCommand } from "../lib/para-command-detect.mjs";

// Pi names its native tools lowercase (bash/write/edit) but the SHARED Claude-side
// detectors gate on the capitalized Claude tool names (WRITE_TOOLS=['Write','Edit'],
// toolName==='Bash'). Normalize so Pi tool-completes actually match. Non-native names
// (mcp__*, "Skill", already-capitalized) pass through unchanged via the ?? fallback.
const PI_NATIVE_TOOL_NAME_MAP = { bash: "Bash", write: "Write", edit: "Edit" };

/**
 * Run the three PARA tool-complete side-effects (Pi engine parity).
 *
 * Order (byte-compatible with the Claude path):
 *   1. handleToolCompleteWithParaSync → emits `paraSync` for a PARA _meta.yaml
 *      Write/Edit (internally no-ops for non-Write/Edit + non-PARA paths, so
 *      negative Write cases need no extra guard).
 *   2. isTaskParaCommand → emits `taskDataChanged {action:'updated',
 *      taskId:'refresh-all'}` after a successful `orion para <verb>` Bash.
 *   3. isKnowledgeStoreCommand → triggerEmbedPending(memoryInvoke) after a
 *      successful `orion knowledge store` Bash (skipped when memoryInvoke null).
 *
 * A para-sync bug must NEVER crash the Pi query — the async handler rejection
 * is `.catch`-swallowed and the synchronous detection block is try/wrapped.
 *
 * @param {object} args
 * @param {string|undefined} args.toolName - Resolved tool name from start side.
 * @param {object|undefined} args.input - Raw tool input (event.args).
 * @param {boolean} args.isError - Whether the tool errored.
 * @param {string} args.requestId - Request id for the event payloads.
 * @param {(event: object) => void} args.emit - IPC emit function.
 * @param {Function|null} [args.memoryInvoke] - Optional memory-invoke bridge;
 *   when null/absent the embedding-backfill branch is skipped (no throw).
 * @param {Function} args.logFn - Non-fatal logger.
 * @param {object} [args.options] - Optional pass-through to
 *   handleToolCompleteWithParaSync (e.g. `{ statFn }` injection for tests).
 */
export function runPiToolCompleteSideEffects({
  toolName,
  input,
  isError,
  requestId,
  emit,
  memoryInvoke = null,
  logFn,
  options,
}) {
  // Pi emits native tool names lowercase (bash/write/edit); the shared Claude-side
  // detectors gate on the capitalized Claude names. Normalize ONCE here so all three
  // detectors match in production. Non-native names pass through via the ?? fallback.
  const normalizedToolName = PI_NATIVE_TOOL_NAME_MAP[toolName] ?? toolName;

  // (1) paraSync — async, fire-and-forget. Internally no-ops for non-Write/Edit
  // and non-PARA paths, so no extra guard needed here.
  handleToolCompleteWithParaSync(
    { toolName: normalizedToolName, input, isError },
    requestId,
    emit,
    options,
  ).catch((err) =>
    logFn(
      `[pi-session] PARA sync handler error (non-fatal): ${err?.message ?? err}`,
    ),
  );

  // (2) + (3) synchronous detection — try-wrapped so a detector throw can never
  // crash the Pi query.
  try {
    if (isTaskParaCommand(normalizedToolName, input, isError)) {
      emit({
        type: "taskDataChanged",
        id: requestId,
        action: "updated",
        taskId: "refresh-all",
      });
    }
    if (isKnowledgeStoreCommand(normalizedToolName, input, isError)) {
      if (memoryInvoke) {
        triggerEmbedPending(memoryInvoke, logFn).catch((err) =>
          logFn(
            `[pi-session] embed-after-store error (non-fatal): ${err?.message ?? err}`,
          ),
        );
      }
    }
  } catch (sideEffectErr) {
    logFn(
      `[pi-session] tool-complete side-effect detection error (non-fatal): ${sideEffectErr?.message ?? sideEffectErr}`,
    );
  }
}
