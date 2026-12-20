/**
 * Content Calendar Template
 *
 * Pre-configured project structure for managing an editorial or content pipeline.
 * Includes folders for drafts, media assets, and editorial planning.
 *
 * @module lib/templates/definitions/content-calendar
 */

import type { TemplateDefinition } from '../types'

export const contentCalendarTemplate: TemplateDefinition = {
  id: 'content-calendar',
  name: 'Content Calendar',
  description: 'Plan and manage your editorial pipeline from ideas to publication.',
  icon: 'Calendar',
  folders: [
    { path: 'Resources/drafts', purpose: 'Work-in-progress articles, posts, and scripts' },
    { path: 'Resources/media', purpose: 'Images, videos, graphics for published content' },
    { path: 'Areas/editorial', purpose: 'Style guides, tone references, editorial standards' },
    { path: 'Areas/distribution', purpose: 'Channel strategy, posting schedules, analytics notes' },
  ],
  sampleClaudeMd: `# Content Calendar

This project manages an editorial content pipeline. When working here, focus on:

- **Voice consistency**: Follow the style guide in Areas/editorial. Match the established tone across all drafts.
- **Publishing cadence**: Be aware of deadlines and posting schedules in Areas/distribution.
- **Repurposing**: Suggest ways to adapt long-form content into shorter formats (social posts, summaries, highlights).
- **SEO awareness**: When drafting or reviewing content, consider keywords and readability naturally.

When asked to write, default to a conversational and engaging style unless the style guide says otherwise.
`,
  suggestedSkills: [
    'document-drafting',
    'web-research',
    'media-generation',
  ],
}
