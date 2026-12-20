/**
 * CLI Output Converter
 *
 * Normalizes heterogeneous CLI output (Gemini JSON-lines, plain text, etc.)
 * into a uniform CliOutputUnit[] intermediate representation. This decouples
 * the executor from CLI-specific output formats.
 *
 * All 5 CLI parsers implemented: Gemini, Codex, Claude, Qwen (reuses Gemini),
 * OpenCode. Qwen uses GeminiJsonLineParser directly (identical output format).
 *
 * Architecture:
 *   CLI stdout/stderr → IOutputParser.parse(chunk, stream) → CliOutputUnit[]
 *                        IOutputParser.flush()              → CliOutputUnit[]
 *   CliOutputUnit[]   → flattenOutputUnits(units, options)  → string
 *
 * @module ccw/cli/output-converter
 */

// ── CliOutputUnit ───────────────────────────────────────────────────────
//
// The core intermediate representation. Every parser emits these.
//
// Valid types:
//   'stdout'             — Raw stdout text (non-JSON, or unknown format)
//   'stderr'             — Raw stderr text
//   'agent_message'      — Agent's natural language response
//   'thought'            — Internal reasoning (thinking/chain-of-thought)
//   'tool_call'          — Tool invocation (meta.tool = tool name)
//   'tool_result'        — Tool execution result
//   'code'               — Code block output
//   'file_diff'          — File diff/patch output
//   'progress'           — Progress indicator
//   'metadata'           — Session metadata (token usage, model info, etc.)
//   'system'             — System-level message
//   'streaming_content'  — Partial streaming content
//   'error'              — Error message
//
// @typedef {Object} CliOutputUnit
// @property {string} type       — One of the types above
// @property {string} content    — Text content
// @property {string} timestamp  — ISO-8601 timestamp
// @property {Object} [meta]     — Optional metadata (tool name, file path, etc.)

// ── IOutputParser ───────────────────────────────────────────────────────
//
// Interface that all CLI-specific parsers implement.
//
// @typedef {Object} IOutputParser
// @property {function(Buffer, string): CliOutputUnit[]} parse
//   — Parse a chunk of data. `stream` is 'stdout' or 'stderr'.
// @property {function(): CliOutputUnit[]} flush
//   — Flush any remaining buffered data on stream end.


// ── Helpers ─────────────────────────────────────────────────────────────

/**
 * Create a CliOutputUnit with the current timestamp.
 *
 * @param {string} type    — Unit type (see CliOutputUnit typedef)
 * @param {string} content — Text content
 * @param {Object} [meta]  — Optional metadata
 * @returns {CliOutputUnit}
 */
function makeUnit(type, content, meta) {
  const unit = {
    type,
    content,
    timestamp: new Date().toISOString(),
  };
  if (meta !== undefined) {
    unit.meta = meta;
  }
  return unit;
}


// ── GeminiJsonLineParser ────────────────────────────────────────────────
//
// Parses Gemini CLI output in `-o stream-json` format.
//
// Gemini CLI with `--output-mode stream-json` (or `-o stream-json`) emits
// newline-delimited JSON objects on stdout. Each object has a `type` field
// that indicates the event kind:
//
//   {"type":"text","content":"Hello..."}
//   {"type":"actionGroup","actions":[{"type":"toolUse","input":{...}}]}
//   {"type":"turnEnd","metadata":{...}}
//
// The parser:
//   1. Accumulates data in a buffer (JSON lines may arrive split across chunks)
//   2. Splits on newlines
//   3. Attempts JSON.parse() on each complete line
//   4. Maps Gemini event types to CliOutputUnit types
//   5. Falls back to stdout/stderr for non-JSON lines

export class GeminiJsonLineParser {
  constructor() {
    /** @type {string} Internal buffer for incomplete lines */
    this._buffer = '';
  }

  /**
   * Parse a chunk of data from stdout or stderr.
   *
   * @param {Buffer} chunk  — Raw data from the child process
   * @param {string} stream — 'stdout' or 'stderr'
   * @returns {CliOutputUnit[]} Parsed output units
   */
  parse(chunk, stream) {
    const text = chunk.toString('utf-8');
    this._buffer += text;

    const units = [];
    const lines = this._buffer.split('\n');

    // The last element is either empty (line ended with \n) or an
    // incomplete line that needs to stay in the buffer.
    this._buffer = lines.pop() || '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue; // Skip empty lines between JSON objects

      const parsed = this._tryParseLine(trimmed, stream);
      if (parsed.length > 0) {
        units.push(...parsed);
      }
    }

