#!/usr/bin/env node
/**
 * Inbox Confirmer Hook — PostToolUse (Edit|Write)
 *
 * When a file is written to ~/Orion/Inbox/, confirms the capture
 * using the para-item-captured reminder template.
 */
import { basename, join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { loadReminderTemplate, interpolate } from '../prompts/loader.mjs';
import { getOrionHome, normalizePath } from '../lib/paths.mjs';

const __dirname_hook = dirname(fileURLToPath(import.meta.url));
const PROMPTS_DIR = join(__dirname_hook, '..', '..', '..', 'prompts');
const ORION_DIR = getOrionHome();
const INBOX_DIR = ORION_DIR ? join(ORION_DIR, 'Inbox') : null;

let input = '';
process.stdin.setEncoding('utf-8');
process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', () => {
  try {
    const data = JSON.parse(input);
    const toolInput = data.tool_input || {};
    const filePath = toolInput.file_path || toolInput.path || '';

    if (!INBOX_DIR || !filePath) {
      process.stdout.write('{}');
      return;
    }

    const resolvedPath = filePath.startsWith('~')
      ? join(homedir(), filePath.slice(1))
      : filePath;

    const normalizedResolved = normalizePath(resolvedPath);
    const normalizedInbox = normalizePath(INBOX_DIR);
    if (!normalizedResolved.startsWith(normalizedInbox + '/')) {
      process.stdout.write('{}');
      return;
    }

    const fileName = basename(resolvedPath);
    const itemTitle = fileName.replace(/\.\w+$/, '').replace(/[-_]/g, ' ');
    const template = loadReminderTemplate(PROMPTS_DIR, 'para-item-captured');

    if (template?.body) {
      const rendered = interpolate(template.body, { ITEM_TITLE: itemTitle, DESTINATION: 'Inbox' });
      process.stdout.write(JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PostToolUse',
          additionalContext: rendered,
        },
      }));
    } else {
      process.stdout.write('{}');
    }
  } catch {
    process.stdout.write('{}');
  }
});
