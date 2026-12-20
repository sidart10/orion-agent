/**
 * Tool-surface rules shared by Pi parent and child sessions.
 *
 * Keep this module dependency-free: pi-tools imports the subagent runner, so
 * the runner cannot import pi-tools back just to reuse the child denylist.
 */

/** Tools whose state, UI ownership, or recursion semantics are parent-only. */
export const UNSAFE_FOR_CHILDREN = new Set([
  "ask_user_question",
  "TodoWrite",
  "spawn_subagent",
  "switch_model",
]);

/**
 * Return the exact input definition objects that are safe to inherit.
 *
 * @param {Array<{name?: string}>|null|undefined} tools
 * @returns {Array}
 */
export function filterChildSafeTools(tools) {
  return (Array.isArray(tools) ? tools : []).filter(
    (tool) => !UNSAFE_FOR_CHILDREN.has(tool?.name),
  );
}

/** Assign the child-safe surface without importing the full Pi tool graph. */
export function populateChildToolset(toolsRef, wrappedTools) {
  const childToolset = filterChildSafeTools(wrappedTools);
  if (toolsRef) toolsRef.current = childToolset;
  return childToolset;
}
