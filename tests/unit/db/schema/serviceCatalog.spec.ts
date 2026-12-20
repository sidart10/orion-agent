/**
 * Tests for Service Catalog + Connection Cache Database Schema (Drizzle ORM)
 *
 * Phase 1: SQLite Service Cache
 *
 * Tables:
 *   - service_catalog: 13 columns, 2 indexes
 *   - connection_cache: 7 columns, 1 index
 *   - account_cache: 8 columns, 2 indexes
 */
import { describe, it, expect } from 'vitest';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';

import {
  serviceCatalog,
  connectionCache,
  accountCache,
  type ServiceCatalogEntry,
  type NewServiceCatalogEntry,
  type ConnectionCacheEntry,
  type NewConnectionCacheEntry,
  type AccountCacheEntry,
  type NewAccountCacheEntry,
} from '@/db/schema';

// Helper to read the SQL column name from a Drizzle column definition
function getColumnName(column: SQLiteColumn): string {
  return column.name;
}

// =============================================================================
// serviceCatalog table (13 columns)
// =============================================================================

describe('serviceCatalog table', () => {
  describe('table definition', () => {
    it('exports table with correct SQL name', () => {
      const tableName = (serviceCatalog as any)[Symbol.for('drizzle:Name')];
      expect(tableName).toBe('service_catalog');
    });

    it('has exactly 13 columns', () => {
      const columns = Object.keys(serviceCatalog).filter(
        (key) => !key.startsWith('_') && typeof key === 'string'
      );
      expect(columns.length).toBe(13);
    });
  });

  describe('identity columns', () => {
    it('has slug column as primary key', () => {
      expect(serviceCatalog.slug).toBeDefined();
      expect(getColumnName(serviceCatalog.slug)).toBe('slug');
      expect(serviceCatalog.slug.primary).toBe(true);
    });

    it('has displayName column mapped to display_name (text, not null)', () => {
      expect(serviceCatalog.displayName).toBeDefined();
      expect(getColumnName(serviceCatalog.displayName)).toBe('display_name');
      expect(serviceCatalog.displayName.notNull).toBe(true);
    });

    it('has description column (text, optional)', () => {
      expect(serviceCatalog.description).toBeDefined();
      expect(getColumnName(serviceCatalog.description)).toBe('description');
      expect(serviceCatalog.description.notNull).toBe(false);
    });
  });

  describe('icon columns', () => {
    it('has iconifyIcon column mapped to iconify_icon (optional)', () => {
      expect(serviceCatalog.iconifyIcon).toBeDefined();
      expect(getColumnName(serviceCatalog.iconifyIcon)).toBe('iconify_icon');
      expect(serviceCatalog.iconifyIcon.notNull).toBe(false);
    });

    it('has fallbackIcon column mapped to fallback_icon (not null, default lucide:plug)', () => {
      expect(serviceCatalog.fallbackIcon).toBeDefined();
      expect(getColumnName(serviceCatalog.fallbackIcon)).toBe('fallback_icon');
      expect(serviceCatalog.fallbackIcon.notNull).toBe(true);
    });

    it('has logoUrl column mapped to logo_url (optional)', () => {
      expect(serviceCatalog.logoUrl).toBeDefined();
      expect(getColumnName(serviceCatalog.logoUrl)).toBe('logo_url');
      expect(serviceCatalog.logoUrl.notNull).toBe(false);
    });
  });

  describe('classification columns', () => {
    it('has category column (not null, default other)', () => {
      expect(serviceCatalog.category).toBeDefined();
      expect(getColumnName(serviceCatalog.category)).toBe('category');
      expect(serviceCatalog.category.notNull).toBe(true);
    });

    it('has authType column mapped to auth_type (not null, default OAUTH2)', () => {
      expect(serviceCatalog.authType).toBeDefined();
      expect(getColumnName(serviceCatalog.authType)).toBe('auth_type');
      expect(serviceCatalog.authType.notNull).toBe(true);
    });

    it('has isAvailable column mapped to is_available (integer, not null, default 1)', () => {
      expect(serviceCatalog.isAvailable).toBeDefined();
      expect(getColumnName(serviceCatalog.isAvailable)).toBe('is_available');
      expect(serviceCatalog.isAvailable.notNull).toBe(true);
    });

    it('has sortOrder column mapped to sort_order (integer, not null, default 100)', () => {
      expect(serviceCatalog.sortOrder).toBeDefined();
      expect(getColumnName(serviceCatalog.sortOrder)).toBe('sort_order');
      expect(serviceCatalog.sortOrder.notNull).toBe(true);
    });
  });

  describe('versioning and timestamps', () => {
    it('has catalogVersion column mapped to catalog_version (integer, not null, default 1)', () => {
      expect(serviceCatalog.catalogVersion).toBeDefined();
      expect(getColumnName(serviceCatalog.catalogVersion)).toBe('catalog_version');
      expect(serviceCatalog.catalogVersion.notNull).toBe(true);
    });

    it('has createdAt column mapped to created_at (not null)', () => {
      expect(serviceCatalog.createdAt).toBeDefined();
      expect(getColumnName(serviceCatalog.createdAt)).toBe('created_at');
      expect(serviceCatalog.createdAt.notNull).toBe(true);
    });

    it('has updatedAt column mapped to updated_at (not null)', () => {
      expect(serviceCatalog.updatedAt).toBeDefined();
      expect(getColumnName(serviceCatalog.updatedAt)).toBe('updated_at');
      expect(serviceCatalog.updatedAt.notNull).toBe(true);
    });
  });

  describe('all column names present', () => {
    it('contains every expected column key', () => {
      const columns = Object.keys(serviceCatalog);
      const expected = [
        'slug',
        'displayName',
        'description',
        'iconifyIcon',
        'fallbackIcon',
        'category',
        'authType',
        'isAvailable',
        'sortOrder',
        'logoUrl',
        'catalogVersion',
        'createdAt',
        'updatedAt',
      ];
      for (const col of expected) {
        expect(columns).toContain(col);
      }
      expect(expected.length).toBe(13);
    });
  });

  describe('indexes', () => {
    it('has indexes defined via extra config', () => {
      const config = (serviceCatalog as any)[Symbol.for('drizzle:ExtraConfigBuilder')];
      expect(config).toBeDefined();
    });
  });

  describe('type inference', () => {
    it('ServiceCatalogEntry has correct shape for select query', () => {
      const entry: ServiceCatalogEntry = {
        slug: 'gmail',
        displayName: 'Gmail',
        description: 'Google email service',
        iconifyIcon: 'simple-icons:gmail',
        fallbackIcon: 'lucide:mail',
        category: 'communication',
        authType: 'OAUTH2',
        isAvailable: 1,
        sortOrder: 10,
        logoUrl: 'https://example.com/gmail.png',
        catalogVersion: 1,
        createdAt: '2026-02-21T00:00:00Z',
        updatedAt: '2026-02-21T00:00:00Z',
      };
      expect(entry.slug).toBe('gmail');
      expect(entry.displayName).toBe('Gmail');
      expect(entry.isAvailable).toBe(1);
    });

    it('NewServiceCatalogEntry allows omitting optional and defaulted fields', () => {
      const entry: NewServiceCatalogEntry = {
        slug: 'slack',
        displayName: 'Slack',
        createdAt: '2026-02-21T00:00:00Z',
        updatedAt: '2026-02-21T00:00:00Z',
      };
      expect(entry.slug).toBe('slack');
      expect(entry.description).toBeUndefined();
      expect(entry.iconifyIcon).toBeUndefined();
      expect(entry.logoUrl).toBeUndefined();
    });
  });
});

