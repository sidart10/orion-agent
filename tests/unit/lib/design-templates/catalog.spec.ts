import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  buildDesignTemplateCatalog,
  buildDesignTemplateRecord,
  inferDesignTemplateArtifactKind,
  isRenderableDesignTemplate,
  normalizeDesignTemplateOdMeta,
  parseDesignTemplateFrontmatter,
  parseDesignTemplateManifest,
} from '../../../../src/lib/design-templates/catalog';
import {
  extractDesignTemplateIdFromPrompt,
  getDesignTemplate,
  inferDesignTemplateIdFromPrompt,
  listDesignTemplates,
  resolveDesignTemplateSectionForQuery,
} from '../../../../src-tauri/sidecar/design-templates/loader.mjs';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'orion-design-templates-'));
  tempDirs.push(dir);
  return dir;
}

function templateMarkdown(overrides = '') {
  return `---
name: Dashboard Template
description: Render an executive dashboard.
od:
  mode: prototype
  platform: desktop
  scenario: dashboards
  category: analytics
  featured: 20
  example_prompt_i18n:
    en: Build a quarterly metrics dashboard
  outputs:
    - html
  capabilities_required:
    - browser
  design_system:
    requires: true
    sections: [color, typography]
  craft:
    requires: [typography, density]
  inputs:
    - id: brief
      type: text
  parameters:
    - id: density
      type: slider
  preview:
    url: /previews/templates/dashboard-template.webp
${overrides}
---
# Dashboard Template

Use this template to render a dashboard artifact.
`;
}

function writeTemplate(root: string, slug: string, body: string) {
  const dir = join(root, slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), body, 'utf8');
}

function minimalTemplateOd(od: string) {
  return `---
name: Minimal Template
od:
${od}
---
# Minimal Template
`;
}

function namedTemplateMarkdown({
  name,
  description,
  triggers,
  mode = 'prototype',
  category = 'general',
}: {
  name: string;
  description: string;
  triggers: string[];
  mode?: string;
  category?: string;
}) {
  return `---
name: ${name}
description: ${JSON.stringify(description)}
triggers:
${triggers.map((trigger) => `  - ${JSON.stringify(trigger)}`).join('\n')}
od:
  mode: ${mode}
  platform: desktop
  category: ${category}
  outputs:
    - html
---
# ${name}

Render the ${name} artifact.
`;
}

