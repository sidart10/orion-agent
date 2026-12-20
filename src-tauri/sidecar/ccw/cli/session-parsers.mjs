/**
 * CCW CLI Session Parsers
 *
 * Parse native CLI session files into a normalized message format.
 * Supports Gemini (JSON), Claude (JSONL), Codex (JSONL), and Qwen (JSONL).
 * OpenCode deferred to C3.2 (requires SQLite).
 *
 * Each parser reads a single session file and returns an array of
 * SessionMessage objects suitable for multi-turn prompt building or
 * conversation display.
 *
 * @typedef {Object} SessionMessage
 * @property {'user'|'assistant'|'system'} role
 * @property {string} content - Text content
 * @property {string} [toolName] - For tool_use/tool_result
 * @property {string} [toolInput] - Stringified tool input
 * @property {string} [toolResult] - Stringified tool result
 * @property {number} [timestamp] - Unix ms timestamp if available
 */

import { readFileSync } from 'fs';
import { debugLog } from './command-builder.mjs';

// ── Gemini Session Parser ───────────────────────────────────────────────────

/**
 * Parse a Gemini session JSON file into normalized messages.
 *
 * Gemini stores sessions as JSON with a `messages[]` array. Each message
 * has `role` ("user", "model", "tool") and `parts[]` containing text,
 * function calls, or function responses.
 *
 * @param {string} filePath - Absolute path to the session JSON file
 * @returns {SessionMessage[]} Normalized messages
 * @throws {Error} If the file cannot be read or parsed
 */
export function parseGeminiSession(filePath) {
  debugLog('PARSE', `Parsing Gemini session: ${filePath}`);

  const raw = readFileSync(filePath, 'utf-8');
  const session = JSON.parse(raw);

  if (!session || !Array.isArray(session.messages)) {
    debugLog('PARSE', 'Gemini session has no messages array');
    return [];
  }

  const startTime = session.startTime
    ? new Date(session.startTime).getTime()
    : undefined;

  /** @type {SessionMessage[]} */
  const messages = [];

  for (const msg of session.messages) {
    if (!msg || !Array.isArray(msg.parts)) continue;

    const role = mapGeminiRole(msg.role);

    for (const part of msg.parts) {
      // Text content
      if (part.text != null && part.text !== '') {
        messages.push({
          role,
          content: part.text,
          ...(startTime != null && { timestamp: startTime }),
        });
      }

      // Function call (tool invocation by the model)
      if (part.functionCall) {
        const fc = part.functionCall;
        messages.push({
          role,
          content: `Tool call: ${fc.name}`,
          toolName: fc.name,
          toolInput: safeStringify(fc.args),
          ...(startTime != null && { timestamp: startTime }),
        });
      }

      // Function response (tool result returned to the model)
      if (part.functionResponse) {
        const fr = part.functionResponse;
        messages.push({
          role,
          content: `Tool result: ${fr.name}`,
          toolName: fr.name,
          toolResult: safeStringify(fr.response),
          ...(startTime != null && { timestamp: startTime }),
        });
      }
    }
  }

  debugLog('PARSE', `Parsed ${messages.length} messages from Gemini session`);
  return messages;
}

/**
 * Map Gemini role names to normalized roles.
 * "model" -> "assistant", "tool" -> "system", others pass through.
 *
 * @param {string} role
 * @returns {'user'|'assistant'|'system'}
 */
function mapGeminiRole(role) {
  if (role === 'model') return 'assistant';
  if (role === 'tool') return 'user';  // Tool responses are user turns (matches Claude API convention)
  if (role === 'user') return 'user';
  return 'system';
}

// ── Claude Session Parser ───────────────────────────────────────────────────

/**
 * Parse a Claude session JSONL file into normalized messages.
 *
 * Claude stores sessions as JSONL (one JSON object per line). Most lines are
 * infrastructure noise (hooks, queue operations, progress). Only conversation
 * content is included:
 *
 * - `type === 'assistant'` with `message.content` blocks -> assistant messages
 * - `type === 'user'` with `userType === 'external'` -> user messages
 * - `type === 'result'` -> optional system summary
 *
 * Everything else is excluded: `queue-operation`, `progress`, `system`,
 * tool_result user messages, and sidechain events.
 *
 * @param {string} filePath - Absolute path to the session JSONL file
 * @returns {SessionMessage[]} Normalized messages
 * @throws {Error} If the file cannot be read
 */