// =============================================================================
// connectionCache table (7 columns)
// =============================================================================

describe('connectionCache table', () => {
  describe('table definition', () => {
    it('exports table with correct SQL name', () => {
      const tableName = (connectionCache as any)[Symbol.for('drizzle:Name')];
      expect(tableName).toBe('connection_cache');
    });

    it('has exactly 7 columns', () => {
      const columns = Object.keys(connectionCache).filter(
        (key) => !key.startsWith('_') && typeof key === 'string'
      );
      expect(columns.length).toBe(7);
    });
  });

  describe('columns', () => {
    it('has slug column as primary key', () => {
      expect(connectionCache.slug).toBeDefined();
      expect(getColumnName(connectionCache.slug)).toBe('slug');
      expect(connectionCache.slug.primary).toBe(true);
    });

    it('has isConnected column mapped to is_connected (integer, not null, default 0)', () => {
      expect(connectionCache.isConnected).toBeDefined();
      expect(getColumnName(connectionCache.isConnected)).toBe('is_connected');
      expect(connectionCache.isConnected.notNull).toBe(true);
    });

    it('has status column (text, not null, default UNKNOWN)', () => {
      expect(connectionCache.status).toBeDefined();
      expect(getColumnName(connectionCache.status)).toBe('status');
      expect(connectionCache.status.notNull).toBe(true);
    });

    it('has accountAlias column mapped to account_alias (optional)', () => {
      expect(connectionCache.accountAlias).toBeDefined();
      expect(getColumnName(connectionCache.accountAlias)).toBe('account_alias');
      expect(connectionCache.accountAlias.notNull).toBe(false);
    });

    it('has isDisabled column mapped to is_disabled (integer, not null, default 0)', () => {
      expect(connectionCache.isDisabled).toBeDefined();
      expect(getColumnName(connectionCache.isDisabled)).toBe('is_disabled');
      expect(connectionCache.isDisabled.notNull).toBe(true);
    });

    it('has fetchedAt column mapped to fetched_at (not null)', () => {
      expect(connectionCache.fetchedAt).toBeDefined();
      expect(getColumnName(connectionCache.fetchedAt)).toBe('fetched_at');
      expect(connectionCache.fetchedAt.notNull).toBe(true);
    });

    it('has rawJson column mapped to raw_json (optional)', () => {
      expect(connectionCache.rawJson).toBeDefined();
      expect(getColumnName(connectionCache.rawJson)).toBe('raw_json');
      expect(connectionCache.rawJson.notNull).toBe(false);
    });
  });

  describe('all column names present', () => {
    it('contains every expected column key', () => {
      const columns = Object.keys(connectionCache);
      const expected = [
        'slug',
        'isConnected',
        'status',
        'accountAlias',
        'isDisabled',
        'fetchedAt',
        'rawJson',
      ];
      for (const col of expected) {
        expect(columns).toContain(col);
      }
      expect(expected.length).toBe(7);
    });
  });

  describe('indexes', () => {
    it('has indexes defined via extra config', () => {
      const config = (connectionCache as any)[Symbol.for('drizzle:ExtraConfigBuilder')];
      expect(config).toBeDefined();
    });
  });

  describe('type inference', () => {
    it('ConnectionCacheEntry has correct shape for select query', () => {
      const entry: ConnectionCacheEntry = {
        slug: 'gmail',
        isConnected: 1,
        status: 'ACTIVE',
        accountAlias: 'user@gmail.com',
        isDisabled: 0,
        fetchedAt: '2026-02-21T00:00:00Z',
        rawJson: '{"connectedAccountId":"ca_xxx"}',
      };
      expect(entry.slug).toBe('gmail');
      expect(entry.isConnected).toBe(1);
      expect(entry.status).toBe('ACTIVE');
    });

    it('NewConnectionCacheEntry allows omitting optional fields', () => {
      const entry: NewConnectionCacheEntry = {
        slug: 'slack',
        fetchedAt: '2026-02-21T00:00:00Z',
      };
      expect(entry.slug).toBe('slack');
      expect(entry.accountAlias).toBeUndefined();
      expect(entry.rawJson).toBeUndefined();
    });
  });
});