describe('design-template catalog shaping', () => {
  it('loads catalog entries, preserves raw od metadata, and exposes artifact/mode facets', () => {
    const frontmatter = parseDesignTemplateFrontmatter(templateMarkdown());
    const od = normalizeDesignTemplateOdMeta(frontmatter);

    expect(od).toMatchObject({
      mode: 'prototype',
      platform: 'desktop',
      scenario: 'dashboards',
      category: 'analytics',
      designSystem: {
        requires: true,
        generates: false,
        sections: ['color', 'typography'],
      },
      craft: {
        requires: ['typography', 'density'],
      },
      outputs: ['html'],
      capabilitiesRequired: ['browser'],
      examplePrompt: 'Build a quarterly metrics dashboard',
    });
    expect(od!.raw).toMatchObject({
      parameters: [{ id: 'density', type: 'slider' }],
      preview: { url: '/previews/templates/dashboard-template.webp' },
    });

    const catalog = buildDesignTemplateCatalog(
      [{ slug: 'dashboard-template', body: templateMarkdown(), source: 'test' }],
      parseDesignTemplateManifest({
        defaults: { includeInSlashCommands: false },
        entries: [
          {
            slug: 'dashboard-template',
            name: 'Curated dashboard',
            artifactKind: 'prototype',
            featured: 1,
            tags: ['dashboard', 'analytics'],
          },
        ],
      }),
    );

    expect(catalog).toHaveLength(1);
    expect(catalog[0]).toMatchObject({
      slug: 'dashboard-template',
      name: 'Curated dashboard',
      origin: 'design-template',
      source: 'test',
      mode: 'prototype',
      artifactKind: 'prototype',
      includeInSlashCommands: false,
      renderable: true,
      facets: {
        mode: 'prototype',
        artifactKind: 'prototype',
        platform: 'desktop',
        scenario: 'dashboards',
        category: 'analytics',
      },
      tags: ['dashboard', 'analytics'],
    });
  });

  it('distinguishes functional skills from renderable templates and defaults slash visibility off', () => {
    const renderable = normalizeDesignTemplateOdMeta(
      parseDesignTemplateFrontmatter(templateMarkdown()),
    );
    expect(isRenderableDesignTemplate(renderable)).toBe(true);

    const utilityBody = `---
name: Audit Helper
od:
  mode: utility
  outputs: [html]
---
# Audit Helper
`;
    const utility = normalizeDesignTemplateOdMeta(parseDesignTemplateFrontmatter(utilityBody));
    expect(isRenderableDesignTemplate(utility)).toBe(false);
    expect(buildDesignTemplateRecord({ slug: 'audit-helper', body: utilityBody })).toBeNull();

    const mediaBody = `---
name: Poster Maker
od:
  mode: image
  outputs:
    - image
---
# Poster Maker
`;
    const mediaRecord = buildDesignTemplateRecord({ slug: 'poster-maker', body: mediaBody });
    expect(mediaRecord).toMatchObject({
      slug: 'poster-maker',
      artifactKind: 'image',
      includeInSlashCommands: false,
    });
  });

  it('fails closed for missing, malformed, hidden, or non-template entries', () => {
    expect(parseDesignTemplateFrontmatter('---\nod:\n  mode: [broken\n---\n# Broken')).toBeNull();
    expect(
      buildDesignTemplateRecord({ slug: 'missing-od', body: '---\nname: Plain\n---\n# Plain' }),
    ).toBeNull();
    expect(buildDesignTemplateRecord({ slug: '../bad', body: templateMarkdown() })).toBeNull();

    const hidden = buildDesignTemplateCatalog(
      [{ slug: 'dashboard-template', body: templateMarkdown() }],
      { entries: [{ slug: 'dashboard-template', status: 'hidden' }] },
    );
    expect(hidden).toEqual([]);
  });

  it('infers artifact kind from mode, outputs, and live-artifact/hyperframes facets', () => {
    const deck = normalizeDesignTemplateOdMeta(
      parseDesignTemplateFrontmatter(minimalTemplateOd('  mode: deck\n  outputs: [slides]\n')),
    )!;
    expect(inferDesignTemplateArtifactKind(deck, { slug: 'pitch-deck' })).toBe('deck');

    const live = normalizeDesignTemplateOdMeta(
      parseDesignTemplateFrontmatter(
        minimalTemplateOd('  mode: template\n  scenario: live-artifacts\n'),
      ),
    )!;
    expect(inferDesignTemplateArtifactKind(live, { slug: 'ops-live-artifact' })).toBe(
      'live-artifact',
    );

    const hyperframes = normalizeDesignTemplateOdMeta(
      parseDesignTemplateFrontmatter(
        minimalTemplateOd('  mode: template\n  outputs: [html-video]\n'),
      ),
    )!;
    expect(inferDesignTemplateArtifactKind(hyperframes, { slug: 'story-hyperframes' })).toBe(
      'hyperframes',
    );
  });
});

