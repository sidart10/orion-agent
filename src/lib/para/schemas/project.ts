/**
 * Project Zod Schema
 * Story 4.1c: Initialize PARA Database Schema + Zod Schemas
 *
 * Zod schemas for validating Project metadata and index files.
 * Used for type-safe YAML frontmatter parsing and index validation.
 */

import { z } from 'zod';

// =============================================================================
// Shared Date Schema
// =============================================================================

/**
 * Flexible date schema that accepts both full ISO 8601 and date-only strings.
 * Real _meta.yaml files use "2026-02-08" (date-only) but the original schema
 * required full ISO like "2026-02-08T00:00:00Z". This union handles both.
 */
const flexibleDateSchema = z.union([
  z.string().datetime({ offset: true }),       // Full ISO: "2026-02-08T00:00:00Z"
  z.string().regex(/^\d{4}-\d{2}-\d{2}$/),    // Date-only: "2026-02-08"
]);

// =============================================================================
// Stakeholder Schema
// =============================================================================

/**
 * Schema for project stakeholders
 *
 * Stakeholders are people involved in the project with defined roles.
 */
export const StakeholderSchema = z.object({
  /** Stakeholder name */
  name: z.string().min(1),

  /** Role in the project */
  role: z.string().min(1),

  /** Optional contact information */
  contact: z.string().optional(),
});

/** TypeScript type for stakeholder */
export type Stakeholder = z.infer<typeof StakeholderSchema>;

// =============================================================================
// Project Meta Schema
// =============================================================================

/**
 * Schema for project metadata (YAML frontmatter)
 *
 * Located in project directory as _meta.yaml or index.md frontmatter.
 *
 * @example
 * ```yaml
 * id: proj_abc123456789
 * name: "My Project"
 * description: "A sample project"
 * status: active
 * priority: high
 * area: area_xyz987654321
 * deadline: "2026-06-01T00:00:00Z"
 * created_at: "2026-01-27T00:00:00Z"
 * updated_at: "2026-01-27T00:00:00Z"
 * stakeholders:
 *   - name: "John"
 *     role: "Lead"
 * tags:
 *   - important
 *   - Q1
 * ```
 */
export const ProjectMetaSchema = z.object({
  /** Project ID - must start with 'proj_' */
  id: z.string().startsWith('proj_'),

  /** Project name */
  name: z.string().min(1),

  /** Optional description */
  description: z.string().optional(),

  /** Project status */
  status: z.enum(['active', 'paused', 'completed', 'cancelled', 'archived']),

  /** Project priority */
  priority: z.enum(['high', 'medium', 'low']),

  /** Optional area reference (area_xxx format). Matches DB column name and YAML key. */
  area_id: z.string().optional(),

  /** Optional deadline (ISO 8601 datetime or date-only) */
  deadline: flexibleDateSchema.optional(),

  /** Optional slug for filesystem directory name (present in real _meta.yaml files) */
  slug: z.string().optional(),

  /** Optional heartbeat cadence for ambient monitoring */
  heartbeat_cadence: z.enum(['daily', 'weekly', 'monthly', 'quarterly']).optional(),

  /** Creation timestamp (ISO 8601 or date-only) */
  created_at: flexibleDateSchema,

  /** Last update timestamp (ISO 8601 or date-only) */
  updated_at: flexibleDateSchema,

  /** Optional stakeholders array */
  stakeholders: z.array(StakeholderSchema).optional(),

  /** Optional tags array */
  tags: z.array(z.string()).optional(),

  /**
   * External path reference for projects stored outside ~/Orion/
   * Supports local paths (~/Desktop/...), Google Drive (gdrive://folder-id),
   * Dropbox (dropbox:///path), and GitHub (github://owner/repo)
   */
  external_path: z.string().optional(),

  /**
   * Type of external path (auto-detected from external_path format)
   * Only present when external_path is set
   */
  external_type: z.enum(['local', 'gdrive', 'dropbox', 'github']).optional(),
});

/** TypeScript type for project metadata */
export type ProjectMeta = z.infer<typeof ProjectMetaSchema>;

// =============================================================================
// Project Index Schema
// =============================================================================

/**
 * Schema for project index file
 *
 * Located at ~/Orion/Projects/_index.yaml
 *
 * @example
 * ```yaml
 * version: 1
 * updated_at: "2026-01-27T00:00:00Z"
 * projects:
 *   - id: proj_abc123456789
 *     name: "My Project"
 *     status: active
 *     priority: high
 *     created_at: "2026-01-27T00:00:00Z"
 *     updated_at: "2026-01-27T00:00:00Z"
 * ```
 */
export const ProjectIndexSchema = z.object({
  /** Index version (currently only v1 is supported) */
  version: z.number().int().positive(),

  /** Last update timestamp (ISO 8601) */
  updated_at: z.string().datetime({ offset: true }),

  /** Array of project metadata */
  projects: z.array(ProjectMetaSchema),
});

/** TypeScript type for project index */
export type ProjectIndex = z.infer<typeof ProjectIndexSchema>;