    return units;
  }

  /**
   * Flush any remaining buffered content.
   * Called when the child process stream ends.
   *
   * @returns {CliOutputUnit[]} Final output units
   */
  flush() {
    const remaining = this._buffer.trim();
    this._buffer = '';

    if (!remaining) return [];

    return this._tryParseLine(remaining, 'stdout');
  }

  /**
   * Try to parse a single line as JSON, then map to CliOutputUnit(s).
   * If JSON parsing fails, emit as a raw stdout/stderr unit.
   *
   * @param {string} line   — A single line of text (already trimmed)
   * @param {string} stream — 'stdout' or 'stderr'
   * @returns {CliOutputUnit[]}
   * @private
   */
  _tryParseLine(line, stream) {
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      // Not valid JSON — emit as raw text with the appropriate stream type
      const type = stream === 'stderr' ? 'stderr' : 'stdout';
      return [makeUnit(type, line)];
    }

    // Successfully parsed JSON — map Gemini event types to CliOutputUnit
    return this._mapGeminiEvent(obj);
  }

  /**
   * Map a parsed Gemini JSON event to one or more CliOutputUnit(s).
   *
   * Gemini event type mapping:
   *   "text"        → agent_message
   *   "actionGroup" → tool_call (one per action)
   *   "turnEnd"     → metadata
   *   <other>       → stdout (serialized JSON)
   *
   * @param {Object} obj — Parsed JSON event from Gemini
   * @returns {CliOutputUnit[]}
   * @private
   */
  _mapGeminiEvent(obj) {
    const eventType = obj.type;

    switch (eventType) {
      // ── Text response ───────────────────────────────────────────────
      case 'text':
        return [makeUnit('agent_message', obj.content || '')];

      // ── Action group (tool calls, code execution, etc.) ─────────────
      case 'actionGroup':
        return this._mapActionGroup(obj);

      // ── Turn end (metadata) ─────────────────────────────────────────
      case 'turnEnd':
        return [
          makeUnit(
            'metadata',
            JSON.stringify(obj.metadata || {}),
            { event: 'turnEnd' }
          ),
        ];

      // ── Unknown event types → passthrough as stdout ─────────────────
      default:
        return [makeUnit('stdout', JSON.stringify(obj))];
    }
  }

  /**
   * Map an actionGroup event to individual CliOutputUnit(s).
   *
   * Each action in the group is mapped independently:
   *   - toolUse → tool_call (with meta.tool = toolName)
   *   - other   → stdout (serialized)
   *
   * @param {Object} obj — The actionGroup event
   * @returns {CliOutputUnit[]}
   * @private
   */
  _mapActionGroup(obj) {
    const actions = obj.actions;
    if (!Array.isArray(actions) || actions.length === 0) return [];

    const units = [];
    for (const action of actions) {
      if (action.type === 'toolUse') {
        units.push(
          makeUnit(
            'tool_call',
            JSON.stringify(action.input || {}),
            { tool: action.toolName || 'unknown' }
          )
        );
      } else {
        // Non-toolUse actions (codeExecution, etc.) — emit as stdout
        units.push(makeUnit('stdout', JSON.stringify(action)));
      }
    }
    return units;
  }
}


// ── TextPassthroughParser ───────────────────────────────────────────────
//
// Simple passthrough parser that wraps raw text chunks as stdout/stderr
// units. Used as the default fallback for CLIs without a structured output
// format, or when the output format is unknown.

export class TextPassthroughParser {
  /**
   * Wrap a raw chunk as a single stdout or stderr unit.
   *
   * @param {Buffer} chunk  — Raw data from the child process
   * @param {string} stream — 'stdout' or 'stderr'
   * @returns {CliOutputUnit[]} Single-element array
   */
  parse(chunk, stream) {
    const content = chunk.toString('utf-8');
    const type = stream === 'stderr' ? 'stderr' : 'stdout';
    return [makeUnit(type, content)];
  }

  /**
   * No buffering needed — always returns empty.
   *
   * @returns {CliOutputUnit[]} Empty array
   */
  flush() {
    return [];
  }
}


// ── Factory ─────────────────────────────────────────────────────────────

/**
 * Create an output parser for the given format and tool.
 *
 * The `tool` parameter disambiguates when multiple CLIs share the same
 * format string (e.g., Qwen uses Gemini's JSON-line format).
 *
 * @param {string} [format='json-lines'] — Output format identifier
 * @param {string} [tool] — CLI tool name for tool-specific routing
 * @returns {IOutputParser}
 */
