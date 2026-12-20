/**
 * CCW Instruction Assembler
 *
 * Assembles the final instruction/prompt string for SDK agent execution.
 * In CCW, this assembled sendText strings for PTY CLI sessions. In Orion,
 * it assembles prompts for SDK `query()` calls and skill invocations.
 *
 * Ported from CCW: ccw/src/core/services/cli-instruction-assembler.ts (37 LOC stub)
 * Expanded for Orion Agent's SDK-based execution model.
 */

// ── Instruction Types ─────────────────────────────────────────────────

/**
 * @typedef {'prompt' | 'skill' | 'command' | 'agent'} InstructionType
 * - prompt: Raw text sent as user message to SDK query()
 * - skill: Skill invocation (prefixed with /)
 * - command: CLI-style command (translated to SDK tool call)
 * - agent: Agent delegation (translated to SDK Agent tool)
 */

// ── Core Assembler ────────────────────────────────────────────────────

/**
 * Assemble an instruction for SDK execution.
 *
 * Unlike CCW's original which formatted text for PTY stdin, this assembles
 * prompts suitable for Orion's SDK `query()` or skill invocation.
 *
 * @param {InstructionType} instructionType
 * @param {string} content - The instruction content/prompt text
 * @param {object} [options]
 * @param {string} [options.skillName] - Required when instructionType is 'skill'
 * @param {string} [options.agentName] - Required when instructionType is 'agent'
 * @param {string} [options.projectContext] - Optional project path context
 * @param {Record<string, unknown>} [options.variables] - Template variables to interpolate
 * @returns {string} Assembled instruction ready for SDK execution
 */
export function assembleInstruction(instructionType, content, options = {}) {
  const { skillName, agentName, projectContext, variables } = options;

  // Interpolate template variables if provided
  let resolved = content;
  if (variables && Object.keys(variables).length > 0) {
    resolved = interpolateTemplate(content, variables);
  }

  switch (instructionType) {
    case 'skill': {
      const name = skillName || '';
      // In Orion, skills are invoked via the Skill tool or /name syntax
      return `/${name} ${resolved}`.trim();
    }

    case 'agent': {
      const agent = agentName || 'general-purpose';
      // Agent delegation: assembled as a prompt with agent context
      return `[Agent: ${agent}] ${resolved}`;
    }

    case 'command':
      // Commands pass through as-is (handler interprets them)
      return resolved;

    case 'prompt':
    default:
      // Raw prompts: optionally prepend project context
      if (projectContext) {
        return `[Project: ${projectContext}]\n\n${resolved}`;
      }
      return resolved;
  }
}

// ── Template Interpolation ────────────────────────────────────────────

/**
 * Interpolate {{variable}} placeholders in a template string.
 *
 * @param {string} template
 * @param {Record<string, unknown>} variables
 * @returns {string}
 */
export function interpolateTemplate(template, variables) {
  return template.replace(/\{\{(\w+(?:\.\w+)*)\}\}/g, (match, path) => {
    const value = getNestedValue(variables, path);
    return value !== undefined ? String(value) : match;
  });
}

/**
 * Access a nested object value by dot-path (e.g., "task.title").
 *
 * @param {Record<string, unknown>} obj
 * @param {string} path
 * @returns {unknown}
 */
function getNestedValue(obj, path) {
  return path.split('.').reduce((current, key) => {
    if (current == null || typeof current !== 'object') return undefined;
    return current[key];
  }, obj);
}

// ── Batch Assembly ────────────────────────────────────────────────────

/**
 * Assemble instructions for a batch of steps (used by flow executor).
 *
 * @param {Array<{type: InstructionType, content: string, options?: object}>} steps
 * @returns {string[]} Assembled instructions
 */
export function assembleInstructions(steps) {
  return steps.map(step =>
    assembleInstruction(step.type, step.content, step.options || {})
  );
}
