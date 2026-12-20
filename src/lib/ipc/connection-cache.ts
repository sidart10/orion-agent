/**
 * Connection Cache -- SQLite read/write layer for service connection status.
 * Implements stale-while-revalidate pattern: instant load from cache, background refresh from API.
 *
 * Architecture: Uses raw SQL via the db singleton (same pattern as canvas-persistence.ts).
 * Drizzle ORM is only used for schema definition -- queries execute via IDatabase interface.
 *
 * @module lib/ipc/connection-cache
 */

import { db } from '@/db';
import { logger } from '@/lib/logger';

// =============================================================================
// Types
// =============================================================================

/**
 * Toolkit OAuth connection status
 */
export interface ToolkitConnection {
  toolkit: string;
  connected: boolean;
  accountAlias?: string;
  expiresAt?: string;
  status?: string;
  isDisabled?: boolean;
  name?: string;
  logo?: string;
}

/** Status values from connected accounts */
export type ConnectedAccountStatus = 'ACTIVE' | 'EXPIRED' | 'FAILED' | 'INACTIVE' | 'INITIALIZING' | 'INITIATED';

/** Individual connected account */
export interface ConnectedAccountInfo {
  id: string;
  toolkit: string;
  status: ConnectedAccountStatus;
  statusReason: string | null;
  isDisabled: boolean;
  accountAlias: string | null;
}

// =============================================================================
// SQL Queries
// =============================================================================

const SELECT_CATALOG = `
  SELECT slug, display_name, description, iconify_icon, fallback_icon,
         category, auth_type, is_available, sort_order, logo_url,
         catalog_version, created_at, updated_at
  FROM service_catalog
  WHERE is_available = 1
`.trim();

const SELECT_CONNECTIONS = `
  SELECT slug, is_connected, status, account_alias,
         is_disabled, fetched_at, raw_json
  FROM connection_cache
`.trim();

const SELECT_ACCOUNTS_ALL = `
  SELECT id, toolkit, status, status_reason, is_disabled,
         account_alias, fetched_at, raw_json
  FROM account_cache
`.trim();

const SELECT_ACCOUNTS_BY_TOOLKIT = `
  SELECT id, toolkit, status, status_reason, is_disabled,
         account_alias, fetched_at, raw_json
  FROM account_cache
  WHERE toolkit = ?
`.trim();

const SELECT_CACHE_AGES = `
  SELECT fetched_at FROM connection_cache
`.trim();

const UPSERT_CONNECTION = `
  INSERT INTO connection_cache (slug, is_connected, status, account_alias, is_disabled, fetched_at, raw_json)
  VALUES (?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(slug) DO UPDATE SET
    is_connected = excluded.is_connected,
    status = excluded.status,
    account_alias = excluded.account_alias,
    is_disabled = excluded.is_disabled,
    fetched_at = excluded.fetched_at,
    raw_json = excluded.raw_json
`.trim();

const DELETE_STALE_CONNECTIONS = `
  DELETE FROM connection_cache WHERE slug NOT IN (%%PLACEHOLDERS%%)
`.trim();

const UPSERT_ACCOUNT = `
  INSERT INTO account_cache (id, toolkit, status, status_reason, is_disabled,
    account_alias, fetched_at, raw_json)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    toolkit = excluded.toolkit,
    status = excluded.status,
    status_reason = excluded.status_reason,
    is_disabled = excluded.is_disabled,
    account_alias = excluded.account_alias,
    fetched_at = excluded.fetched_at,
    raw_json = excluded.raw_json
`.trim();

const DELETE_STALE_ACCOUNTS = `
  DELETE FROM account_cache WHERE id NOT IN (%%PLACEHOLDERS%%)
`.trim();

const UPDATE_CATALOG_ENTRY = (setClauses: string) => `
  UPDATE service_catalog SET ${setClauses}, updated_at = ? WHERE slug = ?
`.trim();


const DELETE_ACCOUNT_BY_ID = `DELETE FROM account_cache WHERE id = ?`.trim();

const UPDATE_ACCOUNT_DISABLED = `
  UPDATE account_cache SET is_disabled = ? WHERE id = ?
`.trim();

// =============================================================================
// Row types (snake_case from SQLite)
// =============================================================================

/** Service catalog row shape from SQLite (snake_case column names) */
export interface ServiceCatalogRow {
  slug: string;
  display_name: string;
  description: string | null;
  iconify_icon: string | null;
  fallback_icon: string;
  category: string;
  auth_type: string;
  is_available: number;
  sort_order: number;
  logo_url: string | null;
  catalog_version: number;
  created_at: string;
  updated_at: string;
}