export function parseClaudeSession(filePath) {
  debugLog('PARSE', `Parsing Claude session: ${filePath}`);

  const raw = readFileSync(filePath, 'utf-8');
  const lines = raw.split('\n');

  /** @type {SessionMessage[]} */
  const messages = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let event;
    try {
      event = JSON.parse(trimmed);
    } catch {
      // Skip unparseable lines (partial writes, corruption)
      debugLog('PARSE', 'Skipping unparseable JSONL line');
      continue;
    }

    // ── Assistant messages (Claude's responses) ──────────────────────

    if (event.type === 'assistant' && event.message?.content) {
      const blocks = event.message.content;
      if (!Array.isArray(blocks)) continue;

      for (const block of blocks) {
        // Text content
        if (block.type === 'text' && block.text) {
          messages.push({
            role: 'assistant',
            content: block.text,
          });
        }

        // Tool use (Claude calling a tool)
        if (block.type === 'tool_use') {
          messages.push({
            role: 'assistant',
            content: `Tool call: ${block.name || 'unknown'}`,
            toolName: block.name,
            toolInput: safeStringify(block.input),
          });
        }

        // Skip thinking blocks — they are internal reasoning
      }
      continue;
    }

    // ── External user messages (human input) ─────────────────────────

    if (event.type === 'user' && event.userType === 'external') {
      const content = extractClaudeUserContent(event.message);
      if (content) {
        messages.push({
          role: 'user',
          content,
        });
      }
      continue;
    }

    // ── Result event (session summary) ───────────────────────────────

    if (event.type === 'result') {
      const parts = [];
      if (event.subtype) parts.push(`Status: ${event.subtype}`);
      if (event.cost_usd != null) parts.push(`Cost: $${event.cost_usd}`);
      if (event.duration_ms != null) parts.push(`Duration: ${event.duration_ms}ms`);

      if (parts.length > 0) {
        messages.push({
          role: 'system',
          content: `Session result: ${parts.join(', ')}`,
        });
      }
      continue;
    }

    // All other event types are excluded (queue-operation, progress,
    // system init, tool_result user messages, sidechain events)
  }

  debugLog('PARSE', `Parsed ${messages.length} messages from Claude session`);
  return messages;
}

/**
 * Extract text content from a Claude user message.
 *
 * Claude user messages have `message.content` which can be a string
 * or an array of content blocks. We only want text blocks from
 * external (human) messages — tool_result blocks are excluded.
 *
 * @param {object} message
 * @returns {string|null}
 */
function extractClaudeUserContent(message) {
  if (!message?.content) return null;

  // String content (simple case)
  if (typeof message.content === 'string') {
    return message.content;
  }

  // Array of content blocks
  if (Array.isArray(message.content)) {
    const texts = [];
    for (const block of message.content) {
      if (block.type === 'text' && block.text) {
        texts.push(block.text);
      }
      // Skip tool_result blocks — they are not human input
    }
    return texts.length > 0 ? texts.join('\n') : null;
  }

  return null;
}

// ── Codex Session Parser ────────────────────────────────────────────────────

/**
 * Parse a Codex session JSONL file into normalized messages.
 *
 * Codex stores sessions as plain JSONL at
 * `~/.codex/sessions/YYYY/MM/DD/rollout-<ts>-<uuid>.jsonl`.
 *
 * Top-level event.type routing:
 *   'session_meta'   - Extract session ID from payload.id (UUID)
 *   'response_item'  - Switch on payload.type:
 *     'message' (role='user')      - user message; content[].text (type: input_text)
 *     'message' (role='assistant') - assistant message; content[].text (type: output_text)
 *     'message' (role='developer') - skip (system instructions)
 *     'function_call'              - tool use; { name, arguments, call_id }
 *     'function_call_output'       - tool result; { call_id, output }
 *   'event_msg'      - Skip (infrastructure)
 *   'turn_context'   - Skip (infrastructure)
 *   'reasoning'      - Skip (thinking blocks, may have encrypted_content)
 *   'compacted'      - Skip (context compaction)
 *
 * @param {string} filePath - Absolute path to the session JSONL file
 * @returns {SessionMessage[]} Normalized messages
 * @throws {Error} If the file cannot be read
 */
