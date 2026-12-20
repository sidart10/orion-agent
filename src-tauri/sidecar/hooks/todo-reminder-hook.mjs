#!/usr/bin/env node
/**
 * Todo Reminder Hook
 *
 * Handles two hook events:
 *
 * 1. Notification (periodic) — Nudges Claude to use TodoWrite if it hasn't
 *    been used recently and the conversation has enough tool calls to suggest
 *    multi-step work is happening.
 *
 * 2. PostToolUse:TodoWrite — After a TodoWrite call, injects the current
 *    todo list back as a system reminder so Claude can reference it.
 *
 * Input (stdin): JSON with hook context
 *   - For Notification: { type: "notification", ... }
 *   - For PostToolUse: { tool_name, tool_input, ... }
 *
 * Output (stdout): JSON with optional systemMessage
 */

import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { loadReminderTemplate, interpolate } from '../prompts/loader.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectDir = process.env.CLAUDE_PROJECT_DIR || join(__dirname, '..', '..', '..');
const PROMPTS_DIR = join(projectDir, 'prompts');

// Read stdin
let inputData = '';
process.stdin.setEncoding('utf-8');
for await (const chunk of process.stdin) {
  inputData += chunk;
}

let input;
try {
  input = JSON.parse(inputData);
} catch {
  // Invalid input — exit silently
  console.log(JSON.stringify({}));
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Determine which hook event this is based on input shape
// ---------------------------------------------------------------------------

const toolName = input.tool_name || input.toolName || '';
const isPostToolUse = toolName.toLowerCase() === 'todowrite';

if (isPostToolUse) {
  // -----------------------------------------------------------------------
  // PostToolUse:TodoWrite — inject updated todo list as system context
  // -----------------------------------------------------------------------
  const toolInput = input.tool_input || input.toolInput || {};
  const todos = toolInput.todos || [];

  if (todos.length === 0) {
    // All todos cleared
    const template = loadReminderTemplate(PROMPTS_DIR, 'tool-todo-list-empty');
    const body = template?.body || null;
    console.log(JSON.stringify({ systemMessage: body || 'All tasks complete.' }));
  } else {
    // Format todo list for injection
    const formatted = todos.map((t, i) => {
      const status = t.status || 'pending';
      const content = t.content || t.text || '(unnamed)';
      return `${i + 1}. [${status}] ${content}`;
    }).join('\n');

    const template = loadReminderTemplate(PROMPTS_DIR, 'tool-todo-list-changed');
    let body;
    if (template?.body) {
      body = interpolate(template.body, { TODO_JSON: formatted });
    } else {
      body = `Todos have been modified successfully. Ensure that you continue to use the todo list to track your progress.\n\n${formatted}`;
    }
    console.log(JSON.stringify({ systemMessage: body }));
  }
} else {
  // -----------------------------------------------------------------------
  // Notification — nudge to use TodoWrite if appropriate
  // -----------------------------------------------------------------------

  // The Notification hook fires periodically. We check if the conversation
  // context suggests multi-step work without todo tracking.
  //
  // Heuristic: If we've seen 5+ tool calls in this conversation but no
  // TodoWrite calls, suggest using it. The SDK doesn't give us conversation
  // history in the hook input, so we use a simple counter via env var.

  const template = loadReminderTemplate(PROMPTS_DIR, 'tool-todowrite-reminder');
  const body = template?.body || null;

  if (body) {
    console.log(JSON.stringify({ systemMessage: body }));
  } else {
    console.log(JSON.stringify({}));
  }
}