/** Connection cache row shape from SQLite */
interface ConnectionCacheRow {
  slug: string;
  is_connected: number;
  status: string;
  account_alias: string | null;
  is_disabled: number;
  fetched_at: string;
  raw_json: string | null;
}

/** Account cache row shape from SQLite */
interface AccountCacheRow {
  id: string;
  toolkit: string;
  status: string;
  status_reason: string | null;
  is_disabled: number;
  account_alias: string | null;
  fetched_at: string;
  raw_json: string | null;
}

/** Cache age row from SQLite */
interface CacheAgeRow {
  fetched_at: string;
}

// =============================================================================
// Column name mappings for dynamic UPDATE
// =============================================================================

/** Maps camelCase property names to snake_case column names */
const CATALOG_COLUMN_MAP: Record<string, string> = {
  displayName: 'display_name',
  description: 'description',
  iconifyIcon: 'iconify_icon',
  fallbackIcon: 'fallback_icon',
  category: 'category',
  authType: 'auth_type',
  isAvailable: 'is_available',
  sortOrder: 'sort_order',
  logoUrl: 'logo_url',
  catalogVersion: 'catalog_version',
};

// =============================================================================
// Reads (fast, from SQLite)
// =============================================================================

/** Load the full service catalog from SQLite. Returns [] if table doesn't exist or is empty. */
export async function loadServiceCatalog(): Promise<ServiceCatalogRow[]> {
  try {
    return await db.select<ServiceCatalogRow>(SELECT_CATALOG);
  } catch (error) {
    logger.warn('[ConnectionCache] Failed to load service catalog:', error);
    return [];
  }
}

/** Load cached toolkit connection statuses. Returns [] if no cache. */
export async function loadConnectionCache(): Promise<ConnectionCacheRow[]> {
  try {
    return await db.select<ConnectionCacheRow>(SELECT_CONNECTIONS);
  } catch (error) {
    logger.warn('[ConnectionCache] Failed to load connection cache:', error);
    return [];
  }
}

/** Load cached account data. Optionally filter by toolkit. Returns [] if no cache. */
export async function loadAccountCache(toolkit?: string): Promise<AccountCacheRow[]> {
  try {
    if (toolkit) {
      return await db.select<AccountCacheRow>(SELECT_ACCOUNTS_BY_TOOLKIT, [toolkit]);
    }
    return await db.select<AccountCacheRow>(SELECT_ACCOUNTS_ALL);
  } catch (error) {
    logger.warn('[ConnectionCache] Failed to load account cache:', error);
    return [];
  }
}

/** Get the timestamp of the most recent cache write. Returns null if never cached. */
export async function getCacheAge(): Promise<string | null> {
  try {
    const rows = await db.select<CacheAgeRow>(SELECT_CACHE_AGES);
    if (rows.length === 0) return null;
    // Return the most recent fetched_at
    return rows.reduce(
      (latest, row) => (row.fetched_at > latest ? row.fetched_at : latest),
      rows[0].fetched_at
    );
  } catch {
    return null;
  }
}

// =============================================================================
// Writes (after successful API fetch)
// =============================================================================

/**
 * Write toolkit connection statuses to cache.
 * Uses individual upserts (no transaction) to minimize write-lock hold time.
 * Stale rows are cleaned up after all upserts complete.
 */
export async function writeConnectionCache(connections: ToolkitConnection[]): Promise<void> {
  try {
    const now = new Date().toISOString();
    for (const c of connections) {
      await db.execute(UPSERT_CONNECTION, [
        c.toolkit,
        c.connected ? 1 : 0,
        c.status || 'UNKNOWN',
        c.accountAlias || null,
        c.isDisabled ? 1 : 0,
        now,
        JSON.stringify(c),
      ]);
    }
    // Remove connections no longer in the list
    if (connections.length > 0) {
      const slugs = connections.map(c => c.toolkit);
      const placeholders = slugs.map(() => '?').join(',');
      await db.execute(
        DELETE_STALE_CONNECTIONS.replace('%%PLACEHOLDERS%%', placeholders),
        slugs,
      );
    } else {
      // API returned 0 connections — clear all cached rows
      await db.execute('DELETE FROM connection_cache');
    }
  } catch (error) {
    logger.warn('[ConnectionCache] Failed to write connection cache:', error);
  }
}

/**
 * Write account data to cache. Uses individual upserts to minimize write-lock hold time.
 * Stale rows are cleaned up after all upserts complete.
 */
