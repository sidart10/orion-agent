/**
 * PARA Skill Executor
 * Epic B1: PARA Filesystem - Phase 4
 *
 * Maps PARA slash commands to their skill functions.
 * Executes skills and returns structured results for display.
 */

import { generateReview } from '@/lib/para/skills/para-review';
import { paraSearch } from '@/lib/ipc/para';

// =============================================================================
// Types
// =============================================================================

/**
 * Result of executing a PARA skill
 */
export interface SkillResult {
  /** Whether the skill executed successfully */
  success: boolean;
  /** Output message to display (on success) */
  output?: string;
  /** Error message (on failure) */
  error?: string;
}

/**
 * Valid review cycle types
 */
type ReviewCycle = 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'annual';

const VALID_REVIEW_CYCLES: ReviewCycle[] = ['daily', 'weekly', 'monthly', 'quarterly', 'annual'];

// =============================================================================
// PARA Skills
// =============================================================================

export const PARA_SKILLS = [
  '/review',
  '/search',
] as const;

export type ParaSkillCommand = (typeof PARA_SKILLS)[number];

/**
 * Check if a command is a PARA skill
 */
export function isParaSkill(command: string): command is ParaSkillCommand {
  return PARA_SKILLS.includes(command as ParaSkillCommand);
}

// =============================================================================
// Skill Executor
// =============================================================================

/**
 * Execute a PARA skill command
 *
 * @param command - The skill command (e.g., '/review')
 * @param args - Arguments passed to the command
 * @returns Skill execution result
 */
export async function executeParaSkill(
  command: string,
  args: string[]
): Promise<SkillResult> {
  try {
    switch (command) {
      case '/review': {
        const cycle = (args[0] || 'daily') as ReviewCycle;
        if (!VALID_REVIEW_CYCLES.includes(cycle)) {
          return {
            success: false,
            error: `Usage: /review [daily|weekly|monthly|quarterly|annual]\n\nInvalid cycle: "${args[0]}". Valid options: ${VALID_REVIEW_CYCLES.join(', ')}`,
          };
        }
        const review = await generateReview(cycle);
        return {
          success: true,
          output: review.markdown,
        };
      }

      case '/search': {
        const query = args.join(' ');
        if (!query) {
          return {
            success: false,
            error: 'Usage: /search <query>\n\nSearch syntax:\n- Simple: /search meeting notes\n- Phrase: /search "weekly review"\n- Boolean: /search marketing AND campaign\n- Exclude: /search marketing NOT social',
          };
        }
        const results = await paraSearch(query);
        if (results.length === 0) {
          return {
            success: true,
            output: `No results found for "${query}".`,
          };
        }
        const output = results
          .map((r) => `- [${r.entityType}] **${r.name}**: ${r.snippet}`)
          .join('\n');
        return {
          success: true,
          output: `Found ${results.length} result${results.length === 1 ? '' : 's'}:\n\n${output}`,
        };
      }

      default:
        return {
          success: false,
          error: `Unknown PARA skill: ${command}`,
        };
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return {
      success: false,
      error: `Skill execution failed: ${message}`,
    };
  }
}