export function parseCodexSession(filePath) {
  debugLog('PARSE', `Parsing Codex session: ${filePath}`);

  const raw = readFileSync(filePath, 'utf-8');
  const lines = raw.split('\n');

  /** @type {SessionMessage[]} */
  const messages = [];
  /** @type {Map<string, string>} call_id → tool name for labeling tool results */
  const callIdToName = new Map();

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let event;
    try {
      event = JSON.parse(trimmed);
    } catch {
      debugLog('PARSE', 'Skipping unparseable JSONL line');
      continue;
    }

    const eventType = event.type;
    const timestamp = event.timestamp
      ? new Date(event.timestamp).getTime()
      : undefined;

    // Skip infrastructure events
    if (
      eventType === 'session_meta' ||
      eventType === 'event_msg' ||
      eventType === 'turn_context' ||
      eventType === 'reasoning' ||
      eventType === 'compacted'
    ) {
      continue;
    }

    // Only process response_item events
    if (eventType !== 'response_item') continue;

    const payload = event.payload;
    if (!payload) continue;

    const payloadType = payload.type;

    // ── Message subtypes (user, assistant, developer) ──────────────
    if (payloadType === 'message') {
      const role = payload.role;

      // Skip developer role (system instructions, env context)
      if (role === 'developer') continue;

      const mappedRole = role === 'assistant' ? 'assistant' : 'user';
      const content = payload.content;

      if (Array.isArray(content)) {
        for (const block of content) {
          // Text content (input_text for user, output_text for assistant)
          if (
            (block.type === 'input_text' || block.type === 'output_text') &&
            block.text != null
          ) {
            messages.push({
              role: mappedRole,
              content: block.text,
              ...(timestamp != null && { timestamp }),
            });
          }

          // Image content — placeholder
          if (block.type === 'input_image') {
            messages.push({
              role: mappedRole,
              content: '[Image attached]',
              ...(timestamp != null && { timestamp }),
            });
          }
        }
      }
      continue;
    }

    // ── Function call (tool use by the model) ──────────────────────
    if (payloadType === 'function_call') {
      if (payload.call_id && payload.name) {
        callIdToName.set(payload.call_id, payload.name);
      }
      messages.push({
        role: 'assistant',
        content: `Tool call: ${payload.name || 'unknown'}`,
        toolName: payload.name,
        toolInput: payload.arguments || '',
        ...(timestamp != null && { timestamp }),
      });
      continue;
    }

    // ── Function call output (tool result) ─────────────────────────
    if (payloadType === 'function_call_output') {
      const toolName = callIdToName.get(payload.call_id) || payload.call_id || 'unknown';
      messages.push({
        role: 'user',
        content: `Tool result: ${toolName}`,
        toolResult: payload.output || '',
        ...(timestamp != null && { timestamp }),
      });
      continue;
    }

    // Unknown payload type — skip silently
  }

  debugLog('PARSE', `Parsed ${messages.length} messages from Codex session`);
  return messages;
}

// ── Qwen Session Parser ────────────────────────────────────────────────────

/**
 * Parse a Qwen session JSONL file into normalized messages.
 *
 * Qwen stores sessions as JSONL at
 * `~/.qwen/projects/<encoded-cwd>/chats/<uuid>.jsonl`.
 *
 * Event type routing:
 *   type === 'user'      - user message from message.parts[]
 *   type === 'assistant'  - assistant message from message.parts[]
 *     Parts with thought: true       - skip (thinking blocks)
 *     Parts with text (no thought)   - include
 *     Parts with functionCall        - tool use
 *     Parts with functionResponse    - tool result
 *   type === 'system'    - skip (ui_telemetry)
 *
 * Role mapping: 'user' -> 'user', 'model' -> 'assistant'
 *
 * @param {string} filePath - Absolute path to the session JSONL file
 * @returns {SessionMessage[]} Normalized messages
 * @throws {Error} If the file cannot be read
 */
