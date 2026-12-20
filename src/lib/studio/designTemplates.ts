import type { DesignTemplateArtifactKind, DesignTemplateRecord } from '@/lib/design-templates';

export { BUNDLED_DESIGN_TEMPLATE_RECORDS } from '@/lib/design-templates';

/**
 * Studio-facing view of a renderable resource.
 *
 * Design templates are resources, not skills: they do not have skill enablement,
 * slash-command invocation, or skill customization state. The runtime receives
 * the selected resource explicitly through the launch prompt and injects only
 * that template into the query context.
 */
export interface StudioDesignTemplate {
  slug: string;
  name: string;
  description: string;
  artifactKind: DesignTemplateArtifactKind;
  source: 'bundled' | 'user';
  examplePrompt?: string | null;
  facets: {
    mode?: string | null;
    category?: string | null;
    platform?: string | null;
    scenario?: string | null;
  };
  tags: string[];
}

export function getStudioDesignTemplates(
  catalogRecords: DesignTemplateRecord[] = [],
): StudioDesignTemplate[] {
  return catalogRecords
    .map((record) => ({
      slug: record.slug,
      name: record.name,
      description: record.description,
      artifactKind: record.artifactKind,
      source: record.source === 'user' ? ('user' as const) : ('bundled' as const),
      examplePrompt: record.od.examplePrompt,
      facets: {
        mode: record.facets.mode,
        category: record.facets.category,
        platform: record.facets.platform,
        scenario: record.facets.scenario,
      },
      tags: record.tags,
    }))
    .sort((a, b) => {
      if (a.source !== b.source) return a.source === 'user' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
}

export function buildDesignTemplateUsePrompt(template: StudioDesignTemplate): string {
  const prompt =
    template.examplePrompt?.trim() ||
    `Create a polished ${template.artifactKind.replace(/-/g, ' ')} from this resource.`;

  return `Use design template "${template.slug}": ${prompt}`;
}