describe('sidecar design-template loader', () => {
  it('loads curated filesystem templates from prompts/design-templates style roots', () => {
    const root = makeTempDir();
    writeFileSync(
      join(root, 'index.json'),
      JSON.stringify({
        version: 1,
        defaults: { includeInSlashCommands: false },
        entries: [
          {
            slug: 'dashboard-template',
            name: 'Curated Dashboard',
            description: 'Curated catalog summary',
            artifactKind: 'prototype',
            featured: 1,
            previewUrl: '/previews/templates/dashboard-template.webp',
          },
          { slug: 'hidden-template', status: 'hidden' },
          { slug: '../bad', name: 'ignored' },
        ],
      }),
      'utf8',
    );
    writeTemplate(root, 'dashboard-template', templateMarkdown());
    writeTemplate(root, 'hidden-template', templateMarkdown());
    writeTemplate(root, 'plain-skill', '---\nname: Plain\n---\n# Plain\n');
    writeTemplate(
      root,
      'functional-skill',
      `---
name: Utility
od:
  mode: utility
---
# Utility
`,
    );

    const records = listDesignTemplates({ rootDir: root, source: 'test' });

    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      slug: 'dashboard-template',
      name: 'Curated Dashboard',
      description: 'Curated catalog summary',
      source: 'test',
      artifactKind: 'prototype',
      includeInSlashCommands: false,
      od: {
        raw: {
          platform: 'desktop',
          scenario: 'dashboards',
          capabilities_required: ['browser'],
        },
      },
    });
    expect(getDesignTemplate('dashboard-template', { rootDir: root, source: 'test' })!.slug).toBe(
      'dashboard-template',
    );
    expect(getDesignTemplate('../bad', { rootDir: root, source: 'test' })).toBeNull();
  });

  it('resolves explicit Studio template markers into an active template prompt section', () => {
    const root = makeTempDir();
    writeFileSync(
      join(root, 'index.json'),
      JSON.stringify({
        entries: [{ slug: 'dashboard-template', artifactKind: 'prototype', status: 'available' }],
      }),
      'utf8',
    );
    writeTemplate(root, 'dashboard-template', templateMarkdown());

    const prompt = 'Use design template "dashboard-template": build this';
    const section = resolveDesignTemplateSectionForQuery({ prompt, rootDir: root, source: 'test' });

    expect(extractDesignTemplateIdFromPrompt(prompt)).toBe('dashboard-template');
    expect(section).toContain('## Active design template');
    expect(section).toContain('dashboard-template');
    expect(section).toContain('Template root:');
    expect(section).toContain(
      'It controls structure, taxonomy, required sections, and output contract',
    );
    expect(section).toContain('# Dashboard Template');
  });

  it('infers active templates from Open Design trigger metadata when no marker is present', () => {
    const root = makeTempDir();
    writeFileSync(
      join(root, 'index.json'),
      JSON.stringify({
        entries: [
          { slug: 'dashboard', artifactKind: 'prototype', status: 'available' },
          { slug: 'saas-landing', artifactKind: 'prototype', status: 'available' },
          { slug: 'web-prototype', artifactKind: 'prototype', status: 'available' },
        ],
      }),
      'utf8',
    );
    writeTemplate(
      root,
      'dashboard',
      namedTemplateMarkdown({
        name: 'dashboard',
        description: 'Admin dashboard.',
        triggers: ['dashboard', 'analytics', 'control panel'],
        category: 'operations',
      }),
    );
    writeTemplate(
      root,
      'saas-landing',
      namedTemplateMarkdown({
        name: 'saas-landing',
        description: 'SaaS landing page.',
        triggers: ['saas landing', 'marketing page', 'product landing'],
        category: 'marketing',
      }),
    );
    writeTemplate(
      root,
      'web-prototype',
      namedTemplateMarkdown({
        name: 'web-prototype',
        description: 'Generic web prototype.',
        triggers: ['prototype', 'mockup', 'landing', 'marketing page', 'homepage'],
        category: 'design',
      }),
    );

    expect(
      inferDesignTemplateIdFromPrompt('Build an analytics dashboard for launch readiness', {
        rootDir: root,
        source: 'test',
      }),
    ).toBe('dashboard');
    expect(
      inferDesignTemplateIdFromPrompt('Create a marketing page for Orion Butler', {
        rootDir: root,
        source: 'test',
      }),
    ).toBe('saas-landing');
    expect(
      inferDesignTemplateIdFromPrompt('Make an Orion vs competitors comparison matrix', {
        rootDir: root,
        source: 'test',
      }),
    ).toBe('web-prototype');
    expect(
      inferDesignTemplateIdFromPrompt('Use design template "dashboard": make a marketing page', {
        rootDir: root,
        source: 'test',
      }),
    ).toBe('saas-landing');

    const section = resolveDesignTemplateSectionForQuery({
      prompt: 'Build an analytics dashboard for launch readiness',
      rootDir: root,
      source: 'test',
    });

    expect(section).toContain('## Active design template');
    expect(section).toContain('slug=dashboard');
  });

  it('keeps explicit Studio template markers ahead of inferred trigger matches', () => {
    const root = makeTempDir();
    writeFileSync(
      join(root, 'index.json'),
      JSON.stringify({
        entries: [
          { slug: 'dashboard', artifactKind: 'prototype', status: 'available' },
          { slug: 'saas-landing', artifactKind: 'prototype', status: 'available' },
        ],
      }),
      'utf8',
    );
    writeTemplate(
      root,
      'dashboard',
      namedTemplateMarkdown({
        name: 'dashboard',
        description: 'Admin dashboard.',
        triggers: ['dashboard'],
      }),
    );
    writeTemplate(
      root,
      'saas-landing',
      namedTemplateMarkdown({
        name: 'saas-landing',
        description: 'SaaS landing page.',
        triggers: ['marketing page'],
      }),
    );

    const section = resolveDesignTemplateSectionForQuery({
      prompt: 'Use design template "dashboard": make a marketing page for Orion',
      rootDir: root,
      source: 'test',
    });

    expect(section).toContain('slug=dashboard');
    expect(section).not.toContain('slug=saas-landing');
  });

  it('prefers scenario-specific templates over broad template hubs for the same trigger', () => {
    const root = makeTempDir();
    writeFileSync(
      join(root, 'index.json'),
      JSON.stringify({
        entries: [
          { slug: 'html-ppt', artifactKind: 'deck', status: 'available' },
          { slug: 'html-ppt-pitch-deck', artifactKind: 'deck', status: 'available' },
          { slug: 'magazine-ppt', artifactKind: 'deck', status: 'available' },
        ],
      }),
      'utf8',
    );
    writeTemplate(
      root,
      'html-ppt',
      namedTemplateMarkdown({
        name: 'html-ppt',
        description: 'Broad deck authoring hub.',
        triggers: ['deck', 'slides', 'pitch deck'],
        mode: 'deck',
      }),
    );
    writeTemplate(
      root,
      'magazine-ppt',
      namedTemplateMarkdown({
        name: 'magazine-ppt',
        description: 'A themed magazine deck.',
        triggers: ['deck'],
        mode: 'deck',
      }),
    );
    writeTemplate(
      root,
      'html-ppt-pitch-deck',
      namedTemplateMarkdown({
        name: 'html-ppt-pitch-deck',
        description: 'Investor pitch deck.',
        triggers: ['pitch deck', 'investor deck'],
        mode: 'deck',
      }),
    );

    expect(
      inferDesignTemplateIdFromPrompt('Make a pitch deck for Orion', {
        rootDir: root,
        source: 'test',
      }),
    ).toBe('html-ppt-pitch-deck');
    expect(
      inferDesignTemplateIdFromPrompt('Make a deck for Orion', { rootDir: root, source: 'test' }),
    ).toBe('html-ppt');
  });

  // Spec 9 Task 12 deleted the Claude prompt path; only Pi remains.
  it('keeps the Pi prompt paths on the shared template resolver', () => {
    const piSource = readFileSync(
      join(process.cwd(), 'src-tauri', 'sidecar', 'engine', 'pi-session-host.mjs'),
      'utf8',
    );
    const piPromptSource = readFileSync(
      join(process.cwd(), 'src-tauri', 'sidecar', 'engine', 'pi-system-prompt.mjs'),
      'utf8',
    );

    expect(piSource).toContain('resolveDesignTemplateSectionForQuery');
    expect(piPromptSource).toContain('designTemplateSection');
  });
});

