/**
 * Slash Command Executor
 * Epic A5: Slash Commands - Phase 2
 *
 * Executes slash commands with local side effects.
 * The PARA skills (/review, /search) and /terminal are handled locally and not
 * sent (`passToSdk: false`); every other command is sent to the sidecar as the
 * message text, rewritten to `/<skillName>` when its registry entry names a
 * different skill.
 */

import { isFrontendHandled, COMMAND_MAP } from './registry';
import { isParaSkill, executeParaSkill, type SkillResult } from './skill-executor';

/**
 * Context provided to command handlers.
 */
export interface CommandContext {
  /** Function to clear local message state */
  clearLocalMessages?: () => void;
  /** Callback for skill execution results (PARA skills) */
  onSkillResult?: (result: SkillResult) => void;
  /** Function to open the terminal overlay */
  openTerminal?: () => void;
  /** Additional context fields can be added as needed */
  [key: string]: unknown;
}

/**
 * Result of executing a command.
 */
export interface CommandResult {
  /** Whether the command was handled locally */
  handled: boolean;
  /** Whether to pass the command to SDK */
  passToSdk: boolean;
  /** Skill result if a PARA skill was executed */
  skillResult?: SkillResult;
  /** If true, frontend side effects should wait for SDK completion */
  requiresConfirmation?: boolean;
  /** Rewritten input for SDK when command name differs from skill name.
   *  e.g. '/continuity save state' → '/create_handoff save state' */
  effectiveInput?: string;
}

/**
 * Execute a slash command.
 *
 * - Frontend-handled commands (like /clear) execute local side effects
 * - PARA skills execute locally and don't pass to SDK
 * - All other commands are passed to SDK
 *
 * @param input - Full command input (e.g., '/clear' or '/refactor src/foo.ts')
 * @param context - Context with handler functions
 * @returns Execution result
 */
export function executeCommand(
  input: string,
  context: CommandContext
): CommandResult {
  const trimmed = input.trim();

  // Extract command name (any /word in text) and args (everything else)
  const parts = trimmed.split(/\s+/);
  const cmdIndex = parts.findIndex(p => p.startsWith('/') && p.length > 1);
  const commandName = cmdIndex >= 0 ? parts[cmdIndex] : (parts[0] || '');
  const args = parts.filter((_, i) => i !== (cmdIndex >= 0 ? cmdIndex : 0));

  // Check if this is a PARA skill command
  if (isParaSkill(commandName)) {
    // Execute skill asynchronously and notify via callback
    executeParaSkill(commandName, args).then((result) => {
      if (context.onSkillResult) {
        context.onSkillResult(result);
      }
    });

    return {
      handled: true,
      passToSdk: false, // Skills handle their own output
    };
  }

  // Check if this is a frontend-handled command
  if (isFrontendHandled(commandName)) {
    if (commandName === '/clear') {
      // Phase 3: Do NOT clear locally — let the streaming machine handle it on completion
      return { handled: true, passToSdk: true, requiresConfirmation: true };
    }
    if (commandName === '/terminal') {
      if (context.openTerminal) context.openTerminal();
      return { handled: true, passToSdk: false };
    }

    return {
      handled: true,
      passToSdk: true,
    };
  }

  // All other commands pass through to SDK without local handling.
  // T1: Rewrite command name when skillName differs from slash command name.
  const def = COMMAND_MAP.get(commandName);
  const effectiveInput = def?.skillName
    ? trimmed.replace(commandName, `/${def.skillName}`)
    : undefined;

  return {
    handled: false,
    passToSdk: true,
    effectiveInput,
  };
}

/**
 * Execute a slash command (async version)
 *
 * Same as executeCommand but waits for skill execution to complete.
 * Use this when you need the skill result synchronously.
 *
 * @param input - Full command input
 * @param context - Context with handler functions
 * @returns Execution result with skill result if applicable
 */
export async function executeCommandAsync(
  input: string,
  context: CommandContext
): Promise<CommandResult> {
  const trimmed = input.trim();

  // Extract command name (any /word in text) and args (everything else)
  const parts = trimmed.split(/\s+/);
  const cmdIndex = parts.findIndex(p => p.startsWith('/') && p.length > 1);
  const commandName = cmdIndex >= 0 ? parts[cmdIndex] : (parts[0] || '');
  const args = parts.filter((_, i) => i !== (cmdIndex >= 0 ? cmdIndex : 0));

  // Check if this is a PARA skill command
  if (isParaSkill(commandName)) {
    const skillResult = await executeParaSkill(commandName, args);

    if (context.onSkillResult) {
      context.onSkillResult(skillResult);
    }

    return {
      handled: true,
      passToSdk: false,
      skillResult,
    };
  }

  // For non-skill commands, delegate to sync version
  return executeCommand(input, context);
}
