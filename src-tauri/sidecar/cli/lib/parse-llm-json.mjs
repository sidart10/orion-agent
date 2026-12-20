/**
 * Extract structured JSON from LLM output.
 *
 * LLM responses often wrap JSON in markdown fenced blocks or include
 * preamble/postamble text. This utility extracts the JSON reliably.
 *
 * Extraction strategy (in order):
 *   1. Parse entire output as JSON
 *   2. Extract from ```json ... ``` fenced blocks
 *   3. Extract from first { ... } or [ ... ] boundary
 *
 * @param {string} stdout - Raw LLM output
 * @returns {object|null} Parsed JSON object, or null on failure
 */
export function parseLlmJson(stdout) {
  if (!stdout || typeof stdout !== 'string') return null;

  const trimmed = stdout.trim();
  if (!trimmed) return null;

  // Strategy 1: Try parsing the entire output as JSON
  try {
    return JSON.parse(trimmed);
  } catch {
    // Not pure JSON — continue
  }

  // Strategy 2: Extract from ```json ... ``` fenced blocks
  const fencedMatch = trimmed.match(/```(?:json)?\s*\n?([\s\S]*?)\n?\s*```/);
  if (fencedMatch) {
    try {
      return JSON.parse(fencedMatch[1].trim());
    } catch {
      // Fenced block wasn't valid JSON — continue
    }
  }

  // Strategy 3: Extract from first { ... } or [ ... ] boundary
  const firstBrace = trimmed.indexOf('{');
  const firstBracket = trimmed.indexOf('[');

  // Find the earliest JSON start
  let startIdx = -1;
  let closeChar = '';

  if (firstBrace >= 0 && (firstBracket < 0 || firstBrace < firstBracket)) {
    startIdx = firstBrace;
    closeChar = '}';
  } else if (firstBracket >= 0) {
    startIdx = firstBracket;
    closeChar = ']';
  }

  if (startIdx >= 0) {
    // Find matching close by counting depth
    let depth = 0;
    let inString = false;
    let escape = false;

    for (let i = startIdx; i < trimmed.length; i++) {
      const ch = trimmed[i];

      if (escape) {
        escape = false;
        continue;
      }

      if (ch === '\\' && inString) {
        escape = true;
        continue;
      }

      if (ch === '"') {
        inString = !inString;
        continue;
      }

      if (inString) continue;

      if (ch === '{' || ch === '[') depth++;
      if (ch === '}' || ch === ']') depth--;

      if (depth === 0) {
        try {
          return JSON.parse(trimmed.slice(startIdx, i + 1));
        } catch {
          break;
        }
      }
    }
  }

  return null;
}