export function parseQwenSession(filePath) {
  debugLog('PARSE', `Parsing Qwen session: ${filePath}`);

  const raw = readFileSync(filePath, 'utf-8');
  const lines = raw.split('\n');

  /** @type {SessionMessage[]} */
  const messages = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let event;
    try {
      event = JSON.parse(trimmed);
    } catch {
      debugLog('PARSE', 'Skipping unparseable JSONL line');
      continue;
    }

    const eventType = event.type;

    // Skip system events (ui_telemetry, etc.)
    if (eventType === 'system') continue;

    // Only process user and assistant events
    if (eventType !== 'user' && eventType !== 'assistant') continue;

    const timestamp = event.timestamp
      ? new Date(event.timestamp).getTime()
      : undefined;

    const msg = event.message;
    if (!msg || !Array.isArray(msg.parts)) continue;

    // Map Qwen roles: 'model' -> 'assistant', 'user' -> 'user'
    const role = msg.role === 'model' ? 'assistant' : msg.role === 'user' ? 'user' : 'system';

    for (const part of msg.parts) {
      // Skip thinking blocks
      if (part.thought === true) continue;

      // Function call (tool invocation by the model)
      if (part.functionCall) {
        const fc = part.functionCall;
        messages.push({
          role,
          content: `Tool call: ${fc.name}`,
          toolName: fc.name,
          toolInput: safeStringify(fc.args),
          ...(timestamp != null && { timestamp }),
        });
        continue;
      }

      // Function response (tool result returned to the model)
      if (part.functionResponse) {
        const fr = part.functionResponse;
        messages.push({
          role,
          content: `Tool result: ${fr.name}`,
          toolName: fr.name,
          toolResult: safeStringify(fr.response),
          ...(timestamp != null && { timestamp }),
        });
        continue;
      }

      // Text content
      if (part.text != null && part.text !== '') {
        messages.push({
          role,
          content: part.text,
          ...(timestamp != null && { timestamp }),
        });
      }
    }
  }

  debugLog('PARSE', `Parsed ${messages.length} messages from Qwen session`);
  return messages;
}

// ── Session Start Time Extraction ───────────────────────────────────────────

/**
 * Extract the session start time from a native session file.
 *
 * Used by session-discovery for time-based matching (Gemini sessions
 * have no nativeSessionId, so we match by closest startTime).
 *
 * @param {string} filePath - Absolute path to the session file
 * @param {'gemini'|'claude'|'codex'|'qwen'} tool - Which CLI tool's format to parse
 * @returns {number|null} Unix ms timestamp, or null if not found
 */
export function getSessionStartTime(filePath, tool) {
  try {
    if (tool === 'gemini') {
      return getGeminiStartTime(filePath);
    }
    if (tool === 'claude') {
      return getClaudeStartTime(filePath);
    }
    if (tool === 'codex') {
      return getCodexStartTime(filePath);
    }
    if (tool === 'qwen') {
      return getQwenStartTime(filePath);
    }
    debugLog('PARSE', `No start time extractor for tool: ${tool}`);
    return null;
  } catch (err) {
    debugLog('PARSE', `Failed to extract start time from ${filePath}`, {
      error: err.message,
    });
    return null;
  }
}

/**
 * Extract start time from a Gemini session JSON file.
 * Reads the top-level `startTime` field.
 *
 * @param {string} filePath
 * @returns {number|null} Unix ms timestamp
 */
function getGeminiStartTime(filePath) {
  const raw = readFileSync(filePath, 'utf-8');
  const session = JSON.parse(raw);

  if (session.startTime) {
    const ts = new Date(session.startTime).getTime();
    return Number.isNaN(ts) ? null : ts;
  }

  return null;
}

/**
 * Extract the native session ID from a Gemini session JSON file.
 * Reads the top-level `sessionId` field (a UUID).
 *
 * @param {string} filePath
 * @returns {string|null} Session UUID, or null if not found
 */
