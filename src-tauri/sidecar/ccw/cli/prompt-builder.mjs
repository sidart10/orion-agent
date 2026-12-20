/**
 * CLI Prompt Builder
 *
 * Prompt concatenation + multi-turn formatting helpers.
 * Ported from CCW cli-prompt-builder.ts to plain ESM JavaScript.
 *
 * Supports 3 output formats: plain text, YAML, JSON.
 * Uses flattenOutputUnits from output-converter.mjs for structured IR extraction.
 *
 * @module ccw/cli/prompt-builder
 */

import { flattenOutputUnits } from './output-converter.mjs';

// ── extractCleanOutput ──────────────────────────────────────────────

/**
 * Extract clean AI output content from a ConversationTurn.
 * Prioritizes structured IR data, falls back to raw stdout.
 *
 * This function performs noise filtering to extract only meaningful content
 * for use in prompt context, excluding progress updates, metadata, and system events.
 *
 * @param {Object} turn - Conversation turn containing output
 * @param {Object} turn.output - Output data
 * @param {Array}  [turn.output.structured] - Structured CliOutputUnit[] IR
 * @param {string} [turn.output.stdout_full] - Full (non-truncated) stdout
 * @param {string} [turn.output.stdout] - Truncated stdout
 * @param {Object} [options] - Extraction options
 * @param {boolean} [options.includeThoughts] - Whether to include AI reasoning/thinking (default: false)
 * @returns {string} Clean output string suitable for prompt context
 */
export function extractCleanOutput(turn, options) {
  // Priority 1: Use structured IR if available (clean, noise-filtered)
  if (turn.output?.structured && turn.output.structured.length > 0) {
    /** @type {string[]} */
    const includeTypes = ['stdout', 'code', 'file_diff'];

    // Optionally include thought processes
    if (options?.includeThoughts) {
      includeTypes.push('thought');
    }

    return flattenOutputUnits(turn.output.structured, {
      includeTypes,
      excludeTypes: ['progress', 'metadata', 'system'],
    });
  }

  // Priority 2: Use full output if available
  if (turn.output?.stdout_full) {
    return turn.output.stdout_full;
  }

  // Priority 3: Fall back to truncated stdout
  return turn.output?.stdout || '[No output]';
}

// ── mergeConversations ──────────────────────────────────────────────

/**
 * Merge multiple conversations into a unified context.
 * Returns merged turns sorted by timestamp with source tracking.
 *
 * @param {Object[]} conversations - Array of ConversationRecord objects
 * @returns {{ mergedTurns: Object[], sourceConversations: Object[], totalDuration: number }}
 */
export function mergeConversations(conversations) {
  /** @type {Object[]} */
  const mergedTurns = [];

  // Collect all turns with source tracking
  for (const conv of conversations) {
    for (const turn of conv.turns) {
      mergedTurns.push({
        ...turn,
        source_id: conv.id,
      });
    }
  }

  // Sort by timestamp
  mergedTurns.sort(
    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
  );

  // Re-number turns
  mergedTurns.forEach((turn, idx) => {
    turn.turn = idx + 1;
  });

  // Calculate total duration
  const totalDuration = mergedTurns.reduce((sum, t) => sum + t.duration_ms, 0);

  return {
    mergedTurns,
    sourceConversations: conversations,
    totalDuration,
  };
}

// ── buildMergedPrompt ───────────────────────────────────────────────

/**
 * Build prompt from merged conversations.
 *
 * @param {{ mergedTurns: Object[], sourceConversations: Object[], totalDuration: number }} mergeResult
 * @param {string} newPrompt - The new prompt/request to append
 * @param {'plain'|'yaml'|'json'} [format='plain'] - Output format
 * @returns {string}
 */