export async function writeAccountCache(accounts: ConnectedAccountInfo[]): Promise<void> {
  try {
    const now = new Date().toISOString();
    for (const a of accounts) {
      await db.execute(UPSERT_ACCOUNT, [
        a.id,
        a.toolkit,
        a.status || 'UNKNOWN',
        a.statusReason || null,
        a.isDisabled ? 1 : 0,
        a.accountAlias || null,
        now,
        JSON.stringify(a),
      ]);
    }
    // Remove accounts no longer in the list
    if (accounts.length > 0) {
      const ids = accounts.map(a => a.id);
      const placeholders = ids.map(() => '?').join(',');
      await db.execute(
        DELETE_STALE_ACCOUNTS.replace('%%PLACEHOLDERS%%', placeholders),
        ids,
      );
    } else {
      // API returned 0 accounts — clear all cached rows
      await db.execute('DELETE FROM account_cache');
    }
  } catch (error) {
    logger.warn('[ConnectionCache] Failed to write account cache:', error);
  }
}

/** Update a single catalog entry (e.g., toggle isAvailable). */
export async function updateCatalogEntry(slug: string, updates: Partial<{
  displayName: string;
  description: string | null;
  iconifyIcon: string | null;
  fallbackIcon: string;
  category: string;
  authType: string;
  isAvailable: number;
  sortOrder: number;
  logoUrl: string | null;
  catalogVersion: number;
}>): Promise<void> {
  try {
    const setClauses: string[] = [];
    const params: unknown[] = [];

    for (const [key, value] of Object.entries(updates)) {
      const column = CATALOG_COLUMN_MAP[key];
      if (column) {
        setClauses.push(`${column} = ?`);
        params.push(value);
      }
    }

    if (setClauses.length === 0) return;

    const now = new Date().toISOString();
    params.push(now);   // updated_at
    params.push(slug);  // WHERE slug = ?

    await db.execute(UPDATE_CATALOG_ENTRY(setClauses.join(', ')), params);
  } catch (error) {
    logger.warn('[ConnectionCache] Failed to update catalog entry:', error);
  }
}

/** Bulk upsert catalog entries (for reconciler + CF Worker push updates). */
export async function upsertCatalog(entries: Array<{
  slug: string;
  displayName: string;
  description?: string | null;
  iconifyIcon?: string | null;
  fallbackIcon: string;
  category: string;
  authType: string;
  isAvailable?: number;
  sortOrder?: number;
  logoUrl?: string | null;
  catalogVersion?: number;
}>): Promise<void> {
  if (entries.length === 0) return;

  try {
    const now = new Date().toISOString();
    const params: unknown[] = [];
    const placeholders = entries.map(entry => {
      params.push(
        entry.slug,
        entry.displayName,
        entry.description ?? null,
        entry.iconifyIcon ?? null,
        entry.fallbackIcon,
        entry.category,
        entry.authType,
        entry.isAvailable ?? 1,
        entry.sortOrder ?? 100,
        entry.logoUrl ?? null,
        entry.catalogVersion ?? 1,
        now,
        now,
      );
      return '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';
    }).join(', ');

    await db.execute(
      `INSERT INTO service_catalog (
        slug, display_name, description, iconify_icon, fallback_icon,
        category, auth_type, is_available, sort_order, logo_url,
        catalog_version, created_at, updated_at
      ) VALUES ${placeholders}
      ON CONFLICT(slug) DO UPDATE SET
        display_name = excluded.display_name,
        description = excluded.description,
        iconify_icon = excluded.iconify_icon,
        fallback_icon = excluded.fallback_icon,
        category = excluded.category,
        auth_type = excluded.auth_type,
        sort_order = excluded.sort_order,
        logo_url = excluded.logo_url,
        catalog_version = excluded.catalog_version,
        updated_at = excluded.updated_at`,
      params
    );
  } catch (error) {
    logger.warn('[ConnectionCache] Failed to upsert catalog:', error);
  }
}

// =============================================================================
// Mutation helpers (Phase 6)
// =============================================================================

/** Delete a single account from cache (after disconnect). */
export async function deleteAccountFromCache(accountId: string): Promise<void> {
  try {
    await db.execute(DELETE_ACCOUNT_BY_ID, [accountId]);
  } catch (error) {
    logger.warn('[ConnectionCache] Failed to delete account from cache:', error);
  }
}

/** Update a single account's isDisabled in cache (after toggle). */
export async function updateAccountInCache(accountId: string, isDisabled: boolean): Promise<void> {
  try {
    await db.execute(UPDATE_ACCOUNT_DISABLED, [isDisabled ? 1 : 0, accountId]);
  } catch (error) {
    logger.warn('[ConnectionCache] Failed to update account in cache:', error);
  }
}
