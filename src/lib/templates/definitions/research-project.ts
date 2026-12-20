/**
 * Research Project Template
 *
 * Pre-configured project structure for conducting structured research.
 * Includes folders for source papers, working notes, and collected data.
 *
 * @module lib/templates/definitions/research-project
 */

import type { TemplateDefinition } from '../types'

export const researchProjectTemplate: TemplateDefinition = {
  id: 'research-project',
  name: 'Research Project',
  description: 'Organize a research effort with structured notes, sources, and findings.',
  icon: 'BookOpen',
  folders: [
    { path: 'Resources/papers', purpose: 'Source documents, PDFs, articles, and references' },
    { path: 'Resources/notes', purpose: 'Working notes, summaries, and observations' },
    { path: 'Resources/data', purpose: 'Datasets, spreadsheets, and raw information' },
    { path: 'Areas/methodology', purpose: 'Research approach, frameworks, and criteria' },
  ],
  sampleClaudeMd: `# Research Project

This project supports a structured research effort. When working here, focus on:

- **Source rigor**: Always cite sources when referencing external information. Keep papers organized in Resources/papers.
- **Structured thinking**: Break complex topics into clear sub-questions. Use Resources/notes for incremental findings.
- **Methodology first**: Refer to Areas/methodology before starting new analysis to stay aligned with the research approach.
- **Synthesis over summary**: When asked to review materials, connect ideas across sources rather than summarizing individually.

When presenting findings, use clear headings and bullet points. Distinguish between established facts and working hypotheses.
`,
  suggestedSkills: [
    'web-research',
    'document-drafting',
    'data-analysis',
  ],
}
