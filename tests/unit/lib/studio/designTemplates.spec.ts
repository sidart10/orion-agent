import { describe, expect, it } from 'vitest';

import {
  BUNDLED_DESIGN_TEMPLATE_RECORDS,
  buildDesignTemplateUsePrompt,
  getStudioDesignTemplates,
  type StudioDesignTemplate,
} from '@/lib/studio/designTemplates';

function template(overrides: Partial<StudioDesignTemplate> = {}): StudioDesignTemplate {
  return {
    slug: 'dashboard',
    name: 'Dashboard',
    description: 'Admin dashboard.',
    artifactKind: 'live-artifact',
    source: 'bundled',
    facets: {
      mode: 'prototype',
      category: 'analytics',
      platform: 'desktop',
      scenario: 'operations',
    },
    tags: ['dashboard'],
    ...overrides,
  };
}

describe('Studio design-template resources', () => {
  it('always includes the explicit design-template marker', () => {
    const prompt = buildDesignTemplateUsePrompt(template());
    expect(prompt).toContain('Use design template "dashboard"');
  });

  it('never launches through a skill slash command', () => {
    expect(buildDesignTemplateUsePrompt(template())).toMatch(/^Use design template "dashboard":/);
  });

  it('builds entries only from the resource catalog', () => {
    const resources = getStudioDesignTemplates(BUNDLED_DESIGN_TEMPLATE_RECORDS);
    const dataReport = resources.find((resource) => resource.slug === 'data-report');

    expect(dataReport).toMatchObject({
      name: 'Data Report',
      artifactKind: 'document',
      source: 'bundled',
    });
    expect(dataReport).not.toHaveProperty('useCommand');
    expect(dataReport).not.toHaveProperty('legacySkillName');
    expect(dataReport).not.toHaveProperty('enabled');
  });
});