describe('bundled design-template manifest safety', () => {
  it('keeps connector/research runtimes out of the available visual-template catalog', () => {
    const manifest = parseDesignTemplateManifest(
      JSON.parse(readFileSync('prompts/design-templates/index.json', 'utf8')),
    );
    const statusBySlug = new Map(manifest.entries?.map((entry) => [entry.slug, entry.status]));

    expect(statusBySlug.get('last30days')).toBe('hidden');
    expect(existsSync(join('prompts/design-templates', 'last30days'))).toBe(false);

    const visibleSlugs = new Set(
      manifest.entries
        ?.filter((entry) => entry.status !== 'hidden' && entry.status !== 'draft')
        .map((entry) => entry.slug),
    );

    for (const slug of visibleSlugs) {
      const body = readFileSync(join('prompts/design-templates', slug, 'SKILL.md'), 'utf8');
      expect(body).not.toMatch(
        /Chrome cookie extraction|Safari binary cookie|AUTH_TOKEN\/CT0|BIRD_DISABLE_BROWSER_COOKIES|browser cookie lookup/i,
      );
    }
  });

  it('keeps renderable recipes in resources instead of duplicating them as skills', () => {
    const resourceOnlySlugs = [
      'blog-post',
      'dashboard',
      'data-report',
      'finance-report',
      'html-ppt-pitch-deck',
      'invoice',
      'kanban-board',
      'meeting-notes',
      'saas-landing',
      'weekly-update',
    ];

    for (const slug of resourceOnlySlugs) {
      expect(existsSync(join('prompts/design-templates', slug, 'SKILL.md'))).toBe(true);
      expect(existsSync(join('prompts/skills', slug))).toBe(false);
    }
  });
});
