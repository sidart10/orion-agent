/**
 * Keyword Detector
 *
 * Detects workflow-triggering keywords in user messages.
 * Maps CCW keyword types to Orion skill activations.
 * Pure functions — no side effects, no DI dependencies.
 *
 * Ported from CCW: ccw/src/core/hooks/keyword-detector.ts
 * Adapted: keyword types remapped to Orion skills where applicable.
 */

import { KEYWORD_PRIORITY } from '../types.mjs';

// ── Keyword Patterns ────────────────────────────────────────────────────
// Each pattern is a regex tested against sanitized user text.

const KEYWORD_PATTERNS = {
  cancel: /\bcancel\b/i,
  ralph: /\bralph\b/i,
  autopilot: /\bautopilot\b/i,
  ultrapilot: /\bultrapilot\b/i,
  // Negative lookbehind: skip "my team", "the team", "our team", etc.
  team: /(?<!\b(?:my|the|our|a|his|her|their|its)\s)\bteam\b/i,
  ultrawork: /\bultrawork\b/i,
  swarm: /\bswarm\s+\d+\s+agents?\b/i,
  pipeline: /\bpipeline\b/i,
  ralplan: /\bralplan\b/i,
  plan: /\bplan\b/i,
  tdd: /\btdd\b/i,
  ultrathink: /\bultrathink\b/i,
  deepsearch: /\bdeepsearch\b/i,
  analyze: /\banalyze\b/i,
  codex: /\bcodex\b/i,
  gemini: /\bgemini\b/i,
};

// ── Text Sanitization ───────────────────────────────────────────────────

/**
 * Remove noise from user text that could cause false keyword matches.
 * Strips XML tags, URLs, file paths, and code blocks.
 *
 * @param {string} text
 * @returns {string}
 */
export function sanitizeText(text) {
  if (!text) return '';

  let cleaned = text;

  // Remove XML self-closing tags: <foo />
  cleaned = cleaned.replace(/<[^>]+\/>/g, '');
  // Remove XML open/close tags: <foo> ... </foo>
  cleaned = cleaned.replace(/<\/?[^>]+>/g, '');
  // Remove URLs
  cleaned = cleaned.replace(/https?:\/\/[^\s)]+/g, '');
  // Remove file paths (Unix and Windows)
  cleaned = cleaned.replace(/(?:\/[\w.-]+){2,}/g, '');
  cleaned = cleaned.replace(/[A-Z]:\\[\w\\.-]+/gi, '');
  // Remove fenced code blocks
  cleaned = cleaned.replace(/```[\s\S]*?```/g, '');
  // Remove inline code
  cleaned = cleaned.replace(/`[^`]+`/g, '');

  return cleaned;
}

// ── Detection Functions ─────────────────────────────────────────────────

/**
 * Detect the highest-priority keyword in user text.
 *
 * @param {string} text - Raw user message
 * @param {object} [opts]
 * @param {boolean} [opts.teamEnabled=true] - Whether team/swarm/ultrapilot are active
 * @returns {{ type: string, match: string, index: number } | null}
 */
export function detectKeywords(text, opts = {}) {
  const { teamEnabled = true } = opts;
  const sanitized = sanitizeText(text);
  if (!sanitized.trim()) return null;

  for (const type of KEYWORD_PRIORITY) {
    // Skip team-related keywords when team mode is disabled
    if (!teamEnabled && (type === 'team' || type === 'ultrapilot' || type === 'swarm')) {
      continue;
    }

    const pattern = KEYWORD_PATTERNS[type];
    if (!pattern) continue;

    const match = sanitized.match(pattern);
    if (match) {
      return {
        type,
        match: match[0],
        index: match.index,
      };
    }
  }

  return null;
}

/**
 * Get all detected keywords with conflict resolution.
 *
 * Rules:
 * - `cancel` is exclusive — suppresses all other detections
 * - `team` beats `autopilot` — removes autopilot from results
 * - `ultrapilot` and `swarm` also imply `team`
 *
 * @param {string} text
 * @param {object} [opts]
 * @param {boolean} [opts.teamEnabled=true]
 * @returns {Array<{ type: string, match: string, index: number }>}
 */
export function getAllKeywords(text, opts = {}) {
  const { teamEnabled = true } = opts;
  const sanitized = sanitizeText(text);
  if (!sanitized.trim()) return [];

  const results = [];

  for (const type of KEYWORD_PRIORITY) {
    if (!teamEnabled && (type === 'team' || type === 'ultrapilot' || type === 'swarm')) {
      continue;
    }

    const pattern = KEYWORD_PATTERNS[type];
    if (!pattern) continue;

    const match = sanitized.match(pattern);
    if (match) {
      results.push({
        type,
        match: match[0],
        index: match.index,
      });

      // ultrapilot/swarm imply team
      if (teamEnabled && (type === 'ultrapilot' || type === 'swarm')) {
        const teamMatch = sanitized.match(KEYWORD_PATTERNS.team);
        if (!teamMatch) {
          // Add synthetic team detection
          results.push({
            type: 'team',
            match: match[0],
            index: match.index,
          });
        }
      }
    }
  }

  // Conflict resolution
  const hasCancel = results.some(r => r.type === 'cancel');
  if (hasCancel) {
    return results.filter(r => r.type === 'cancel');
  }

  const hasTeam = results.some(r => r.type === 'team');
  if (hasTeam) {
    return results.filter(r => r.type !== 'autopilot');
  }

  return results;
}

/**
 * Get the single highest-priority keyword with its original match position.
 *
 * @param {string} text
 * @param {object} [opts]
 * @param {boolean} [opts.teamEnabled=true]
 * @returns {{ type: string, match: string, index: number } | null}
 */
export function getPrimaryKeyword(text, opts = {}) {
  const all = getAllKeywords(text, opts);
  return all.length > 0 ? all[0] : null;
}
