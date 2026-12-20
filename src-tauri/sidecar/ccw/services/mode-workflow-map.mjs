/**
 * CCW Mode-Workflow Map
 *
 * Maps keyword types (from keyword-detector) to execution modes.
 * Keywords that don't map to modes return null.
 *
 * This is a config/constant file — detailed workflow configs grow in Plan B.
 */

// ── Keyword → Mode Mapping ───────────────────────────────────────────────

/**
 * Maps keyword types to their corresponding execution mode.
 * null = keyword has special behavior but doesn't activate a mode.
 */
export const KEYWORD_TO_MODE = {
  autopilot: 'autopilot',
  ralph: 'ralph',
  ultrawork: 'ultrawork',
  swarm: 'swarm',
  pipeline: 'pipeline',
  team: 'team',
  // Keywords that don't map to modes:
  cancel: null,
  plan: null,
  ralplan: null,
  tdd: null,
  ultrathink: null,
  deepsearch: null,
  analyze: null,
  codex: null,
  gemini: null,
  ultrapilot: null,
};

// ── Query Functions ──────────────────────────────────────────────────────

/**
 * Get the workflow mode for a given keyword type.
 *
 * @param {string} keywordType - A keyword type from the keyword-detector
 * @returns {string|null} The mode name, or null if no mode mapping
 */
export function getWorkflowConfig(keywordType) {
  if (!keywordType || typeof keywordType !== 'string') return null;
  return KEYWORD_TO_MODE[keywordType] ?? null;
}

/**
 * Check whether a keyword type maps to an execution mode.
 *
 * @param {string} keywordType
 * @returns {boolean}
 */
export function isModeKeyword(keywordType) {
  return getWorkflowConfig(keywordType) !== null;
}

/**
 * Get all keyword types that map to modes.
 *
 * @returns {string[]}
 */
export function getModeKeywords() {
  return Object.entries(KEYWORD_TO_MODE)
    .filter(([, mode]) => mode !== null)
    .map(([keyword]) => keyword);
}
