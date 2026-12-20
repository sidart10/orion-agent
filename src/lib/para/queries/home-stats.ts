/**
 * Home / Command-Center Stat Queries
 *
 * Read-only counts that feed the Command Center home stat-line and footer:
 *   - memory_files count  (the second-brain "N notes in memory" signal)
 *   - session_index count (non-archived sessions)
 *   - para_areas count    (life areas)
 *
 * `memory_files` has NO Drizzle schema table, so it is queried via raw SQL
 * (tauri-plugin-sql) through the same `db.select` escape hatch the other PARA
 * queries already use. Each count degrades to 0 on error — the home surface
 * shows a smaller honest number, never a thrown rejection.
 */

import { db } from '@/db';
import { logger } from '@/lib/logger';
import { ONBOARDING_PROJECT_ID } from '@/lib/onboarding/constants';

/** Footer/stat-line counts for the Command Center home. */
export interface HomeFooterStats {
  notes: number;
  sessions: number;
  areas: number;
}

const EMPTY_HOME_STATS: HomeFooterStats = { notes: 0, sessions: 0, areas: 0 };

/**
 * COUNT(*) of memory_files (the local second-brain index on the active vault's
 * orion.db). Returns 0 on any error (e.g. table absent on a fresh profile).
 */
export async function getMemoryFileCount(): Promise<number> {
  try {
    const [row] = await db.select<{ notes: number }>(
      `SELECT COUNT(*) AS notes FROM memory_files`
    );
    return row?.notes ?? 0;
  } catch (error) {
    logger.error('[PARA] Failed to count memory_files:', error);
    return 0;
  }
}

/**
 * COUNT(*) of non-archived session_index rows. Returns 0 on error.
 */
export async function getSessionCount(): Promise<number> {
  try {
    const [row] = await db.select<{ sessions: number }>(
      `SELECT COUNT(*) AS sessions FROM session_index WHERE is_archived = 0`
    );
    return row?.sessions ?? 0;
  } catch (error) {
    logger.error('[PARA] Failed to count sessions:', error);
    return 0;
  }
}

/**
 * COUNT(*) of para_areas (life areas). Returns 0 on error.
 */
export async function getAreaCount(): Promise<number> {
  try {
    const [row] = await db.select<{ areas: number }>(
      `SELECT COUNT(*) AS areas FROM para_areas`
    );
    return row?.areas ?? 0;
  } catch (error) {
    logger.error('[PARA] Failed to count para_areas:', error);
    return 0;
  }
}

/**
 * All three home stat counts. Each count is independently fault-tolerant
 * (degrades to 0) so a single bad table never zeroes the whole stat line.
 */
export async function getHomeFooterStats(): Promise<HomeFooterStats> {
  try {
    const [notes, sessions, areas] = await Promise.all([
      getMemoryFileCount(),
      getSessionCount(),
      getAreaCount(),
    ]);
    return { notes, sessions, areas };
  } catch (error) {
    logger.error('[PARA] Failed to fetch home footer stats:', error);
    return { ...EMPTY_HOME_STATS };
  }
}

export async function hasUserCreatedData(): Promise<boolean> {
  try {
    const [projectRow] = await db.select<{ count: number }>(
      `SELECT COUNT(*) AS count
       FROM para_projects
       WHERE id != ? AND (status IS NULL OR status != ?)`,
      [ONBOARDING_PROJECT_ID, 'archived'],
    );
    if ((projectRow?.count ?? 0) > 0) return true;

    const [taskRow] = await db.select<{ count: number }>(
      `SELECT COUNT(*) AS count FROM para_tasks
       WHERE is_archived = 0 AND (project_id IS NULL OR project_id != ?)`,
      [ONBOARDING_PROJECT_ID],
    );
    if ((taskRow?.count ?? 0) > 0) return true;

    const [jobRow] = await db.select<{ count: number }>(
      `SELECT COUNT(*) AS count FROM cron_jobs WHERE created_by = 'user'`,
    );
    if ((jobRow?.count ?? 0) > 0) return true;

    return (await getSessionCount()) > 0;
  } catch (error) {
    logger.error('[PARA] Failed to compute user-created-data predicate:', error);
    return true;
  }
}
