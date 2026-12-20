/**
 * Session context for the para-context-hook.
 *
 * Provides session type, project name, and message number
 * as a rendered reminder template string.
 */

import { renderReminder } from './rendering.mjs';

/**
 * Build a session context string from hook input.
 *
 * @param {object} input - Hook input with sessionType, projectName, messageNumber
 * @returns {string}
 */
export function getSessionContext(input) {
  const sessionType = input.sessionType || 'ad-hoc';
  const projectContext = input.projectName ? ` (${input.projectName})` : '';
  const msgNumber = input.messageNumber || '?';

  const rendered = renderReminder('awareness-session-context', {
    SESSION_TYPE: sessionType,
    PROJECT_CONTEXT: projectContext,
    MSG_NUMBER: String(msgNumber),
  });
  return rendered || `Session: ${sessionType}${projectContext}. Message #${msgNumber}.`;
}
