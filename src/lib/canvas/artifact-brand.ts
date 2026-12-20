import { logger } from '@/lib/logger'
import {
  getDesignSystemDefault,
  getDesignSystemTokens,
  getProjectDesignSystem,
} from '@/lib/ipc/design-systems'
import type { CanvasArtifactBrand } from '@/lib/canvas/html-artifact-template'

/**
 * Resolve the active design system for canvas artifact rendering.
 *
 * Precedence matches the sidecar prompt injection path:
 * project override -> vault house style -> no brand.
 */
export async function loadActiveArtifactBrand(
  projectDir: string | null,
): Promise<CanvasArtifactBrand | null> {
  try {
    const projectSlug = projectDir ? await getProjectDesignSystem(projectDir) : null
    const slug = projectSlug ?? await getDesignSystemDefault()
    if (!slug) return null

    const designSystem = await getDesignSystemTokens(slug)
    if (!designSystem) return null

    return {
      slug: designSystem.slug,
      name: designSystem.name,
      preview: designSystem.preview,
      tokensCss: designSystem.tokensCss,
    }
  } catch (err) {
    logger.warn('[Canvas] Failed to resolve active artifact brand', err)
    return null
  }
}