export function createOutputParser(format = 'json-lines', tool) {
  // If format is explicitly 'text', use passthrough regardless of tool
  // (e.g., Codex `resume` subcommand doesn't support --json)
  if (format === 'text') {
    return new TextPassthroughParser();
  }

  // Tool-specific routing (takes priority over format string)
  if (tool) {
    switch (tool) {
      case 'codex':
        return new CodexJsonLineParser();
      case 'claude':
        return new ClaudeJsonLineParser();
      case 'opencode':
        return new OpenCodeJsonLineParser();
      // Qwen uses identical format to Gemini — reuse parser
      case 'qwen':
      case 'gemini':
        return new GeminiJsonLineParser();
    }
  }

  // Fallback: format-based routing (backwards compatible)
  switch (format) {
    case 'json-lines':
      return new GeminiJsonLineParser();

    case 'text':
      return new TextPassthroughParser();

    default:
      return new TextPassthroughParser();
  }
}


// ── flattenOutputUnits ──────────────────────────────────────────────────

/**
 * Flatten output units to text, with optional filtering.
 *
 * Useful for extracting the agent's natural language response from a mixed
 * stream of tool calls, metadata, and stderr noise.
 *
 * @param {CliOutputUnit[]} units — Array of output units
 * @param {Object} [options={}]
 * @param {string[]} [options.includeTypes]          — Only include these unit types
 * @param {string[]} [options.excludeTypes]          — Exclude these unit types
 * @param {boolean}  [options.stripCommandJsonBlocks] — Strip embedded ```json ... ``` blocks
 * @returns {string} Concatenated and trimmed text content
 *
 * @example
 * // Get just the agent's response text
 * const response = flattenOutputUnits(units, { includeTypes: ['agent_message'] });
 *
 * @example
 * // Get everything except metadata and tool calls
 * const text = flattenOutputUnits(units, {
 *   excludeTypes: ['metadata', 'tool_call'],
 *   stripCommandJsonBlocks: true,
 * });
 */
export function flattenOutputUnits(units, options = {}) {
  let filtered = units;

  // Apply includeTypes filter (whitelist)
  if (options.includeTypes) {
    filtered = filtered.filter(u => options.includeTypes.includes(u.type));
  }

  // Apply excludeTypes filter (blacklist)
  if (options.excludeTypes) {
    filtered = filtered.filter(u => !options.excludeTypes.includes(u.type));
  }

  // Concatenate content
  let text = filtered.map(u => u.content).join('');

  // Strip embedded JSON code blocks if requested
  // Matches: ```json\n{...}\n```
  if (options.stripCommandJsonBlocks) {
    text = text.replace(/```json\n\{[\s\S]*?\}\n```/g, '');
  }

  return text.trim();
}


// ── CodexJsonLineParser ─────────────────────────────────────────────────
//
// Parses Codex CLI output in `--json` format.
//
// Codex sends JSON to **stderr** (not stdout). The executor routes both
// streams through the parser. Non-JSON stderr lines are classified as
// progress (informational) vs error (real failures).
//
// Event types:
//   thread.started        → metadata
//   turn.started          → progress
//   item.started          → progress
//   item.completed        → branch on item.type:
//     reasoning           → thought
//     agent_message       → agent_message
//     command_execution   → tool_call (captures aggregated_output, exit_code)
//     function_call       → tool_call
//   turn.completed        → metadata (captures usage)
//   response_item (legacy)→ agent_message (payload.type === 'message')

export class CodexJsonLineParser {
  constructor() {
    /** @type {string} */
    this._buffer = '';
  }

  /**
   * @param {Buffer} chunk
   * @param {string} stream - 'stdout' or 'stderr'
   * @returns {CliOutputUnit[]}
   */
  parse(chunk, stream) {
    const text = chunk.toString('utf-8');
    this._buffer += text;

    const units = [];
    const lines = this._buffer.split('\n');
    this._buffer = lines.pop() || '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      let obj;
      try {
        obj = JSON.parse(trimmed);
      } catch {
        // Non-JSON line — classify as progress or stderr
        units.push(makeUnit(
          this._classifyNonJson(trimmed) ? 'stderr' : 'progress',
          trimmed
        ));
        continue;
      }

      units.push(...this._mapCodexEvent(obj));
    }

