/**
 * Catalog Reconciler -- keeps service_catalog in sync with static INTEGRATIONS.
 *
 * The service_catalog table starts empty. This module populates it from the
 * static INTEGRATIONS registry on app startup.
 *
 * Only static reconciliation from the INTEGRATIONS registry.
 *
 * @module lib/ipc/catalog-reconciler
 */

import { INTEGRATIONS } from '@/lib/integrations';
import { upsertCatalog } from './connection-cache';
import { logger } from '@/lib/logger';

/**
 * Reconcile SQLite service_catalog with the static INTEGRATIONS registry.
 * - Inserts any missing entries (new services added in app update)
 * - Updates metadata (name, icon, category) for existing entries
 * - Preserves is_available (admin toggle) via ON CONFLICT DO UPDATE
 *
 * Should run once on app startup, after DB migrations.
 */
export async function reconcileCatalogWithStatic(): Promise<void> {
  try {
    const entries = Object.values(INTEGRATIONS).map(i => ({
      slug: i.slug,
      displayName: i.displayName,
      description: i.description,
      iconifyIcon: i.iconifyIcon,
      fallbackIcon: i.fallbackIcon,
      category: i.category,
      authType: i.authType,
      isAvailable: 1,
      sortOrder: 100,
      catalogVersion: 1,
    }));

    await upsertCatalog(entries);
    logger.debug(`[CatalogReconciler] Reconciled ${entries.length} entries from INTEGRATIONS`);
  } catch (error) {
    logger.warn('[CatalogReconciler] Failed to reconcile catalog with static:', error);
  }
}
