/**
 * PARA Database Schema (Drizzle ORM)
 * Story 4.1c: Initialize PARA Database Schema + Zod Schemas
 *
 * Defines SQLite tables for PARA entities:
 * - para_projects - Projects with deadlines and priorities
 * - para_areas - Areas of responsibility
 * - para_contacts - Contact cards (people/organizations)
 * - para_inbox_items - Inbox queue items
 */
import { sqliteTable, text, integer, index, uniqueIndex } from 'drizzle-orm/sqlite-core';

// =============================================================================
// PARA Projects Table
// =============================================================================

/**
 * Projects table - stores project metadata and state
 *
 * Projects have:
 * - Status: active, paused, completed, cancelled, archived
 * - Priority: high, medium, low
 * - Optional deadline and area linkage
 * - Path to filesystem location
 */
export const paraProjects = sqliteTable(
  'para_projects',
  {
    // Primary key with prefix format: proj_xxx
    id: text('id').primaryKey(),

    // Display name
    name: text('name').notNull(),

    // Status: active, paused, completed, cancelled, archived
    status: text('status')
      .notNull()
      .$type<'active' | 'paused' | 'completed' | 'cancelled' | 'archived'>(),

    // Priority: high, medium, low
    priority: text('priority').notNull().$type<'high' | 'medium' | 'low'>(),

    // Optional deadline (ISO datetime)
    deadline: text('deadline'),

    // Optional FK to areas (weak reference - no constraint)
    areaId: text('area_id'),

    // Filesystem path to project directory
    path: text('path').notNull(),

    // JSON metadata (stakeholders, tags, etc.)
    metadata: text('metadata'),

    // Timestamps (ISO format)
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),

    // Heartbeat cadence (Migration 0016)
    heartbeatCadence: text('heartbeat_cadence').$type<
      'daily' | 'weekly' | 'monthly' | 'quarterly'
    >(),

    // --- Entity Enrichment Phase 2 ---
    description: text('description'),
    tags: text('tags'),
    owner: text('owner'),
    goal: text('goal'),
    startDate: text('start_date'),
    estimatedCompletion: text('estimated_completion'),
    progress: integer('progress'),

    // Project kind (broad domain category)
    kind: text('kind').$type<
      'software' | 'writing' | 'business' | 'learning' | 'creative' | 'event' | 'research' | 'general'
    >(),

    // External path (for projects referencing folders outside ~/Orion/)
    externalPath: text('external_path'),
    externalType: text('external_type').$type<'local' | 'gdrive' | 'dropbox' | 'github'>(),

    // Sync columns (Migration 0004)
    fileMtime: integer('file_mtime'), // Unix timestamp of last filesystem modification
    syncedAt: text('synced_at'), // ISO datetime of last successful sync
  },
  (table) => [
    uniqueIndex('idx_para_projects_path').on(table.path),
    index('idx_para_projects_status').on(table.status),
    index('idx_para_projects_priority').on(table.priority),
    index('idx_para_projects_area').on(table.areaId),
    index('idx_para_projects_updated').on(table.updatedAt),
    index('idx_para_projects_owner').on(table.owner),
  ]
);

// Type inference exports
export type ParaProject = typeof paraProjects.$inferSelect;
export type NewParaProject = typeof paraProjects.$inferInsert;

// =============================================================================
// PARA Areas Table
// =============================================================================

/**
 * Areas table - stores areas of responsibility
 *
 * Areas have:
 * - Status: active, dormant, archived
 * - Optional review cadence
 * - Path to filesystem location
 */
export const paraAreas = sqliteTable(
  'para_areas',
  {
    // Primary key with prefix format: area_xxx
    id: text('id').primaryKey(),

    // Display name
    name: text('name').notNull(),

    // Status: active, dormant, archived
    status: text('status').notNull().$type<'active' | 'dormant' | 'archived'>(),

    // Review cadence: daily, weekly, monthly, quarterly
    reviewCadence: text('review_cadence').$type<
      'daily' | 'weekly' | 'monthly' | 'quarterly'
    >(),

    // Filesystem path to area directory
    path: text('path').notNull(),

    // JSON metadata (responsibilities, goals, tags, etc.)
    metadata: text('metadata'),

    // Timestamps (ISO format)
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),

    // Heartbeat cadence (Migration 0016)
    heartbeatCadence: text('heartbeat_cadence').$type<
      'daily' | 'weekly' | 'monthly' | 'quarterly'
    >(),

    // --- Entity Enrichment Phase 3 ---
    description: text('description'),
    tags: text('tags'),
    responsibility: text('responsibility'),
    goals: text('goals'),

    // Sync columns (Migration 0004)
    fileMtime: integer('file_mtime'), // Unix timestamp of last filesystem modification
    syncedAt: text('synced_at'), // ISO datetime of last successful sync
  },
  (table) => [
    uniqueIndex('idx_para_areas_path').on(table.path),
    index('idx_para_areas_status').on(table.status),
    index('idx_para_areas_updated').on(table.updatedAt),
  ]
);

// Type inference exports
export type ParaArea = typeof paraAreas.$inferSelect;
export type NewParaArea = typeof paraAreas.$inferInsert;

// =============================================================================
// PARA Contacts Table
// =============================================================================

/**
 * Contacts table - stores contact cards
 *
 * Contacts can be:
 * - Type: person, organization
 * - Optional email, relationship
 * - Path to filesystem location
 */