    return units;
  }

  /** @returns {CliOutputUnit[]} */
  flush() {
    const remaining = this._buffer.trim();
    this._buffer = '';
    if (!remaining) return [];

    let obj;
    try {
      obj = JSON.parse(remaining);
      return this._mapCodexEvent(obj);
    } catch {
      // Codex writes to stderr — classify residuals consistently with parse()
      return [makeUnit(
        this._classifyNonJson(remaining) ? 'stderr' : 'progress',
        remaining,
      )];
    }
  }

  /**
   * Classify non-JSON stderr content as error (true) or progress (false).
   * @param {string} line
   * @returns {boolean} true if likely an error
   * @private
   */
  _classifyNonJson(line) {
    const lower = line.toLowerCase();
    return (
      lower.includes('error') ||
      lower.includes('fatal') ||
      lower.includes('panic') ||
      lower.includes('traceback')
    );
  }

  /**
   * @param {Object} obj
   * @returns {CliOutputUnit[]}
   * @private
   */
  _mapCodexEvent(obj) {
    const type = obj.type;

    switch (type) {
      case 'thread.started':
        return [makeUnit('metadata', JSON.stringify(obj), { event: 'thread.started', sessionId: obj.thread_id })];

      case 'turn.started':
        return [makeUnit('progress', 'Turn started')];

      case 'item.started':
        return [makeUnit('progress', `Item started: ${obj.item?.type || 'unknown'}`,
          { itemType: obj.item?.type })];

      case 'item.completed':
        return this._mapItemCompleted(obj);

      case 'turn.completed':
        return [makeUnit('metadata', JSON.stringify(obj.usage || {}),
          { event: 'turn.completed' })];

      // Legacy format — Codex sometimes emits response_item
      case 'response_item':
        if (obj.payload?.type === 'message') {
          const text = obj.payload.content?.map(c => c.text || '').join('') || '';
          return [makeUnit('agent_message', text)];
        }
        return [makeUnit('stdout', JSON.stringify(obj))];

      default:
        return [makeUnit('stdout', JSON.stringify(obj))];
    }
  }

  /**
   * @param {Object} obj - item.completed event
   * @returns {CliOutputUnit[]}
   * @private
   */
  _mapItemCompleted(obj) {
    const item = obj.item || {};
    const itemType = item.type;

    switch (itemType) {
      case 'reasoning':
        return [makeUnit('thought', item.summary?.join('\n') || item.text || '')];

      case 'agent_message':
      case 'message': {
        const text = Array.isArray(item.content)
          ? item.content.map(c => c.text || '').join('')
          : (item.text || '');
        return [makeUnit('agent_message', text)];
      }

      case 'command_execution':
        return [makeUnit('tool_call', item.aggregated_output || '', {
          tool: 'shell',
          command: item.command || '',
          exitCode: item.exit_code,
        })];

      case 'function_call':
        return [makeUnit('tool_call', JSON.stringify(item.arguments || {}), {
          tool: item.name || 'unknown',
        })];

      default:
        return [makeUnit('stdout', JSON.stringify(obj))];
    }
  }
}


// ── ClaudeJsonLineParser ────────────────────────────────────────────────
//
// Parses Claude CLI output in `--output-format stream-json` format.
//
// Claude CLI emits 3 primary event types:
//   system (subtype: init)    → metadata (model, tools, session_id)
//   assistant (message)       → agent_message (from content blocks)
//   result (subtype: success) → metadata (cost, usage, duration)
//
// Claude stream-json does NOT emit token-by-token deltas — assistant
// events contain the full message content.

export class ClaudeJsonLineParser {
  constructor() {
    /** @type {string} */
    this._buffer = '';
  }

  /**
   * @param {Buffer} chunk
   * @param {string} stream
   * @returns {CliOutputUnit[]}
   */
  parse(chunk, stream) {
    const text = chunk.toString('utf-8');
    this._buffer += text;

    const units = [];
    const lines = this._buffer.split('\n');
    this._buffer = lines.pop() || '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      let obj;
      try {
        obj = JSON.parse(trimmed);
      } catch {
        const type = stream === 'stderr' ? 'stderr' : 'stdout';
        units.push(makeUnit(type, trimmed));
        continue;
      }

      units.push(...this._mapClaudeEvent(obj));
    }

