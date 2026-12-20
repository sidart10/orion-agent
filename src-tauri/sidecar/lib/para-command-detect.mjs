/**
 * PARA Task Command Detector (zero-dependency leaf).
 *
 * Pure detector for whether a completed Bash tool call was an `orion para`
 * task-mutation command. Kept as a zero-dependency leaf so the Pi
 * tool-complete path (engine/pi-tool-complete-side-effects.mjs) can import it
 * without pulling a heavy graph. Logic is defined here exactly once.
 *
 * ZERO imports — keep this a pure leaf module.
 */

/**
 * Detect whether a completed Bash tool call was an `orion para` task-mutation
 * command (create, update, complete, delete, plan-task, queue, execute).
 *
 * Read-only subcommands (list, show) are excluded — they don't change data.
 *
 * @param {string|undefined} toolName
 * @param {{ command?: string }|undefined} input
 * @param {boolean} isError
 * @returns {boolean}
 */
export function isTaskParaCommand(toolName, input, isError) {
  if (toolName !== "Bash" || isError) return false;
  const cmd = input?.command;
  if (typeof cmd !== "string") return false;
  return /^orion\s+para\s+(plan-task|queue|execute|create|update|complete|delete)\b/.test(
    cmd,
  );
}