export const paraContacts = sqliteTable(
  'para_contacts',
  {
    // Primary key with prefix format: cont_xxx
    id: text('id').primaryKey(),

    // Display name
    name: text('name').notNull(),

    // Type: person, organization
    type: text('type').notNull().$type<'person' | 'organization'>(),

    // Optional email
    email: text('email'),

    // Optional relationship descriptor
    relationship: text('relationship'),

    // Filesystem path to contact file/directory
    path: text('path').notNull(),

    // JSON metadata (phone, company, role, notes, tags, projects, etc.)
    metadata: text('metadata'),

    // Timestamps (ISO format)
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),

    // Sync columns (Migration 0004)
    fileMtime: integer('file_mtime'), // Unix timestamp of last filesystem modification
    syncedAt: text('synced_at'), // ISO datetime of last successful sync
  },
  (table) => [
    uniqueIndex('idx_para_contacts_path').on(table.path),
    index('idx_para_contacts_type').on(table.type),
    index('idx_para_contacts_email').on(table.email),
    index('idx_para_contacts_updated').on(table.updatedAt),
  ]
);

// Type inference exports
export type ParaContact = typeof paraContacts.$inferSelect;
export type NewParaContact = typeof paraContacts.$inferInsert;

// =============================================================================
// PARA Inbox Items Table
// =============================================================================

/**
 * Inbox items table - stores items in the inbox queue
 *
 * Items have:
 * - Type: task, note, idea, reference, capture
 * - Optional source, priority_score
 * - Processed flag
 * - Path to filesystem location
 */
export const paraInboxItems = sqliteTable(
  'para_inbox_items',
  {
    // Primary key with prefix format: inbox_xxx
    id: text('id').primaryKey(),

    // Type: task, note, idea, reference, capture
    type: text('type')
      .notNull()
      .$type<'task' | 'note' | 'idea' | 'reference' | 'capture'>(),

    // Source of the item (e.g., email, slack, manual)
    source: text('source'),

    // Priority score (0-100)
    priorityScore: integer('priority_score'),

    // Whether the item has been processed (0 = false, 1 = true)
    processed: integer('processed').default(0),

    // Filesystem path to inbox item file
    path: text('path').notNull(),

    // JSON metadata (title, content, tags, target_project, target_area, due_date, etc.)
    metadata: text('metadata'),

    // Timestamps (ISO format)
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),

    // Sync columns (Migration 0004)
    fileMtime: integer('file_mtime'), // Unix timestamp of last filesystem modification
    syncedAt: text('synced_at'), // ISO datetime of last successful sync
  },
  (table) => [
    uniqueIndex('idx_para_inbox_path').on(table.path),
    index('idx_para_inbox_type').on(table.type),
    index('idx_para_inbox_processed').on(table.processed),
    index('idx_para_inbox_priority').on(table.priorityScore),
    index('idx_para_inbox_created').on(table.createdAt),
  ]
);

// Type inference exports
export type ParaInboxItem = typeof paraInboxItems.$inferSelect;
export type NewParaInboxItem = typeof paraInboxItems.$inferInsert;

// =============================================================================
// PARA Resources Table
// =============================================================================

/**
 * Resources table - stores reference materials organized by topic/category
 *
 * Resources are:
 * - Topic-organized reference materials (articles, templates, code snippets)
 * - Not time-bound like Projects, not ongoing like Areas
 * - Categorized for easy retrieval when working on projects/areas
 *
 * Added: Issue #1a (pre-mortem discovery) - required for PARA sync to work
 */
export const paraResources = sqliteTable(
  'para_resources',
  {
    // Primary key with prefix format: res_xxx
    id: text('id').primaryKey(),

    // Display name
    name: text('name').notNull(),

    // Status: active, archived (resources don't have 'dormant' like areas)
    status: text('status').notNull().$type<'active' | 'archived'>(),

    // Category for organization (e.g., "programming", "cooking", "finance")
    category: text('category'),

    // Filesystem path to resource file/directory
    path: text('path').notNull(),

    // JSON metadata (source_url, tags, related_projects, related_areas, etc.)
    metadata: text('metadata'),

    // Timestamps (ISO format)
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),

    // --- Entity Enrichment Phase 3 ---
    description: text('description'),
    tags: text('tags'),
    type: text('type'),
    sourceUrl: text('source_url'),

    // Sync columns (Migration 0004 pattern)
    fileMtime: integer('file_mtime'), // Unix timestamp of last filesystem modification
    syncedAt: text('synced_at'), // ISO datetime of last successful sync
  },
  (table) => [
    uniqueIndex('idx_para_resources_path').on(table.path),
    index('idx_para_resources_status').on(table.status),
    index('idx_para_resources_category').on(table.category),
    index('idx_para_resources_updated').on(table.updatedAt),
    index('idx_para_resources_type').on(table.type),
  ]
);

// Type inference exports
export type ParaResource = typeof paraResources.$inferSelect;
export type NewParaResource = typeof paraResources.$inferInsert;

// =============================================================================
// PARA Junction Tables (Migration 0013)
// =============================================================================

/**
 * Resource <-> Project junction table (many-to-many)
 * `source` distinguishes yaml-derived links from user-created links.
 */
export const paraResourceProjects = sqliteTable(
  'para_resource_projects',
  {
    resourceId: text('resource_id').notNull(),
    projectId: text('project_id').notNull(),
    source: text('source').notNull().default('yaml'),
    lastSyncedAt: text('last_synced_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_res_proj_resource').on(table.resourceId),
    index('idx_res_proj_project').on(table.projectId),
    index('idx_res_proj_source').on(table.source),
  ]
);

/**
 * Resource <-> Area junction table (many-to-many)
 */
export const paraResourceAreas = sqliteTable(
  'para_resource_areas',
  {
    resourceId: text('resource_id').notNull(),
    areaId: text('area_id').notNull(),
    source: text('source').notNull().default('yaml'),
    lastSyncedAt: text('last_synced_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_res_area_resource').on(table.resourceId),
    index('idx_res_area_area').on(table.areaId),
    index('idx_res_area_source').on(table.source),
  ]
);