export function buildMergedPrompt(mergeResult, newPrompt, format = 'plain') {
  const concatenator = createPromptConcatenator({ format });

  // Set metadata for merged conversations
  concatenator.setMetadata(
    'merged_sources',
    mergeResult.sourceConversations.map((c) => c.id).join(', ')
  );

  // Add all merged turns with source tracking
  for (const turn of mergeResult.mergedTurns) {
    concatenator.addFromConversationTurn(turn, turn.source_id);
  }

  return concatenator.build(newPrompt);
}

// ── PromptConcatenator ──────────────────────────────────────────────

/**
 * Dedicated class for building multi-turn prompts.
 * Supports multiple output formats: plain text, YAML, JSON.
 */
export class PromptConcatenator {
  /**
   * @param {Object} [options]
   * @param {'plain'|'yaml'|'json'} [options.format='plain'] - Output format
   * @param {boolean} [options.includeMetadata=true] - Include metadata section
   * @param {boolean} [options.includeTurnMarkers=true] - Include turn markers
   * @param {number} [options.maxOutputLength=8192] - Truncate assistant output beyond this
   */
  constructor(options = {}) {
    /** @type {Object[]} */
    this._turns = [];

    /** @type {Object} */
    this._options = {
      format: options.format || 'plain',
      includeMetadata: options.includeMetadata ?? true,
      includeTurnMarkers: options.includeTurnMarkers ?? true,
      maxOutputLength: options.maxOutputLength || 8192,
    };

    /** @type {Record<string, unknown>} */
    this._metadata = {};
  }

  /**
   * Set metadata for the conversation.
   *
   * @param {string} key
   * @param {*} value
   * @returns {this}
   */
  setMetadata(key, value) {
    this._metadata[key] = value;
    return this;
  }

  /**
   * Add a user turn.
   *
   * @param {string} content
   * @param {Object} [options]
   * @param {number} [options.turn]
   * @param {string} [options.timestamp]
   * @param {string} [options.source_id]
   * @returns {this}
   */
  addUserTurn(content, options = {}) {
    this._turns.push({
      turn: this._turns.length + 1,
      role: 'user',
      content,
      ...options,
    });
    return this;
  }

  /**
   * Add an assistant turn. Content is truncated if it exceeds maxOutputLength.
   *
   * @param {string} content
   * @param {Object} [options]
   * @param {number} [options.turn]
   * @param {string} [options.timestamp]
   * @param {string} [options.status]
   * @param {number} [options.duration_ms]
   * @param {string} [options.source_id]
   * @returns {this}
   */
  addAssistantTurn(content, options = {}) {
    // Truncate output if needed
    const maxLen = this._options.maxOutputLength;
    const truncatedContent =
      content.length > maxLen
        ? content.substring(0, maxLen) + '\n... [truncated]'
        : content;

    this._turns.push({
      turn: this._turns.length + 1,
      role: 'assistant',
      content: truncatedContent,
      ...options,
    });
    return this;
  }

  /**
   * Add a conversation turn from a ConversationTurn object.
   * Creates both user and assistant turns using extractCleanOutput.
   *
   * @param {Object} turn - ConversationTurn
   * @param {string} [sourceId] - Source conversation ID for merged prompts
   * @returns {this}
   */
  addFromConversationTurn(turn, sourceId) {
    this.addUserTurn(turn.prompt, {
      turn: turn.turn * 2 - 1,
      timestamp: turn.timestamp,
      source_id: sourceId,
    });

    // Use extractCleanOutput to get noise-filtered content
    const cleanOutput = extractCleanOutput(turn);

    this.addAssistantTurn(cleanOutput, {
      turn: turn.turn * 2,
      timestamp: turn.timestamp,
      status: turn.status,
      duration_ms: turn.duration_ms,
      source_id: sourceId,
    });
    return this;
  }

  /**
   * Load turns from an existing conversation record.
   *
   * @param {Object} conversation - ConversationRecord
   * @returns {this}
   */
  loadConversation(conversation) {
    for (const turn of conversation.turns) {
      this.addFromConversationTurn(turn);
    }
    return this;
  }

