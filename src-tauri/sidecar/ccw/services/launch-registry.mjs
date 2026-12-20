/**
 * CCW Launch Registry
 *
 * Maps workflow modes to SDK execution configurations. In CCW, this defined
 * interactive-mode launch parameters for PTY CLI tools. In Orion, it maps
 * modes to SDK agent/query configurations.
 *
 * Ported from CCW: ccw/src/core/services/cli-launch-registry.ts (53 LOC stub)
 * Expanded for Orion Agent's SDK-based execution model.
 */

// ── Execution Modes ───────────────────────────────────────────────────

/**
 * @typedef {'default' | 'plan'} LaunchMode
 * - default: Normal SDK query with standard permissions
 * - plan: SDK query in read-only/plan mode
 */

/**
 * @typedef {object} LaunchConfig
 * @property {LaunchMode} mode
 * @property {'sandboxed'} accessMode
 * @property {false} userAvailable
 * @property {string} [agentName] - If set, delegate to this agent
 * @property {string} [permissionMode] - SDK permission mode override
 * @property {number} [maxTurns] - Max conversation turns
 * @property {Record<string, string>} [env] - Extra env vars for the query
 */

// ── Agent Mapping ─────────────────────────────────────────────────────

/**
 * Map CCW workflow keywords to Orion agent configurations.
 * CCW originally launched PTY sessions with different CLI tools.
 * Orion uses SDK subagent delegation instead.
 */
const MODE_LAUNCH_CONFIGS = {
  // CCW keyword modes → SDK execution configs
  autopilot: {
    mode: 'default', accessMode: 'sandboxed', userAvailable: false,
    maxTurns: 200,
  },
  ultrapilot: {
    mode: 'default', accessMode: 'sandboxed', userAvailable: false,
    maxTurns: 500,
  },
  plan: {
    mode: 'plan',
    accessMode: 'sandboxed', userAvailable: false,
    permissionMode: 'plan',
    maxTurns: 50,
  },
  tdd: {
    mode: 'default',
    accessMode: 'sandboxed', userAvailable: false,
    maxTurns: 100,
  },
  pipeline: {
    mode: 'default', accessMode: 'sandboxed', userAvailable: false,
    maxTurns: 300,
  },
  team: {
    mode: 'default',
    accessMode: 'sandboxed', userAvailable: false,
    maxTurns: 100,
  },
  swarm: {
    mode: 'default', accessMode: 'sandboxed', userAvailable: false,
    maxTurns: 500,
  },
  analyze: {
    mode: 'plan',
    accessMode: 'sandboxed', userAvailable: false,
    permissionMode: 'plan',
    maxTurns: 30,
  },
  deepsearch: {
    mode: 'plan',
    accessMode: 'sandboxed', userAvailable: false,
    permissionMode: 'plan',
    maxTurns: 50,
  },
  ultrathink: {
    mode: 'default',
    accessMode: 'sandboxed', userAvailable: false,
    maxTurns: 50,
  },

  // Multi-CLI modes (Plan C) — map to Orion SDK equivalents
  // NOTE: gemini-delegate and codex-delegate agents are placeholders.
  // They do not exist yet — these entries are forward declarations for
  // when multi-model orchestration is implemented.
  gemini: {
    mode: 'default',
    accessMode: 'sandboxed', userAvailable: false,
    agentName: 'gemini-delegate',  // placeholder — agent not yet implemented
    maxTurns: 100,
  },
  codex: {
    mode: 'default',
    accessMode: 'sandboxed', userAvailable: false,
    agentName: 'codex-delegate',  // placeholder — agent not yet implemented
    maxTurns: 100,
  },
};

const KNOWN_MODES = new Set(Object.keys(MODE_LAUNCH_CONFIGS));

const DEFAULT_CONFIG = {
  mode: 'default',
  accessMode: 'sandboxed',
  userAvailable: false,
  maxTurns: 100,
};

// ── Public API ────────────────────────────────────────────────────────

/**
 * Get the launch configuration for a given workflow mode keyword.
 *
 * @param {string} modeKeyword - The workflow mode (e.g., 'autopilot', 'tdd', 'plan')
 * @returns {LaunchConfig}
 */
export function getLaunchConfig(modeKeyword) {
  if (KNOWN_MODES.has(modeKeyword)) {
    return { ...MODE_LAUNCH_CONFIGS[modeKeyword] };
  }
  return { ...DEFAULT_CONFIG };
}

/**
 * Check if a mode keyword is known.
 *
 * @param {string} modeKeyword
 * @returns {boolean}
 */
export function isKnownMode(modeKeyword) {
  return KNOWN_MODES.has(modeKeyword);
}

/**
 * Get all known mode keywords.
 *
 * @returns {string[]}
 */
export function getKnownModes() {
  return [...KNOWN_MODES];
}

/**
 * Merge a base config with mode-specific overrides.
 * Used by the queue scheduler to create execution context.
 *
 * @param {string} modeKeyword
 * @param {Partial<LaunchConfig>} overrides
 * @returns {LaunchConfig}
 */
export function buildLaunchConfig(modeKeyword, overrides = {}) {
  const base = getLaunchConfig(modeKeyword);
  return { ...base, ...overrides };
}
