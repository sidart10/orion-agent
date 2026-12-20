/**
 * Weekly Review Template
 *
 * Lightweight project structure for running a recurring weekly review process.
 * Includes folders for reflections and goal tracking.
 *
 * @module lib/templates/definitions/weekly-review
 */

import type { TemplateDefinition } from '../types'

export const weeklyReviewTemplate: TemplateDefinition = {
  id: 'weekly-review',
  name: 'Weekly Review',
  description: 'Run a structured weekly review to reflect, plan, and stay on track.',
  icon: 'ListChecks',
  folders: [
    { path: 'Resources/reflections', purpose: 'Weekly reflection entries and retrospectives' },
    { path: 'Areas/goals', purpose: 'Active goals, milestones, and progress tracking' },
  ],
  sampleClaudeMd: `# Weekly Review

This project supports a recurring weekly review practice. When working here, focus on:

- **Consistency**: Help maintain a regular review rhythm. Reference previous entries in Resources/reflections for continuity.
- **Honest assessment**: When reviewing the week, balance wins and challenges. Avoid sugarcoating.
- **Actionable next steps**: Every review should end with 2-3 concrete actions for the coming week.
- **Goal alignment**: Check progress against Areas/goals. Suggest adjustments if priorities have shifted.

When facilitating a review, ask about what went well, what was challenging, and what to focus on next.
`,
  suggestedSkills: [
    'task-management',
    'document-drafting',
  ],
}
