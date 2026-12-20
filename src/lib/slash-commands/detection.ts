/**
 * Slash Command Detection
 * Epic A5: Slash Commands - Phase 2
 *
 * Utilities for detecting and parsing slash commands from user input.
 */

/**
 * Parsed command structure.
 */
export interface ParsedCommand {
  /** Command name including slash (e.g., '/clear') */
  name: string
  /** Arguments after the command name */
  args: string[]
}

/**
 * Detect if input contains a slash command.
 *
 * A valid slash command:
 * - Any word starting with '/' followed by at least one character
 * - Can appear anywhere in the text (not just at the start)
 *
 * @param input - User input to check
 * @returns true if input contains a slash command
 */
export function detectSlashCommand(input: string): boolean {
  const trimmed = input.trim()
  if (!trimmed) return false
  // Find any word that starts with / and has at least one char after
  return trimmed.split(/\s+/).some(word => word.startsWith('/') && word.length > 1)
}

/**
 * Parse command name and arguments from input.
 *
 * The command (word starting with /) can appear anywhere in the text.
 * All other words become args (in their original order).
 *
 * Handles:
 * - Quoted arguments (single and double quotes)
 * - Multiple spaces between arguments
 * - Leading/trailing whitespace
 * - Command at any position (e.g., "idea list /brainstorm for Q3")
 *
 * @param input - Command string to parse
 * @returns Parsed command with name and args
 */
export function parseCommand(input: string): ParsedCommand {
  const trimmed = input.trim()

  if (!trimmed) {
    return { name: '', args: [] }
  }

  // Split into tokens, handling quoted strings
  const tokens = tokenize(trimmed)

  if (tokens.length === 0) {
    return { name: '', args: [] }
  }

  // Find the first /command token (can be anywhere)
  const cmdIndex = tokens.findIndex(t => t.startsWith('/') && t.length > 1)
  if (cmdIndex === -1) {
    return { name: tokens[0], args: tokens.slice(1) }
  }

  return {
    name: tokens[cmdIndex],
    args: tokens.filter((_, i) => i !== cmdIndex),
  }
}

/**
 * Tokenize input string, handling quoted arguments.
 *
 * @param input - Input string to tokenize
 * @returns Array of tokens
 */
function tokenize(input: string): string[] {
  const tokens: string[] = []
  let current = ''
  let inQuote: string | null = null

  for (let i = 0; i < input.length; i++) {
    const char = input[i]

    if (inQuote) {
      // Inside a quote
      if (char === inQuote) {
        // End of quoted string
        inQuote = null
      } else {
        current += char
      }
    } else if (char === '"' || char === "'") {
      // Start of quoted string
      inQuote = char
    } else if (char === ' ' || char === '\t') {
      // Whitespace - end current token
      if (current) {
        tokens.push(current)
        current = ''
      }
    } else {
      current += char
    }
  }

  // Push final token
  if (current) {
    tokens.push(current)
  }

  return tokens
}
