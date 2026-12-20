/**
 * Note Zod Schema
 * Story 4.9b: Create Notes Directory and Schema
 *
 * Zod schemas for validating Note metadata and index files.
 * Notes are atomic pieces of captured knowledge, research, or reference.
 *
 * @example
 * ```yaml
 * id: note_research123
 * title: "API Rate Limiting Best Practices"
 * content: |
 *   # API Rate Limiting
 *   Key strategies:
 *   - Token bucket algorithm
 *   - Sliding window counters
 * summary: "Research on API rate limiting strategies"
 * source: "blog article"
 * source_url: "https://example.com/rate-limiting"
 * tags:
 *   - api
 *   - architecture
 * related_to:
 *   - proj_backend456
 * created_at: "2026-01-20T14:00:00Z"
 * updated_at: "2026-01-27T10:00:00Z"
 * ```
 */

import { z } from 'zod';

// =============================================================================
// Note Meta Schema
// =============================================================================

/**
 * Schema for note metadata (YAML frontmatter or standalone)
 *
 * Notes are atomic pieces of captured knowledge that can be:
 * - Research findings
 * - Meeting notes
 * - Reference material
 * - Personal reflections
 *
 * @example
 * ```yaml
 * id: note_research123
 * title: "API Rate Limiting Best Practices"
 * content: "# API Rate Limiting\n..."
 * summary: "Research on API rate limiting strategies"
 * source: "blog article"
 * source_url: "https://example.com/rate-limiting"
 * tags:
 *   - api
 *   - architecture
 * related_to:
 *   - proj_backend456
 * created_at: "2026-01-20T14:00:00Z"
 * updated_at: "2026-01-27T10:00:00Z"
 * ```
 */
export const NoteMetaSchema = z.object({
  /** Note ID - must start with 'note_' */
  id: z.string().startsWith('note_').min(6),

  /** Note title */
  title: z.string().min(1),

  /** Optional markdown content */
  content: z.string().optional(),

  /** Optional summary for previews */
  summary: z.string().optional(),

  /** Optional source description (e.g., "blog article", "meeting notes") */
  source: z.string().optional(),

  /** Optional source URL (must be valid URL format) */
  source_url: z.string().url().optional(),

  /** Optional tags array */
  tags: z.array(z.string()).optional(),

  /**
   * Optional related entity references
   * Accepts IDs starting with proj_, area_, or cont_
   */
  related_to: z
    .array(
      z.string().regex(/^(proj_|area_|cont_)/, {
        message: 'Related entity ID must start with proj_, area_, or cont_',
      })
    )
    .optional(),

  /** Creation timestamp (ISO 8601 with offset) */
  created_at: z.string().datetime({ offset: true }),

  /** Optional last update timestamp (ISO 8601 with offset) */
  updated_at: z.string().datetime({ offset: true }).optional(),
});

/** TypeScript type for note metadata */
export type NoteMeta = z.infer<typeof NoteMetaSchema>;

// =============================================================================
// Note Index Schema
// =============================================================================

/**
 * Schema for note index file
 *
 * Located at ~/Orion/Notes/_index.yaml
 *
 * @example
 * ```yaml
 * version: 1
 * updated_at: "2026-01-27T00:00:00Z"
 * notes:
 *   - id: note_research123
 *     title: "API Rate Limiting Best Practices"
 *     created_at: "2026-01-20T14:00:00Z"
 * ```
 */
export const NoteIndexSchema = z.object({
  /** Index version (must be positive integer) */
  version: z.number().int().positive(),

  /** Last update timestamp (ISO 8601 with offset) */
  updated_at: z.string().datetime({ offset: true }),

  /** Array of note metadata */
  notes: z.array(NoteMetaSchema),
});

/** TypeScript type for note index */
export type NoteIndex = z.infer<typeof NoteIndexSchema>;
