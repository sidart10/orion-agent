/**
 * Template Loader
 *
 * Applies a template definition to a newly created PARA project directory.
 * Creates subdirectories, writes CLAUDE.md with behavioral context, and
 * tags _meta.yaml with the template reference.
 *
 * This module is called AFTER the project has been created via createProject().
 * It enriches the existing project directory with the template's structure.
 *
 * @module lib/templates/loader
 */

import { mkdir, writeTextFile, readTextFile } from '@tauri-apps/plugin-fs'
import { parse, stringify } from 'yaml'
import type { TemplateDefinition } from './types'

/**
 * Apply a template to an existing project directory.
 *
 * Creates all template folders and writes the template's CLAUDE.md content,
 * replacing the default scaffold. Tags _meta.yaml with the template ID
 * so the source template is traceable.
 *
 * @param template - The template definition to apply
 * @param projectDir - Absolute path to the project directory (e.g., ~/Orion/vaults/{uid}/Projects/my-project)
 */
export async function applyTemplate(
  template: TemplateDefinition,
  projectDir: string,
): Promise<void> {
  // 1. Create each template folder
  for (const folder of template.folders) {
    const folderPath = [projectDir, folder.path].join('/')
    await mkdir(folderPath, { recursive: true })
  }

  // 2. Overwrite CLAUDE.md with template-specific behavioral context
  const claudeMdPath = [projectDir, 'CLAUDE.md'].join('/')
  await writeTextFile(claudeMdPath, template.sampleClaudeMd)

  // 3. Tag _meta.yaml with template_id (best-effort)
  const metaPath = [projectDir, '_meta.yaml'].join('/')
  try {
    const content = await readTextFile(metaPath)
    const meta = (parse(content) as Record<string, unknown>) || {}
    meta.template_id = template.id
    await writeTextFile(metaPath, stringify(meta))
  } catch {
    // _meta.yaml may not exist yet if called before createProject writes it.
    // Template is still fully applied via folders and CLAUDE.md.
  }
}
