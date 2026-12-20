/**
 * Continuity Extractors (IMPL-001)
 *
 * Pure heuristic extractors over an array of transcript "turns" producing
 * the structured continuity fields described in schema.mjs.
 *
 * No I/O, no async, no mutation of caller input. Conservative — false
 * negatives are fine, false positives pollute continuity. The caller is
 * expected to feed the result through `normalize()` from schema.mjs for
 * shape validation and capping.
 *
 * Expected turn shape (best-effort, handles malformed entries):
 *   {
 *     role: 'user' | 'assistant' | 'tool' | 'system',
 *     content: string,
 *     ts?: string | undefined,
 *     timestamp?: number | undefined,
 *     tools?: Array<{
 *       name: string,
 *       input: object,
 *       result?: unknown,
 *       isError?: boolean,
 *     }>,
 *   }
 */

const DIRECTIVE_WORDS = [/\bmust\b/i, /\bnever\b/i, /\balways\b/i, /\bdon[ '’]?t\b/i];

const VERIFICATION_HINTS = [
  /\bvitest\b/i,
  /\bnpm\s+(run\s+)?test\b/i,
  /\bnpx\s+(vitest|test|jest)\b/i,
  /\bjest\b/i,
  /\bpytest\b/i,
  /\btsc\b/i,
  /\bcargo\s+(test|check|clippy)\b/i,
  /\beslint\b/i,
];

const TOOL_OP_MAP = { Read: 'read', Edit: 'edit', Write: 'write' };

/**
 * Extract structured continuity fields from a transcript of turns.
 *
 * @param {Array<unknown>} turns
 * @returns {{
 *   currentObjective: string | null,
 *   decisions: Array<{ id: null, text: string, source: string, ts: string }>,
 *   pendingActions: Array<{ id: null, text: string, owner: string, status: string }>,
 *   openQuestions: Array<{ id: null, text: string, blocking: boolean }>,
 *   userDirectives: string[],
 *   filesTouched: Array<{ path: string, operations: string[], lastTouchedAt: string }>,
 *   artifacts: Array<object>,
 *   verification: Array<{ command: string, status: string, ts: string }>,
 *   compactSummaries: Array<object>,
 *   recentExchange: Array<{ role: string, content: string, ts: string }>,
 * }}
 */
export function extractFromTranscript(turns) {
  if (!Array.isArray(turns)) return emptyExtraction();

  const decisions = [];
  const pendingActions = [];
  const openQuestions = [];
  const userDirectives = [];
  const recentExchange = [];

  for (const raw of turns) {
    const turn = safeTurn(raw);
    if (turn) {
      collectFromContent(turn, { decisions, pendingActions, openQuestions, userDirectives });
      recentExchange.push({ role: turn.role, content: turn.content, ts: turn.ts });
    }
  }

  const { filesTouched, verification } = collectFromTools(turns);

  return {
    currentObjective: null,
    decisions,
    pendingActions,
    openQuestions,
    userDirectives,
    filesTouched,
    artifacts: [],
    verification,
    compactSummaries: [],
    recentExchange,
  };
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

function emptyExtraction() {
  return {
    currentObjective: null,
    decisions: [],
    pendingActions: [],
    openQuestions: [],
    userDirectives: [],
    filesTouched: [],
    artifacts: [],
    verification: [],
    compactSummaries: [],
    recentExchange: [],
  };
}

function safeTurn(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const role = typeof raw.role === 'string' ? raw.role : null;
  const content = typeof raw.content === 'string' ? raw.content : null;
  if (!role || !content) return null;
  return { role, content, ts: tsString(raw.ts ?? raw.timestamp) };
}

function tsString(maybe) {
  if (typeof maybe === 'string' && maybe.length > 0) return maybe;
  if (typeof maybe === 'number' && Number.isFinite(maybe)) {
    try { return new Date(maybe).toISOString(); } catch { /* fallthrough */ }
  }
  return new Date().toISOString();
}

function collectFromContent(turn, sinks) {
  const { decisions, pendingActions, openQuestions, userDirectives } = sinks;
  const lines = turn.content.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // ---- Decisions ----
    const decMarker = line.match(/^DECISION:\s*(.+)$/i);
    if (decMarker) {
      pushUniqueByLowerText(decisions, {
        id: null,
        text: decMarker[1].trim(),
        source: turn.role === 'user' ? 'user' : 'assistant',
        ts: turn.ts,
      });
    } else if (
      /\bwe will\b/i.test(line) ||
      /\bdecided\b/i.test(line) ||
      /\bagreed to\b/i.test(line)
    ) {
      pushUniqueByLowerText(decisions, {
        id: null,
        text: line,
        source: turn.role === 'user' ? 'user' : 'assistant',
        ts: turn.ts,
      });
    }

    // ---- Pending actions ----
    const todo = line.match(/^TODO:\s*(.+)$/i);
    const next = line.match(/^Next:\s*(.+)$/i);
    const followup = line.match(/^Follow-?up:\s*(.+)$/i);
    const checkedOpen = line.match(/^[-*]\s*\[\s\]\s*(.+)$/);
    const checkedDone = /^[-*]\s*\[[xX]\]\s*/.test(line);
    if (!checkedDone) {
      const m = todo || next || followup || checkedOpen;
      if (m) {
        pushUniqueByLowerText(pendingActions, {
          id: null,
          text: m[1].trim(),
          owner: turn.role === 'user' ? 'user' : 'agent',
          status: 'pending',
        });
      }
    }

    // ---- Open questions ----
    const qMarker = line.match(/^QUESTION:\s*(.+)$/i);
    if (qMarker) {
      pushUniqueByLowerText(openQuestions, {
        id: null,
        text: qMarker[1].trim(),
        blocking: false,
      });
    } else if (turn.role === 'user' && /\?\s*$/.test(line)) {
      pushUniqueByLowerText(openQuestions, {
        id: null,
        text: line,
        blocking: false,
      });
    }

    // ---- User directives ----
    if (turn.role === 'user' && DIRECTIVE_WORDS.some(re => re.test(line))) {
      if (!userDirectives.includes(line)) userDirectives.push(line);
    }
  }
}

function collectFromTools(turns) {
  const filesByPath = new Map();
  const verification = [];
  for (const raw of turns) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.tools)) continue;
    for (const tool of raw.tools) {
      if (!tool || typeof tool !== 'object') continue;
      const name = typeof tool.name === 'string' ? tool.name : '';
      const input = (tool.input && typeof tool.input === 'object') ? tool.input : {};
      const isError = Boolean(tool.isError);

      if (name in TOOL_OP_MAP) {
        const filePath = typeof input.file_path === 'string' ? input.file_path : null;
        if (!filePath) continue;
        const op = TOOL_OP_MAP[name];
        const existing = filesByPath.get(filePath);
        if (existing) {
          if (!existing.operations.includes(op)) existing.operations.push(op);
          existing.lastTouchedAt = new Date().toISOString();
        } else {
          filesByPath.set(filePath, {
            path: filePath,
            operations: [op],
            lastTouchedAt: new Date().toISOString(),
          });
        }
        continue;
      }

      if (name === 'Bash') {
        const command = typeof input.command === 'string' ? input.command : null;
        if (!command) continue;
        if (!VERIFICATION_HINTS.some(re => re.test(command))) continue;
        verification.push({
          command,
          status: isError ? 'failed' : 'passed',
          ts: new Date().toISOString(),
        });
      }
    }
  }
  return { filesTouched: [...filesByPath.values()], verification };
}

function pushUniqueByLowerText(list, entry) {
  const key = entry.text.toLowerCase();
  if (list.some(x => x.text.toLowerCase() === key)) return;
  list.push(entry);
}
