/**
 * Client Engagement Template
 *
 * Pre-configured project structure for managing client work, deliverables,
 * and communications in a consulting or agency context.
 *
 * @module lib/templates/definitions/client-engagement
 */

import type { TemplateDefinition } from '../types'

export const clientEngagementTemplate: TemplateDefinition = {
  id: 'client-engagement',
  name: 'Client Engagement',
  description: 'Manage client deliverables, communications, and project strategy.',
  icon: 'Handshake',
  folders: [
    { path: 'Resources/deliverables', purpose: 'Final and draft deliverables for the client' },
    { path: 'Resources/communications', purpose: 'Meeting notes, email drafts, status updates' },
    { path: 'Areas/strategy', purpose: 'Engagement strategy, goals, success criteria' },
    { path: 'Areas/feedback', purpose: 'Client feedback, revision requests, approval records' },
  ],
  sampleClaudeMd: `# Client Engagement

This project manages a client relationship and its deliverables. When working here, focus on:

- **Professional tone**: All client-facing materials should be polished and clear. Avoid internal jargon.
- **Deliverable tracking**: Keep Resources/deliverables organized by version or date. Note what has been shared vs. what is in progress.
- **Proactive communication**: When drafting updates, anticipate client questions and address them.
- **Scope awareness**: Refer to Areas/strategy for engagement boundaries. Flag scope creep early.

When drafting client communications, be concise, respectful, and action-oriented. Always end with clear next steps.
`,
  suggestedSkills: [
    'document-drafting',
    'email-composition',
    'task-management',
  ],
}
