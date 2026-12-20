/**
 * Project Templates
 *
 * Pre-configured PARA project templates that give users a productive
 * starting point. Each template includes folder structure, AI behavioral
 * context (CLAUDE.md), and suggested skills.
 *
 * @module lib/templates
 */

export type { TemplateDefinition, TemplateFolder } from './types'

export { productLaunchTemplate } from './definitions/product-launch'
export { contentCalendarTemplate } from './definitions/content-calendar'
export { researchProjectTemplate } from './definitions/research-project'
export { clientEngagementTemplate } from './definitions/client-engagement'
export { weeklyReviewTemplate } from './definitions/weekly-review'

import { productLaunchTemplate } from './definitions/product-launch'
import { contentCalendarTemplate } from './definitions/content-calendar'
import { researchProjectTemplate } from './definitions/research-project'
import { clientEngagementTemplate } from './definitions/client-engagement'
import { weeklyReviewTemplate } from './definitions/weekly-review'
import type { TemplateDefinition } from './types'

/** All available project templates, ordered by general utility */
export const TEMPLATES: TemplateDefinition[] = [
  productLaunchTemplate,
  contentCalendarTemplate,
  researchProjectTemplate,
  clientEngagementTemplate,
  weeklyReviewTemplate,
]
