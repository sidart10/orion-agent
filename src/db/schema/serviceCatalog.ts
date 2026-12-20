/**
 * Service Catalog + Connection Cache Database Schema (Drizzle ORM)
 *
 * Composio SQLite Cache for stale-while-revalidate pattern.
 *
 * Tables:
 * - service_catalog: Known service definitions (slug, display name, icons, category)
 * - connection_cache: Per-slug connection status (connected?, alias, fetched timestamp)
 * - account_cache: Per-account details (Composio account ID, toolkit, status, alias)
 */
import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core';

// =============================================================================
// Service Catalog Table (14 columns)
// =============================================================================

/**
 * Service catalog — stores known service definitions.
 * Seeded by the reconciler at startup, NOT by the migration.
 */
export const serviceCatalog = sqliteTable(
  'service_catalog',
  {
    // Unique slug (e.g. 'gmail', 'slack', 'github')
    slug: text('slug').primaryKey(),

    // Human-readable display name
    displayName: text('display_name').notNull(),

    // Optional description
    description: text('description'),

    // Iconify icon identifier (e.g. 'simple-icons:gmail')
    iconifyIcon: text('iconify_icon'),

    // Fallback icon when iconify not available
    fallbackIcon: text('fallback_icon').notNull().default('lucide:plug'),

    // Service category (e.g. 'communication', 'productivity', 'other')
    category: text('category').notNull().default('other'),

    // Auth type (e.g. 'OAUTH2', 'API_KEY')
    authType: text('auth_type').notNull().default('OAUTH2'),

    // Whether this service is available for connection (integer boolean: 0/1)
    isAvailable: integer('is_available').notNull().default(1),

    // Sort order for UI display
    sortOrder: integer('sort_order').notNull().default(100),

    // Optional logo URL
    logoUrl: text('logo_url'),

    // Schema version for catalog entry format
    catalogVersion: integer('catalog_version').notNull().default(1),

    // Timestamps (ISO format)
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('idx_service_catalog_category').on(table.category),
    index('idx_service_catalog_available').on(table.isAvailable),
  ]
);

export type ServiceCatalogEntry = typeof serviceCatalog.$inferSelect;
export type NewServiceCatalogEntry = typeof serviceCatalog.$inferInsert;

// =============================================================================
// Connection Cache Table (7 columns)
// =============================================================================

/**
 * Connection cache — per-slug connection status.
 * Updated by the reconciler on refresh from Composio API.
 */
export const connectionCache = sqliteTable(
  'connection_cache',
  {
    // Slug matching service_catalog.slug
    slug: text('slug').primaryKey(),

    // Whether a connection is active (integer boolean: 0/1)
    isConnected: integer('is_connected').notNull().default(0),

    // Status string from Composio (e.g. 'ACTIVE', 'INACTIVE', 'UNKNOWN')
    status: text('status').notNull().default('UNKNOWN'),

    // Resolved display alias (e.g. 'user@gmail.com')
    accountAlias: text('account_alias'),

    // Whether user has disabled this connection (integer boolean: 0/1)
    isDisabled: integer('is_disabled').notNull().default(0),

    // When this cache entry was last fetched from Composio (ISO timestamp)
    fetchedAt: text('fetched_at').notNull(),

    // Raw Composio API response JSON for debugging
    rawJson: text('raw_json'),
  },
  (table) => [
    index('idx_connection_cache_status').on(table.isConnected),
  ]
);

export type ConnectionCacheEntry = typeof connectionCache.$inferSelect;
export type NewConnectionCacheEntry = typeof connectionCache.$inferInsert;

// =============================================================================
// Account Cache Table (10 columns)
// =============================================================================

/**
 * Account cache — per-account details from Composio.
 * Multiple accounts can map to the same toolkit (multi-account support).
 */
export const accountCache = sqliteTable(
  'account_cache',
  {
    // Composio connected account ID (e.g. 'ca_abc123')
    id: text('id').primaryKey(),

    // Toolkit slug this account belongs to (e.g. 'gmail', 'slack')
    toolkit: text('toolkit').notNull(),

    // Account status from Composio (e.g. 'ACTIVE', 'INACTIVE', 'UNKNOWN')
    status: text('status').notNull().default('UNKNOWN'),

    // Reason for current status (e.g. 'Token expired')
    statusReason: text('status_reason'),

    // Whether user has disabled this account (integer boolean: 0/1)
    isDisabled: integer('is_disabled').notNull().default(0),

    // Resolved display alias (e.g. 'user@gmail.com')
    accountAlias: text('account_alias'),

    // When this cache entry was last fetched (ISO timestamp)
    fetchedAt: text('fetched_at').notNull(),

    // Raw Composio API response JSON for debugging
    rawJson: text('raw_json'),
  },
  (table) => [
    index('idx_account_cache_toolkit').on(table.toolkit),
    index('idx_account_cache_status').on(table.status),
  ]
);

export type AccountCacheEntry = typeof accountCache.$inferSelect;
export type NewAccountCacheEntry = typeof accountCache.$inferInsert;
