/**
 * Mock Utilities for Question Tests
 *
 * Provides factory functions for creating mock options.
 */

import type {
  QuestionOption,
} from '@/components/chat/activity-types'

/**
 * Create a single mock option with optional overrides
 */
export function createMockOption(
  overrides: Partial<QuestionOption> = {}
): QuestionOption {
  return {
    value: 'opt_1',
    label: 'Option 1',
    ...overrides,
  }
}

/**
 * Create a standard set of mock options
 */
export function createMockOptions(): QuestionOption[] {
  return [
    {
      value: 'project',
      label: 'Project/Initiative',
      description: 'A specific project or initiative',
    },
    {
      value: 'product',
      label: 'Product/Feature',
      description: 'A product or feature name',
    },
    {
      value: 'team',
      label: 'Team/Partnership',
      description: 'A team or partnership name',
    },
    {
      value: 'program',
      label: 'Program/Process',
      description: 'A program or process name',
    },
  ]
}
