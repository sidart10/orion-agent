#!/usr/bin/env node
/**
 * Morning Trigger Hook — UserPromptSubmit
 *
 * Detects first message of the day and suggests /brief.
 * Uses a marker file at ~/Orion/.orion/last-session-date to track.
 * Fires only once per day.
 *
 * Target latency: <5ms (one file read + one file write)
 *
 * Input: { hook_event_name, prompt, session_id }
 * Output: { hookSpecificOutput: { hookEventName, additionalContext } }
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { getOrionHome } from '../lib/paths.mjs';

const ORION_DIR = getOrionHome();
const DOT_ORION = join(ORION_DIR, '.orion');
const MARKER_FILE = join(DOT_ORION, 'last-session-date');

let input = '';
process.stdin.setEncoding('utf-8');
process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', () => {
  try {
    // Skip if ~/Orion/ doesn't exist
    if (!existsSync(ORION_DIR)) {
      process.stdout.write(JSON.stringify({}));
      return;
    }

    // Use local date, not UTC — avoids skipping days for users in negative UTC offsets
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

    // Check marker file
    let lastDate = '';
    try {
      lastDate = readFileSync(MARKER_FILE, 'utf-8').trim();
    } catch {
      // No marker — first run
    }

    if (lastDate === today) {
      // Already fired today
      process.stdout.write(JSON.stringify({}));
      return;
    }

    // First message of the day — update marker and suggest /brief
    try {
      if (!existsSync(DOT_ORION)) {
        mkdirSync(DOT_ORION, { recursive: true });
      }
      writeFileSync(MARKER_FILE, today);
    } catch {
      // Write failed — don't block the hook
    }

    const result = {
      hookSpecificOutput: {
        hookEventName: 'UserPromptSubmit',
        additionalContext:
          'This is the first message of the day. ' +
          'Do not interrupt unrelated requests with a task recap. ' +
          'If the user asks for planning or a briefing, use canonical DB-backed views: ' +
          'orion para list-tasks --today --json for today\'s tasks, ' +
          'orion para list-tasks --json filtered by local due date and actionable statuses for overdue tasks, ' +
          'and orion para list-inbox --processed false --json for unprocessed inbox items. ' +
          'Do not use legacy task statuses such as registered, and do not infer counts from raw Inbox files.',
      },
    };
    process.stdout.write(JSON.stringify(result));
  } catch {
    process.stdout.write(JSON.stringify({}));
  }
});
