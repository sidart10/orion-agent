/**
 * Test Fixtures for CommandAutocomplete
 * Epic A5: Slash Commands - TDD Test Data
 *
 * Provides mock command data for testing autocomplete functionality.
 */

import type { CommandInfo } from '@/components/chat/CommandAutocomplete/types'

// =============================================================================
// Standard Test Commands
// =============================================================================

/**
 * Standard set of mock commands covering all sources.
 * Used for most autocomplete tests.
 */
export const mockCommands: CommandInfo[] = [
  {
    name: '/clear',
    description: 'Clear conversation history',
    source: 'frontend',
  },
  {
    name: '/compact',
    description: 'Summarize conversation and continue',
    source: 'frontend',
  },
  {
    name: '/help',
    description: 'Show available commands and features',
    source: 'frontend',
  },
  {
    name: '/init',
    description: 'Initialize project context',
    source: 'sdk',
  },
  {
    name: '/review',
    description: 'Start a code review workflow',
    source: 'skill',
  },
  {
    name: '/status',
    description: 'Show session and API status',
    source: 'frontend',
  },
]

/**
 * Empty command list for edge case testing.
 */
export const emptyCommands: CommandInfo[] = []

/**
 * Single command for minimal testing.
 */
export const singleCommand: CommandInfo[] = [
  {
    name: '/clear',
    description: 'Clear conversation history',
    source: 'frontend',
  },
]

// =============================================================================
// Specialized Test Sets
// =============================================================================

/**
 * Commands that all start with similar prefixes for filter testing.
 */
export const similarPrefixCommands: CommandInfo[] = [
  { name: '/config', description: 'Show configuration', source: 'frontend' },
  {
    name: '/configure',
    description: 'Configure settings',
    source: 'frontend',
  },
  { name: '/connect', description: 'Connect to service', source: 'sdk' },
  { name: '/context', description: 'Set context', source: 'sdk' },
]

/**
 * Commands for testing fuzzy matching.
 */
export const fuzzyMatchCommands: CommandInfo[] = [
  {
    name: '/compact',
    description: 'Summarize conversation and continue',
    source: 'frontend',
  },
  {
    name: '/config',
    description: 'Show configuration options',
    source: 'frontend',
  },
  { name: '/cost', description: 'Show API cost breakdown', source: 'sdk' },
  { name: '/comment', description: 'Add a comment', source: 'skill' },
]

/**
 * Commands with special characters in names.
 */
export const specialCharCommands: CommandInfo[] = [
  { name: '/my-project', description: 'Switch to my project', source: 'skill' },
  { name: '/run_test', description: 'Run test suite', source: 'sdk' },
  { name: '/api.key', description: 'Show API key info', source: 'frontend' },
]

/**
 * Large command list for scroll/performance testing.
 */
export const manyCommands: CommandInfo[] = Array.from({ length: 20 }, (_, i) => ({
  name: `/command${i + 1}`,
  description: `Description for command ${i + 1}`,
  source: (i % 3 === 0 ? 'frontend' : i % 3 === 1 ? 'sdk' : 'skill') as CommandInfo['source'],
}))

// =============================================================================
// Source-Specific Sets
// =============================================================================

/**
 * Only frontend commands.
 */
export const frontendOnlyCommands: CommandInfo[] = [
  {
    name: '/clear',
    description: 'Clear conversation history',
    source: 'frontend',
  },
  {
    name: '/help',
    description: 'Show available commands',
    source: 'frontend',
  },
]

/**
 * Only SDK commands.
 */
export const sdkOnlyCommands: CommandInfo[] = [
  { name: '/init', description: 'Initialize project context', source: 'sdk' },
  { name: '/model', description: 'Change model', source: 'sdk' },
]

/**
 * Only skill commands.
 */
export const skillOnlyCommands: CommandInfo[] = [
  { name: '/review', description: 'Start code review', source: 'skill' },
  { name: '/deploy', description: 'Deploy application', source: 'skill' },
]

// =============================================================================
// Factory Functions
// =============================================================================

/**
 * Create a command with custom values.
 */
export function createCommand(
  overrides: Partial<CommandInfo> = {}
): CommandInfo {
  return {
    name: '/test',
    description: 'Test command',
    source: 'frontend',
    ...overrides,
  }
}

/**
 * Create multiple commands with a common prefix.
 */
export function createCommandsWithPrefix(
  prefix: string,
  count: number
): CommandInfo[] {
  return Array.from({ length: count }, (_, i) => ({
    name: `/${prefix}${i + 1}`,
    description: `${prefix} command ${i + 1}`,
    source: 'frontend' as const,
  }))
}

// =============================================================================
// Test Data Constants
// =============================================================================

/**
 * Standard test input values.
 */
export const TEST_INPUTS = {
  empty: '',
  slashOnly: '/',
  slashCl: '/cl',
  slashClear: '/clear',
  slashHelp: '/help',
  noSlash: 'hello world',
  leadingSpace: ' /clear',
  uppercase: '/CLEAR',
  mixedCase: '/ClEaR',
  noMatch: '/xyz123',
  partialFuzzy: '/cmp', // Could fuzzy match /compact
  withArgs: '/clear all',
  specialChars: '/my-cmd',
}

/**
 * Gold color values from design system.
 */
export const GOLD_COLORS = {
  accent: '#D4AF37',
  background8: 'rgba(212, 175, 55, 0.08)',
  background5: 'rgba(212, 175, 55, 0.05)',
  matchHighlight: 'rgba(212, 175, 55, 0.2)',
}

/**
 * Source badge colors.
 */
export const SOURCE_BADGE_COLORS = {
  frontend: { bg: '#F3F4F6', text: '#6B7280' }, // Gray
  sdk: { bg: '#DBEAFE', text: '#3B82F6' }, // Blue
  skill: { bg: '#D1FAE5', text: '#059669' }, // Green
}
