/**
 * PARA Contact Queries
 *
 * Contact queries.
 */

import { db } from '@/db';
import type { ParaContact } from '@/db/schema';
import { logger } from '@/lib/logger';

/** Get all contacts ordered by name */
export async function getContacts(): Promise<ParaContact[]> {
  try {
    return await db.select<ParaContact>(
      `SELECT * FROM para_contacts ORDER BY name ASC`
    );
  } catch (error) {
    logger.error('[PARA] Failed to fetch contacts:', error);
    return [];
  }
}

/** Get a single contact by ID */
export async function getContactById(id: string): Promise<ParaContact | null> {
  try {
    const results = await db.select<ParaContact>(
      `SELECT * FROM para_contacts WHERE id = ?`, [id]
    );
    return results[0] ?? null;
  } catch (error) {
    logger.error(`[PARA] Failed to fetch contact ${id}:`, error);
    return null;
  }
}
