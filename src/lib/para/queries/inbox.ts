/**
 * PARA Inbox Queries
 *
 * Inbox item queries + filesystem scanner for unreconciled files.
 */

import { db } from '@/db';
import type { ParaInboxItem } from '@/db/schema';
import { logger } from '@/lib/logger';
import { readDir, stat } from '@tauri-apps/plugin-fs';
import { getInboxDir } from '@/lib/path-service';

/** Get unprocessed inbox items ordered by creation date */
export async function getUnprocessedInboxItems(): Promise<ParaInboxItem[]> {
  try {
    return await db.select<ParaInboxItem>(
      `SELECT * FROM para_inbox_items WHERE processed = 0 ORDER BY created_at DESC`
    );
  } catch (error) {
    logger.error('[PARA] Failed to fetch unprocessed inbox items:', error);
    return [];
  }
}

// Files to skip when scanning the Inbox directory
const INBOX_SKIP = new Set(['_queue.yaml', '_meta.yaml', 'tasks.yaml', '.DS_Store'])

/**
 * Scan the Inbox directory on disk and return synthetic ParaInboxItem records
 * for files not yet in the database. This bridges the gap where files are
 * dropped into Inbox/ but the para-reconciler hasn't created DB records.
 */
export async function scanInboxDirectory(): Promise<ParaInboxItem[]> {
  try {
    const inboxDir = getInboxDir()
    const entries = await readDir(inboxDir)
    const now = new Date().toISOString()
    const items: ParaInboxItem[] = []

    for (const entry of entries) {
      // Skip directories (like items/), hidden files, and known config files
      if (entry.isDirectory) continue
      if (entry.name.startsWith('.')) continue
      if (INBOX_SKIP.has(entry.name)) continue

      const filePath = `${inboxDir}/${entry.name}`
      const ext = entry.name.split('.').pop()?.toLowerCase() ?? ''

      // Detect type from extension
      let type: 'capture' | 'note' | 'reference' = 'capture'
      if (['md', 'txt'].includes(ext)) type = 'note'
      if (['yaml', 'yml', 'json'].includes(ext)) type = 'reference'

      // Get file mtime for sorting
      let mtime: number | null = null
      try {
        const fileStat = await stat(filePath)
        mtime = fileStat.mtime ? Math.floor(new Date(fileStat.mtime).getTime() / 1000) : null
      } catch {
        // stat may fail for some files — skip mtime
      }

      items.push({
        id: `inbox_fs_${entry.name}`,
        type,
        source: 'filesystem',
        priorityScore: null,
        processed: 0,
        path: filePath,
        metadata: JSON.stringify({ title: entry.name }),
        createdAt: now,
        updatedAt: now,
        fileMtime: mtime,
        syncedAt: null,
      })
    }

    return items
  } catch (error) {
    logger.error('[PARA] Failed to scan inbox directory:', error)
    return []
  }
}

/** Get a single inbox item by ID */
export async function getInboxItemById(id: string): Promise<ParaInboxItem | null> {
  try {
    const results = await db.select<ParaInboxItem>(
      `SELECT * FROM para_inbox_items WHERE id = ?`, [id]
    );
    return results[0] ?? null;
  } catch (error) {
    logger.error(`[PARA] Failed to fetch inbox item ${id}:`, error);
    return null;
  }
}
