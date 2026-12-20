import { describe, expect, it } from 'vitest';

import { wrapWithLibraryTemplate } from '@/lib/canvas/html-artifact-template';
import { getDesignSystem } from '../../../../src-tauri/sidecar/design-systems/loader.mjs';
import { buildDesignSystemSection } from '../../../../src-tauri/sidecar/design-systems/inject.mjs';
import {
  getDesignTemplate,
  resolveDesignTemplateSectionForQuery,
} from '../../../../src-tauri/sidecar/design-templates/loader.mjs';

const CASES = [
  { designSystem: 'webflow', template: 'dashboard', label: 'Webflow dashboard' },
  { designSystem: 'linear-app', template: 'dashboard', label: 'Linear internal tool' },
  { designSystem: 'notion', template: 'finance-report', label: 'Notion report' },
  { designSystem: 'stripe', template: 'saas-landing', label: 'Landing page' },
  { designSystem: 'github', template: 'html-ppt-pitch-deck', label: 'Deck artifact' },
] as const;

describe('design-system and design-template end-to-end fixtures', () => {
  it.each(CASES)(
    '$label resolves brand, template, prompt layers, and preview tokens',
    (fixture) => {
      const system = getDesignSystem(fixture.designSystem);
      const template = getDesignTemplate(fixture.template);

      expect(system?.slug).toBe(fixture.designSystem);
      expect(system?.tokensCss).toContain(':root');
      expect(template?.slug).toBe(fixture.template);

      const designSystemSection = buildDesignSystemSection(system);
      const designTemplateSection = resolveDesignTemplateSectionForQuery({
        prompt: `Use design template "${fixture.template}": create the artifact.`,
      });

      expect(designSystemSection).toContain('## Active design system');
      expect(designSystemSection).toContain('## Active design system tokens');
      expect(designTemplateSection).toContain('## Active design template');
      expect(designTemplateSection).toContain(fixture.template);
      expect(designTemplateSection).toContain('It controls structure, taxonomy');

      const html = wrapWithLibraryTemplate(
        '<!doctype html><html><head><title>Fixture</title></head><body><main style="color: var(--accent); background: var(--bg)">Fixture</main></body></html>',
        false,
        {
          brand: {
            slug: system!.slug,
            name: system!.name,
            tokensCss: system!.tokensCss,
          },
        },
      );

      expect(html).toContain(`data-orion-design-system-tokens="${fixture.designSystem}"`);
      expect(html).toContain('var(--accent)');
      expect(html).not.toContain('<div id="root">');
    },
  );
});
