/**
 * Product Launch Template
 *
 * Pre-configured project structure for coordinating a product or feature launch.
 * Includes folders for research, assets, marketing, and engineering coordination.
 *
 * @module lib/templates/definitions/product-launch
 */

import type { TemplateDefinition } from '../types'

export const productLaunchTemplate: TemplateDefinition = {
  id: 'product-launch',
  name: 'Product Launch',
  description: 'Coordinate a product or feature launch from research to go-live.',
  icon: 'Rocket',
  folders: [
    { path: 'Resources/research', purpose: 'Market research, competitor analysis, user feedback' },
    { path: 'Resources/assets', purpose: 'Design files, screenshots, brand materials' },
    { path: 'Areas/marketing', purpose: 'Launch messaging, campaigns, press materials' },
    { path: 'Areas/engineering', purpose: 'Technical specs, architecture notes, rollout plan' },
  ],
  sampleClaudeMd: `# Product Launch

This project coordinates a product launch. When working here, focus on:

- **Timeline awareness**: Always consider launch deadlines when suggesting next steps.
- **Cross-team coordination**: Marketing, engineering, and design all contribute. Reference materials from each area.
- **Risk identification**: Flag potential blockers early — technical risks, market timing, resource gaps.
- **Messaging consistency**: Keep launch messaging aligned across all materials in Areas/marketing.

When asked to draft content, use a professional but approachable tone. Prioritize clarity over jargon.
`,
  suggestedSkills: [
    'web-research',
    'document-drafting',
    'task-management',
  ],
}
