import manifest from '../../../prompts/design-templates/index.json';
import type { DesignTemplateArtifactKind, DesignTemplateRecord } from './catalog';

const ARTIFACT_KINDS = new Set<DesignTemplateArtifactKind>([
  'prototype',
  'live-artifact',
  'deck',
  'image',
  'video',
  'hyperframes',
  'audio',
  'document',
  'unknown',
]);

function artifactKind(value: unknown): DesignTemplateArtifactKind {
  return typeof value === 'string' && ARTIFACT_KINDS.has(value as DesignTemplateArtifactKind)
    ? (value as DesignTemplateArtifactKind)
    : 'unknown';
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];
}

function finiteNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function isValidSlug(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(value);
}

function buildBundledRecord(entry: (typeof manifest.entries)[number]): DesignTemplateRecord | null {
  if (!isValidSlug(entry.slug)) return null;
  if (entry.status === 'hidden' || entry.status === 'draft') return null;

  const kind = artifactKind(entry.artifactKind);
  const mode = stringOrNull(entry.mode);
  const tags = stringList(entry.tags);
  const previewUrl = 'previewUrl' in entry ? entry.previewUrl : null;

  return {
    slug: entry.slug,
    name: stringOrNull(entry.name) ?? entry.slug,
    description: stringOrNull(entry.description) ?? 'Renderable design template.',
    origin: 'design-template',
    source: 'bundled',
    body: '',
    mode,
    artifactKind: kind,
    facets: {
      mode,
      artifactKind: kind,
      platform: null,
      scenario: null,
      category: kind,
    },
    featured: finiteNumberOrNull(entry.featured),
    previewUrl: stringOrNull(previewUrl),
    tags,
    includeInSlashCommands: entry.includeInSlashCommands === true,
    renderable: true,
    od: {
      mode,
      category: kind,
      platform: null,
      scenario: null,
      featured: finiteNumberOrNull(entry.featured),
      designSystem: {
        requires: false,
        generates: false,
        sections: [],
      },
      craft: {
        requires: [],
      },
      inputs: [],
      parameters: [],
      outputs: [kind],
      capabilitiesRequired: [],
      examplePrompt: null,
      preview: null,
      raw: {
        mode,
        category: kind,
        outputs: [kind],
      },
    },
  };
}

export const BUNDLED_DESIGN_TEMPLATE_RECORDS: DesignTemplateRecord[] = manifest.entries.flatMap(
  (entry) => {
    const record = buildBundledRecord(entry);
    return record ? [record] : [];
  },
);