export function getGeminiSessionId(filePath) {
  try {
    const raw = readFileSync(filePath, 'utf-8');
    const session = JSON.parse(raw);
    return session.sessionId || null;
  } catch {
    return null;
  }
}

/**
 * Extract start time from a Claude session JSONL file.
 * Reads the first `system` event's timestamp. Falls back to scanning
 * the first few lines for any event with a timestamp.
 *
 * @param {string} filePath
 * @returns {number|null} Unix ms timestamp
 */
function getClaudeStartTime(filePath) {
  const raw = readFileSync(filePath, 'utf-8');
  const lines = raw.split('\n');

  // Scan first 10 lines for a system init event or timestamp
  const scanLimit = Math.min(lines.length, 10);

  for (let i = 0; i < scanLimit; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;

    let event;
    try {
      event = JSON.parse(trimmed);
    } catch {
      continue;
    }

    // System init event is the primary source
    if (event.type === 'system' && event.subtype === 'init') {
      if (event.timestamp) {
        const ts = new Date(event.timestamp).getTime();
        if (!Number.isNaN(ts)) return ts;
      }
    }

    // Fallback: any event with a timestamp field
    if (event.timestamp) {
      const ts = new Date(event.timestamp).getTime();
      if (!Number.isNaN(ts)) return ts;
    }
  }

  return null;
}

/**
 * Extract start time from a Codex session JSONL file.
 * Looks for the `session_meta` event's timestamp first. Falls back to
 * the first event with any `timestamp` field.
 *
 * @param {string} filePath
 * @returns {number|null} Unix ms timestamp
 */
function getCodexStartTime(filePath) {
  const raw = readFileSync(filePath, 'utf-8');
  const lines = raw.split('\n');

  const scanLimit = Math.min(lines.length, 10);

  for (let i = 0; i < scanLimit; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;

    let event;
    try {
      event = JSON.parse(trimmed);
    } catch {
      continue;
    }

    // session_meta event is the primary source
    if (event.type === 'session_meta' && event.timestamp) {
      const ts = new Date(event.timestamp).getTime();
      if (!Number.isNaN(ts)) return ts;
    }

    // Fallback: any event with a timestamp field
    if (event.timestamp) {
      const ts = new Date(event.timestamp).getTime();
      if (!Number.isNaN(ts)) return ts;
    }
  }

  return null;
}

/**
 * Extract start time from a Qwen session JSONL file.
 * Reads the first event's `timestamp` field. Qwen has timestamps
 * on every event.
 *
 * @param {string} filePath
 * @returns {number|null} Unix ms timestamp
 */
function getQwenStartTime(filePath) {
  const raw = readFileSync(filePath, 'utf-8');
  const lines = raw.split('\n');

  const scanLimit = Math.min(lines.length, 10);

  for (let i = 0; i < scanLimit; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;

    let event;
    try {
      event = JSON.parse(trimmed);
    } catch {
      continue;
    }

    if (event.timestamp) {
      const ts = new Date(event.timestamp).getTime();
      if (!Number.isNaN(ts)) return ts;
    }
  }

  return null;
}

// ── Dispatcher ──────────────────────────────────────────────────────────────

/**
 * Parse a native session file using the appropriate parser for the tool.
 *
 * @param {string} filePath - Absolute path to the session file
 * @param {'gemini'|'claude'|'codex'|'qwen'} tool - Which CLI tool's format to parse
 * @returns {SessionMessage[]} Normalized messages
 * @throws {Error} If the tool is unsupported or the file cannot be parsed
 */
export function parseSession(filePath, tool) {
  if (tool === 'gemini') {
    return parseGeminiSession(filePath);
  }
  if (tool === 'claude') {
    return parseClaudeSession(filePath);
  }
  if (tool === 'codex') {
    return parseCodexSession(filePath);
  }
  if (tool === 'qwen') {
    return parseQwenSession(filePath);
  }
  throw new Error(
    `Unsupported tool for session parsing: '${tool}'. ` +
    `Supported: gemini, claude, codex, qwen. OpenCode deferred to C3.2.`
  );
}

// ── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Safely stringify a value, returning a fallback for circular or
 * non-serializable data.
 *
 * @param {*} value
 * @returns {string}
 */
function safeStringify(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
