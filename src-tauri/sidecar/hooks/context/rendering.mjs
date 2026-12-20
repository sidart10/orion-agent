/**
 * Template rendering for the para-context-hook.
 *
 * Loads system-reminder templates from the prompts directory and
 * interpolates variables. Used by datetime, session-context,
 * para-snapshot, and reminders modules.
 */

import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { loadReminderTemplate, interpolate } from '../../prompts/loader.mjs';

const __filename_hook = fileURLToPath(import.meta.url);
const __dirname_hook = dirname(__filename_hook);

export const PROMPTS_DIR = process.env.CLAUDE_PROJECT_DIR
  ? join(process.env.CLAUDE_PROJECT_DIR, 'prompts')
  : join(__dirname_hook, '..', '..', '..', '..', 'prompts');

/**
 * Load a reminder template by name and interpolate variables.
 * Returns the rendered string, or null if the template is missing.
 *
 * @param {string} templateName - Template name (without .md extension)
 * @param {Record<string, string>} vars - Key-value map for interpolation
 * @returns {string|null}
 */
export function renderReminder(templateName, vars) {
  const template = loadReminderTemplate(PROMPTS_DIR, templateName);
  if (template && template.body) {
    return interpolate(template.body, vars);
  }
  return null;
}