    return units;
  }

  /** @returns {CliOutputUnit[]} */
  flush() {
    const remaining = this._buffer.trim();
    this._buffer = '';
    if (!remaining) return [];

    let obj;
    try {
      obj = JSON.parse(remaining);
      return this._mapClaudeEvent(obj);
    } catch {
      return [makeUnit('stdout', remaining)];
    }
  }

  /**
   * @param {Object} obj
   * @returns {CliOutputUnit[]}
   * @private
   */
  _mapClaudeEvent(obj) {
    const type = obj.type;

    switch (type) {
      case 'system':
        return [makeUnit('metadata', JSON.stringify(obj), {
          event: 'system',
          subtype: obj.subtype,
          sessionId: obj.session_id,
          model: obj.model,
        })];

      case 'assistant': {
        const content = obj.message?.content;
        if (!Array.isArray(content)) return [makeUnit('stdout', JSON.stringify(obj))];

        const units = [];
        for (const block of content) {
          if (block.type === 'text') {
            units.push(makeUnit('agent_message', block.text || ''));
          } else if (block.type === 'tool_use') {
            units.push(makeUnit('tool_call', JSON.stringify(block.input || {}), {
              tool: block.name || 'unknown',
              toolUseId: block.id,
            }));
          } else if (block.type === 'thinking') {
            // Extended thinking blocks — map to thought units
            units.push(makeUnit('thought', block.thinking || ''));
          }
          // NOTE: tool_result blocks appear in 'user' events (not 'assistant').
          // C2 does not handle 'user' events — tool results are not captured.
        }
        return units.length > 0 ? units : [makeUnit('stdout', JSON.stringify(obj))];
      }

      case 'result':
        return [makeUnit('metadata', JSON.stringify(obj), {
          event: 'result',
          subtype: obj.subtype,
          cost: obj.cost_usd,
          duration: obj.duration_ms,
        })];

      default:
        return [makeUnit('stdout', JSON.stringify(obj))];
    }
  }
}


// ── OpenCodeJsonLineParser ──────────────────────────────────────────────
//
// Parses OpenCode CLI output in `--format json` mode.
//
// 4 event types:
//   step_start                → progress
//   text (part.text)          → agent_message
//   tool_use (part.tool/input/output) → tool_call / tool_result
//   step_finish (part.tokens/cost)    → metadata
//
// Quirk: timestamp is Unix milliseconds (number), not ISO string.

export class OpenCodeJsonLineParser {
  constructor() {
    /** @type {string} */
    this._buffer = '';
  }

  /**
   * @param {Buffer} chunk
   * @param {string} stream
   * @returns {CliOutputUnit[]}
   */
  parse(chunk, stream) {
    const text = chunk.toString('utf-8');
    this._buffer += text;

    const units = [];
    const lines = this._buffer.split('\n');
    this._buffer = lines.pop() || '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      let obj;
      try {
        obj = JSON.parse(trimmed);
      } catch {
        const type = stream === 'stderr' ? 'stderr' : 'stdout';
        units.push(makeUnit(type, trimmed));
        continue;
      }

      units.push(...this._mapOpenCodeEvent(obj));
    }

    return units;
  }

  /** @returns {CliOutputUnit[]} */
  flush() {
    const remaining = this._buffer.trim();
    this._buffer = '';
    if (!remaining) return [];

    let obj;
    try {
      obj = JSON.parse(remaining);
      return this._mapOpenCodeEvent(obj);
    } catch {
      return [makeUnit('stdout', remaining)];
    }
  }

  /**
   * @param {Object} obj
   * @returns {CliOutputUnit[]}
   * @private
   */
  _mapOpenCodeEvent(obj) {
    const type = obj.type;

    // Normalize timestamp — OpenCode uses Unix ms, convert to ISO
    const ts = typeof obj.timestamp === 'number'
      ? new Date(obj.timestamp).toISOString()
      : undefined;

    switch (type) {
      case 'step_start':
        return [makeUnit('progress', obj.message || 'Step started')];

      case 'text': {
        const content = obj.part?.text || obj.content || '';
        const unit = makeUnit('agent_message', content);
        if (ts) unit.timestamp = ts;
        return [unit];
      }

      case 'tool_use': {
        const units = [];
        const part = obj.part || {};
        const callUnit = makeUnit('tool_call', JSON.stringify(part.input || {}), {
          tool: part.tool || 'unknown',
        });
        if (ts) callUnit.timestamp = ts;
        units.push(callUnit);
        // If output is included inline, emit a tool_result too
        if (part.output !== undefined) {
          const resultUnit = makeUnit('tool_result',
            typeof part.output === 'string' ? part.output : JSON.stringify(part.output),
            { tool: part.tool || 'unknown' }
          );
          if (ts) resultUnit.timestamp = ts;
          units.push(resultUnit);
        }
        return units;
      }

      case 'step_finish': {
        const unit = makeUnit('metadata', JSON.stringify(obj.part || {}), {
          event: 'step_finish',
          tokens: obj.part?.tokens,
          cost: obj.part?.cost,
        });
        if (ts) unit.timestamp = ts;
        return [unit];
      }

      default:
        return [makeUnit('stdout', JSON.stringify(obj))];
    }
  }
}
