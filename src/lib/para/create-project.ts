/**
 * Create Project — Orchestration Function
 *
 * Supports two modes:
 * 1. "Start from scratch" — creates vault dir + index.md + CLAUDE.md + DB row
 * 2. "Use existing folder" — same as above, plus stores external_path in index.md + DB
 *
 * The vault project dir is always created (even for external path projects)
 * because it holds index.md (frontmatter fence + body), CLAUDE.md, and task data.
 *
 * VAL-1C: fresh projects emit a single `index.md` manifest (frontmatter fence +
 * markdown body) — NOT a legacy `_meta.yaml`. Projects keep a separate
 * working-context `CLAUDE.md` (SDK auto-loads it in project mode).
 */

import { invoke } from '@tauri-apps/api/core'
import { writeTextFile } from '@tauri-apps/plugin-fs'
import { stringify as stringifyYaml } from 'yaml'
import { generateProjectId } from '@/lib/para/utils/ids'
import { slugify } from '@/lib/sdk/session-naming'
import { upsertProject } from '@/lib/para/queries/mutations'
import { findProjectByPath } from '@/lib/para/queries/projects'
import { getProjectsDir, isVaultActive } from '@/lib/path-service'

export interface CreateProjectInput {
  name: string
  description?: string
  priority: 'high' | 'medium' | 'low'
  areaId?: string
  deadline?: string
  /** For "use existing folder" mode */
  externalPath?: string
}

export interface CreateProjectResult {
  id: string
  slug: string
  path: string
  externalPath?: string
}

export async function createProject(input: CreateProjectInput): Promise<CreateProjectResult> {
  // Guard: vault root must be set — prevents writing to ~/Orion/ root
  if (!isVaultActive()) {
    throw new Error('No active vault — sign in before creating projects')
  }

  const id = generateProjectId()
  const slug = slugify(input.name)
  const projectsDir = getProjectsDir()
  const vaultProjectDir = [projectsDir, slug].join('/')
  const indexPath = [vaultProjectDir, 'index.md'].join('/')

  // 1. Check for duplicate slug.
  // `para_projects.path` is the bundle DIRECTORY path (`<dir>`). Fresh rows
  // (including this one) store the DIR, so detect duplicates against the dir.
  const existing = await findProjectByPath(vaultProjectDir)
  if (existing) {
    throw new Error(`A project with slug "${slug}" already exists`)
  }

  // 2. Create vault directory (always, even for external path projects)
  await invoke('para_create_directory', { path: vaultProjectDir })

  // 3. Build the index.md frontmatter (VAL-1C — single-manifest format).
  const now = new Date().toISOString()
  // OKF full fidelity (5.2c-c1/c2): emit `type: 'project'` (this creator only
  // makes projects) so the `index.md` is a valid OKF concept-doc, and `title`
  // ALONGSIDE `name` (additive — readers + the DB upsert use `name`; `title` is
  // canonical OKF). Mirrors the sidecar `buildMetaYaml` field set.
  const meta: Record<string, unknown> = {
    id,
    name: input.name.trim(),
    title: input.name.trim(),
    slug,
    type: 'project',
    status: 'active',
    priority: input.priority,
    created_at: now,
    updated_at: now,
  }
  if (input.description?.trim()) meta.description = input.description.trim()
  if (input.areaId) meta.area_id = input.areaId
  if (input.deadline) meta.deadline = input.deadline
  if (input.externalPath) {
    meta.external_path = input.externalPath
    meta.external_type = 'local'
  }

  // 4. Write index.md (frontmatter fence + minimal markdown body).
  //    `write_yaml_file` is extension-locked to .yaml/.yml, so the generic
  //    `writeTextFile` is used for the `.md` manifest (same write path the
  //    CLAUDE.md scaffold below uses — vault-bounded by the FS plugin scope).
  const indexBody = `# ${input.name.trim()}\n\n${input.description?.trim() ? `${input.description.trim()}\n` : ''}`
  const indexMd = `---\n${stringifyYaml(meta)}---\n${indexBody}`
  await writeTextFile(indexPath, indexMd)

  // 5. Write CLAUDE.md scaffold (projects keep a separate working-context file)
  const claudeMd = `# ${input.name}\n\n${input.description?.trim() || 'Project context for Orion.'}\n`
  await writeTextFile([vaultProjectDir, 'CLAUDE.md'].join('/'), claudeMd)

  // 6. Upsert to SQLite.
  // Persist the bundle DIRECTORY as `path` (the convergence target), NOT the
  // `_meta.yaml` FILE. `getProjectDir()` resolves both shapes to the same dir,
  // so legacy file-path rows keep working alongside fresh dir-path rows.
  await upsertProject({
    id,
    name: input.name.trim(),
    status: 'active',
    priority: input.priority,
    path: vaultProjectDir,
    deadline: input.deadline ?? null,
    areaId: input.areaId ?? null,
    metadata: null,
    heartbeatCadence: null,
    createdAt: now,
    updatedAt: now,
    externalPath: input.externalPath ?? null,
    externalType: input.externalPath ? 'local' : null,
  })

  return {
    id,
    slug,
    path: vaultProjectDir,
    externalPath: input.externalPath,
  }
}