  /**
   * Build the final prompt string.
   * Dispatches to the format-specific builder.
   *
   * @param {string} newPrompt - The new prompt/request to append
   * @returns {string}
   */
  build(newPrompt) {
    switch (this._options.format) {
      case 'yaml':
        return this._buildYaml(newPrompt);
      case 'json':
        return this._buildJson(newPrompt);
      case 'plain':
      default:
        return this._buildPlainText(newPrompt);
    }
  }

  /**
   * Reset the concatenator for reuse.
   *
   * @returns {this}
   */
  reset() {
    this._turns = [];
    this._metadata = {};
    return this;
  }

  // ── Private: Plain Text Format ──────────────────────────────────

  /**
   * Build the final prompt in plain text format.
   *
   * @param {string} newPrompt
   * @returns {string}
   * @private
   */
  _buildPlainText(newPrompt) {
    const parts = [];

    // Metadata section
    if (this._options.includeMetadata && Object.keys(this._metadata).length > 0) {
      parts.push('=== CONTEXT ===');
      for (const [key, value] of Object.entries(this._metadata)) {
        parts.push(`${key}: ${String(value)}`);
      }
      parts.push('');
    }

    // Conversation history
    if (this._turns.length > 0) {
      parts.push('=== CONVERSATION HISTORY ===');
      parts.push('');

      let currentTurn = 0;
      for (let i = 0; i < this._turns.length; i += 2) {
        currentTurn++;
        const userTurn = this._turns[i];
        const assistantTurn = this._turns[i + 1];

        if (this._options.includeTurnMarkers) {
          const sourceMarker = userTurn.source_id ? ` [${userTurn.source_id}]` : '';
          parts.push(`--- Turn ${currentTurn}${sourceMarker} ---`);
        }

        parts.push('USER:');
        parts.push(userTurn.content);
        parts.push('');

        if (assistantTurn) {
          parts.push('ASSISTANT:');
          parts.push(assistantTurn.content);
          parts.push('');
        }
      }
    }

    // New request
    parts.push('=== NEW REQUEST ===');
    parts.push('');
    parts.push(newPrompt);

    return parts.join('\n');
  }

  // ── Private: YAML Format ────────────────────────────────────────

  /**
   * Build the final prompt in YAML format.
   *
   * @param {string} newPrompt
   * @returns {string}
   * @private
   */
  _buildYaml(newPrompt) {
    const yamlLines = [];

    // Metadata
    if (this._options.includeMetadata && Object.keys(this._metadata).length > 0) {
      yamlLines.push('context:');
      for (const [key, value] of Object.entries(this._metadata)) {
        yamlLines.push(`  ${key}: ${this._yamlValue(value)}`);
      }
      yamlLines.push('');
    }

    // Conversation history
    if (this._turns.length > 0) {
      yamlLines.push('conversation:');

      let currentTurn = 0;
      for (let i = 0; i < this._turns.length; i += 2) {
        currentTurn++;
        const userTurn = this._turns[i];
        const assistantTurn = this._turns[i + 1];

        yamlLines.push(`  - turn: ${currentTurn}`);
        if (userTurn.source_id) {
          yamlLines.push(`    source: ${userTurn.source_id}`);
        }
        if (userTurn.timestamp) {
          yamlLines.push(`    timestamp: ${userTurn.timestamp}`);
        }

        // User message — block scalar
        yamlLines.push('    user: |');
        const userLines = userTurn.content.split('\n');
        for (const line of userLines) {
          yamlLines.push(`      ${line}`);
        }

        // Assistant message
        if (assistantTurn) {
          if (assistantTurn.status) {
            yamlLines.push(`    status: ${assistantTurn.status}`);
          }
          if (assistantTurn.duration_ms) {
            yamlLines.push(`    duration_ms: ${assistantTurn.duration_ms}`);
          }
          yamlLines.push('    assistant: |');
          const assistantLines = assistantTurn.content.split('\n');
          for (const line of assistantLines) {
            yamlLines.push(`      ${line}`);
          }
        }
        yamlLines.push('');
      }
    }

    // New request — block scalar
    yamlLines.push('new_request: |');
    const requestLines = newPrompt.split('\n');
    for (const line of requestLines) {
      yamlLines.push(`  ${line}`);
    }

    return yamlLines.join('\n');
  }

