/**
 * updateProject — Frontend mutation for project field updates
 *
 * Builds a dynamic parameterized SQL UPDATE from a partial update object,
 * then does best-effort _meta.yaml writeback. DB is source of truth.
 */

import { db } from '@/db';
import { logger } from '@/lib/logger';
import { getProjectById } from '@/lib/para/queries/projects';
import { readTextFile, writeTextFile, exists } from '@tauri-apps/plugin-fs';
import { stringify } from 'yaml';
import { readManifest } from '@/lib/para/manifest-frontmatter';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ProjectUpdate {
  name?: string;
  status?: 'active' | 'paused' | 'completed' | 'cancelled' | 'archived';
  priority?: 'high' | 'medium' | 'low';
  deadline?: string | null;
  areaId?: string | null;
  description?: string | null;
  tags?: string | null;
  owner?: string | null;
  goal?: string | null;
  startDate?: string | null;
  estimatedCompletion?: string | null;
  progress?: number | null;
}

// ---------------------------------------------------------------------------
// Column allowlist — camelCase key → snake_case column
// ---------------------------------------------------------------------------

const COLUMN_MAP: Record<keyof ProjectUpdate, string> = {
  name: 'name',
  status: 'status',
  priority: 'priority',
  deadline: 'deadline',
  areaId: 'area_id',
  description: 'description',
  tags: 'tags',
  owner: 'owner',
  goal: 'goal',
  startDate: 'start_date',
  estimatedCompletion: 'estimated_completion',
  progress: 'progress',
} as const;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Tolerant `exists` — never throws (e.g. when the FS plugin is unavailable). */
async function safeExists(path: string): Promise<boolean> {
  try {
    return await exists(path);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Mutation
// ---------------------------------------------------------------------------

export async function updateProject(
  projectId: string,
  updates: ProjectUpdate,
): Promise<void> {
  // Build SET clauses from the allowlisted fields
  const setClauses: string[] = [];
  const params: unknown[] = [];

  for (const [key, value] of Object.entries(updates)) {
    if (value === undefined) continue;

    const column = COLUMN_MAP[key as keyof ProjectUpdate];
    if (!column) continue; // skip unknown keys — defensive

    setClauses.push(`${column} = ?`);
    params.push(value);
  }

  // Nothing to update
  if (setClauses.length === 0) return;

  // Always bump updated_at
  setClauses.push("updated_at = datetime('now')");

  const sql = `UPDATE para_projects SET ${setClauses.join(', ')} WHERE id = ?`;
  params.push(projectId);

  await db.execute(sql, params);

  // Best-effort manifest writeback (both formats: index.md OR _meta.yaml)
  try {
    const project = await getProjectById(projectId);
    if (project?.path) {
      // project.path points to the manifest FILE (legacy: <dir>/_meta.yaml).
      // During the migration window the entity dir may carry the new index.md
      // instead — prefer it when present so we round-trip the markdown body.
      const entityDir = project.path.replace(/\/(?:_meta\.yaml|index\.md)$/, '');
      const indexPath = `${entityDir}/index.md`;
      let manifestPath: string;
      if (await safeExists(indexPath)) {
        manifestPath = indexPath;
      } else if (project.path.endsWith('/_meta.yaml') || project.path.endsWith('/index.md')) {
        manifestPath = project.path;
      } else {
        manifestPath = `${project.path}/_meta.yaml`;
      }

      const content = await readTextFile(manifestPath);
      const { data, body, format } = readManifest(content);
      const meta: Record<string, unknown> = data ?? {};

      // Merge the updates into the manifest metadata
      for (const [key, value] of Object.entries(updates)) {
        if (value === undefined) continue;
        meta[key] = value;
      }

      if (format === 'index.md') {
        // Re-attach the markdown body UNCHANGED behind a fresh frontmatter fence.
        const fm = stringify(meta).trimEnd();
        await writeTextFile(manifestPath, `---\n${fm}\n---\n${body}`);
      } else {
        // Legacy _meta.yaml (or unrecognized): whole-file YAML, no body.
        await writeTextFile(manifestPath, stringify(meta));
      }
    }
  } catch (err) {
    logger.error('[updateProject] manifest writeback failed:', err);
  }

  // Notify listeners
  window.dispatchEvent(new CustomEvent('para-entity-synced'));
}