// =============================================================================
// accountCache table (8 columns)
// =============================================================================

describe('accountCache table', () => {
  describe('table definition', () => {
    it('exports table with correct SQL name', () => {
      const tableName = (accountCache as any)[Symbol.for('drizzle:Name')];
      expect(tableName).toBe('account_cache');
    });

    it('has exactly 8 columns', () => {
      const columns = Object.keys(accountCache).filter(
        (key) => !key.startsWith('_') && typeof key === 'string'
      );
      expect(columns.length).toBe(8);
    });
  });

  describe('columns', () => {
    it('has id column as primary key', () => {
      expect(accountCache.id).toBeDefined();
      expect(getColumnName(accountCache.id)).toBe('id');
      expect(accountCache.id.primary).toBe(true);
    });

    it('has toolkit column (text, not null)', () => {
      expect(accountCache.toolkit).toBeDefined();
      expect(getColumnName(accountCache.toolkit)).toBe('toolkit');
      expect(accountCache.toolkit.notNull).toBe(true);
    });

    it('has status column (text, not null, default UNKNOWN)', () => {
      expect(accountCache.status).toBeDefined();
      expect(getColumnName(accountCache.status)).toBe('status');
      expect(accountCache.status.notNull).toBe(true);
    });

    it('has statusReason column mapped to status_reason (optional)', () => {
      expect(accountCache.statusReason).toBeDefined();
      expect(getColumnName(accountCache.statusReason)).toBe('status_reason');
      expect(accountCache.statusReason.notNull).toBe(false);
    });

    it('has isDisabled column mapped to is_disabled (integer, not null, default 0)', () => {
      expect(accountCache.isDisabled).toBeDefined();
      expect(getColumnName(accountCache.isDisabled)).toBe('is_disabled');
      expect(accountCache.isDisabled.notNull).toBe(true);
    });

    it('has accountAlias column mapped to account_alias (optional)', () => {
      expect(accountCache.accountAlias).toBeDefined();
      expect(getColumnName(accountCache.accountAlias)).toBe('account_alias');
      expect(accountCache.accountAlias.notNull).toBe(false);
    });

    it('has fetchedAt column mapped to fetched_at (not null)', () => {
      expect(accountCache.fetchedAt).toBeDefined();
      expect(getColumnName(accountCache.fetchedAt)).toBe('fetched_at');
      expect(accountCache.fetchedAt.notNull).toBe(true);
    });

    it('has rawJson column mapped to raw_json (optional)', () => {
      expect(accountCache.rawJson).toBeDefined();
      expect(getColumnName(accountCache.rawJson)).toBe('raw_json');
      expect(accountCache.rawJson.notNull).toBe(false);
    });
  });

  describe('all column names present', () => {
    it('contains every expected column key', () => {
      const columns = Object.keys(accountCache);
      const expected = [
        'id',
        'toolkit',
        'status',
        'statusReason',
        'isDisabled',
        'accountAlias',
        'fetchedAt',
        'rawJson',
      ];
      for (const col of expected) {
        expect(columns).toContain(col);
      }
      expect(expected.length).toBe(8);
    });
  });

  describe('indexes', () => {
    it('has indexes defined via extra config', () => {
      const config = (accountCache as any)[Symbol.for('drizzle:ExtraConfigBuilder')];
      expect(config).toBeDefined();
    });
  });

  describe('type inference', () => {
    it('AccountCacheEntry has correct shape for select query', () => {
      const entry: AccountCacheEntry = {
        id: 'ca_abc123',
        toolkit: 'gmail',
        status: 'ACTIVE',
        statusReason: null,
        isDisabled: 0,
        accountAlias: 'user@gmail.com',
        fetchedAt: '2026-02-21T00:00:00Z',
        rawJson: '{"id":"ca_abc123"}',
      };
      expect(entry.id).toBe('ca_abc123');
      expect(entry.toolkit).toBe('gmail');
      expect(entry.status).toBe('ACTIVE');
    });

    it('NewAccountCacheEntry allows omitting optional fields', () => {
      const entry: NewAccountCacheEntry = {
        id: 'ca_def456',
        toolkit: 'slack',
        fetchedAt: '2026-02-21T00:00:00Z',
      };
      expect(entry.id).toBe('ca_def456');
      expect(entry.statusReason).toBeUndefined();
      expect(entry.accountAlias).toBeUndefined();
      expect(entry.rawJson).toBeUndefined();
    });
  });
});