  /**
   * Helper to format a value for YAML output.
   *
   * @param {*} value
   * @returns {string}
   * @private
   */
  _yamlValue(value) {
    if (typeof value === 'string') {
      // Quote strings that might be interpreted as other YAML types
      if (/[:\[\]{}#&*!|>'"@`]/.test(value) || value === '') {
        return `"${value.replace(/"/g, '\\"')}"`;
      }
      return value;
    }
    if (typeof value === 'number' || typeof value === 'boolean') {
      return String(value);
    }
    if (value === null || value === undefined) {
      return 'null';
    }
    return JSON.stringify(value);
  }

  // ── Private: JSON Format ────────────────────────────────────────

  /**
   * Build the final prompt in JSON format.
   *
   * @param {string} newPrompt
   * @returns {string}
   * @private
   */
  _buildJson(newPrompt) {
    /** @type {Record<string, unknown>} */
    const data = {};

    // Metadata
    if (this._options.includeMetadata && Object.keys(this._metadata).length > 0) {
      data.context = this._metadata;
    }

    // Conversation history
    if (this._turns.length > 0) {
      const conversation = [];

      for (let i = 0; i < this._turns.length; i += 2) {
        const userTurn = this._turns[i];
        const assistantTurn = this._turns[i + 1];

        const turnData = {
          turn: Math.ceil((i + 1) / 2),
          user: userTurn.content,
        };

        if (userTurn.source_id) turnData.source = userTurn.source_id;
        if (userTurn.timestamp) turnData.timestamp = userTurn.timestamp;
        if (assistantTurn) {
          turnData.assistant = assistantTurn.content;
          if (assistantTurn.status) turnData.status = assistantTurn.status;
          if (assistantTurn.duration_ms) turnData.duration_ms = assistantTurn.duration_ms;
        }

        conversation.push(turnData);
      }

      data.conversation = conversation;
    }

    data.new_request = newPrompt;

    return JSON.stringify(data, null, 2);
  }
}

// ── Factory & Convenience Helpers ───────────────────────────────────

/**
 * Create a prompt concatenator with specified options.
 *
 * @param {Object} [options]
 * @param {'plain'|'yaml'|'json'} [options.format='plain']
 * @param {boolean} [options.includeMetadata]
 * @param {boolean} [options.includeTurnMarkers]
 * @param {number} [options.maxOutputLength]
 * @returns {PromptConcatenator}
 */
export function createPromptConcatenator(options) {
  return new PromptConcatenator(options);
}

/**
 * Quick helper to build a multi-turn prompt in any format.
 *
 * @param {Object} conversation - ConversationRecord
 * @param {string} newPrompt - The new prompt/request
 * @param {'plain'|'yaml'|'json'} [format='plain'] - Output format
 * @returns {string}
 */
export function buildPrompt(conversation, newPrompt, format = 'plain') {
  return createPromptConcatenator({ format })
    .loadConversation(conversation)
    .build(newPrompt);
}

/**
 * Build multi-turn prompt with full conversation history.
 * Uses the PromptConcatenator with plain text format by default.
 *
 * @param {Object} conversation - ConversationRecord
 * @param {string} newPrompt - The new prompt/request
 * @param {'plain'|'yaml'|'json'} [format='plain'] - Output format
 * @returns {string}
 */
export function buildMultiTurnPrompt(conversation, newPrompt, format = 'plain') {
  return buildPrompt(conversation, newPrompt, format);
}
