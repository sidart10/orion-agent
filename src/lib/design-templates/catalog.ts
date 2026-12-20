import { parse as parseYaml } from 'yaml';

const FRONTMATTER_RE = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/;

const TEMPLATE_MODES = new Set(['prototype', 'deck', 'template']);
const FUNCTIONAL_MODES = new Set(['utility', 'design-system']);
const ARTIFACT_KINDS = new Set([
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

export type DesignTemplateSource = 'bundled' | 'user' | 'test';

export type DesignTemplateArtifactKind =
  | 'prototype'
  | 'live-artifact'
  | 'deck'
  | 'image'
  | 'video'
  | 'hyperframes'
  | 'audio'
  | 'document'
  | 'unknown';

export interface DesignTemplateOdMeta {
  mode: string | null;
  category: string | null;
  platform: string | null;
  scenario: string | null;
  featured: number | null;
  designSystem: {
    requires: boolean;
    generates: boolean;
    sections: unknown[];
  };
  craft: {
    requires: unknown[];
  };
  inputs: unknown[];
  parameters: unknown[];
  outputs: string[];
  capabilitiesRequired: string[];
  examplePrompt: string | null;
  preview: Record<string, unknown> | null;
  raw: Record<string, unknown>;
}

export interface DesignTemplateManifestEntry {
  slug: string;
  name?: string;
  description?: string;
  artifactKind?: DesignTemplateArtifactKind;
  mode?: string;
  featured?: number;
  previewUrl?: string;
  tags?: string[];
  status?: 'available' | 'hidden' | 'draft';
  includeInSlashCommands?: boolean;
}

export interface DesignTemplateManifest {
  version?: number;
  defaults?: {
    includeInSlashCommands?: boolean;
  };
  entries?: DesignTemplateManifestEntry[];
}

export interface DesignTemplateSourceEntry {
  slug: string;
  body: string;
  frontmatter?: Record<string, unknown> | null;
  source?: DesignTemplateSource;
  dir?: string;
}

export interface DesignTemplateRecord {
  slug: string;
  name: string;
  description: string;
  origin: 'design-template';
  source: DesignTemplateSource;
  dir?: string;
  body: string;
  mode: string | null;
  artifactKind: DesignTemplateArtifactKind;
  facets: {
    mode: string | null;
    artifactKind: DesignTemplateArtifactKind;
    platform: string | null;
    scenario: string | null;
    category: string | null;
  };
  featured: number | null;
  previewUrl: string | null;
  tags: string[];
  includeInSlashCommands: boolean;
  renderable: true;
  od: DesignTemplateOdMeta;
}

export function parseDesignTemplateFrontmatter(text: string): Record<string, unknown> | null {
  if (!text || typeof text !== 'string') return null;
  const match = text.match(FRONTMATTER_RE);
  if (!match) return null;

  try {
    const parsed = parseYaml(match[1]);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function normalizeDesignTemplateOdMeta(
  frontmatter: Record<string, unknown> | null,
): DesignTemplateOdMeta | null {
  const od = isRecord(frontmatter?.od) ? frontmatter.od : null;
  if (!od) return null;

  const designSystem = isRecord(od.design_system) ? od.design_system : {};
  const craft = isRecord(od.craft) ? od.craft : {};

  return {
    mode: stringOrNull(od.mode),
    category: stringOrNull(od.category),
    platform: stringOrNull(od.platform),
    scenario: stringOrNull(od.scenario),
    featured: finiteNumberOrNull(od.featured),
    designSystem: {
      requires: designSystem.requires === true,
      generates: designSystem.generates === true,
      sections: Array.isArray(designSystem.sections) ? designSystem.sections : [],
    },
    craft: {
      requires: Array.isArray(craft.requires) ? craft.requires : [],
    },
    inputs: Array.isArray(od.inputs) ? od.inputs : [],
    parameters: Array.isArray(od.parameters) ? od.parameters : [],
    outputs: normalizeStringList(od.outputs),
    capabilitiesRequired: normalizeStringList(od.capabilities_required ?? od.capabilitiesRequired),
    examplePrompt:
      localizedStringOrNull(od.example_prompt) ?? localizedStringOrNull(od.example_prompt_i18n),
    preview: isRecord(od.preview) ? od.preview : null,
    raw: od,
  };
}

export function isRenderableDesignTemplate(meta: DesignTemplateOdMeta | null): boolean {
  if (!meta) return false;

  const mode = slugifyFacet(meta.mode);
  if (mode && FUNCTIONAL_MODES.has(mode)) return false;
  if (mode && TEMPLATE_MODES.has(mode)) return true;

  return meta.outputs.some((output) =>
    ['html', 'artifact', 'prototype', 'deck', 'slides', 'image', 'video', 'audio'].includes(
      slugifyFacet(output),
    ),
  );
}

export function inferDesignTemplateArtifactKind(
  meta: DesignTemplateOdMeta,
  context: { slug?: string; name?: string; artifactKind?: string } = {},
): DesignTemplateArtifactKind {
  const explicit = normalizeArtifactKind(context.artifactKind);
  if (explicit) return explicit;

  const mode = slugifyFacet(meta.mode);
  const haystack = [
    context.slug,
    context.name,
    meta.scenario,
    meta.category,
    meta.platform,
    ...meta.outputs,
  ]
    .map((value) => slugifyFacet(value))
    .filter(Boolean)
    .join(' ');

  if (haystack.includes('hyperframes') || haystack.includes('html-video')) return 'hyperframes';
  if (haystack.includes('live-artifact') || haystack.includes('live-artifacts'))
    return 'live-artifact';
  if (mode === 'prototype') return 'prototype';
  if (mode === 'deck') return 'deck';
  if (mode === 'image' || haystack.includes(' image')) return 'image';
  if (mode === 'video' || haystack.includes(' video')) return 'video';
  if (mode === 'audio' || haystack.includes(' audio')) return 'audio';
  if (
    haystack.includes('report') ||
    haystack.includes('invoice') ||
    haystack.includes('document')
  ) {
    return 'document';
  }
  return 'unknown';
}

export function buildDesignTemplateRecord(
  entry: DesignTemplateSourceEntry,
  options: {
    manifestEntry?: DesignTemplateManifestEntry;
    defaults?: DesignTemplateManifest['defaults'];
  } = {},
): DesignTemplateRecord | null {
  if (!isValidSlug(entry.slug) || typeof entry.body !== 'string') return null;
  const manifestEntry = options.manifestEntry;
  if (manifestEntry?.status === 'hidden') return null;

  const frontmatter = entry.frontmatter ?? parseDesignTemplateFrontmatter(entry.body);
  const od = normalizeDesignTemplateOdMeta(frontmatter);
  if (!od || !isRenderableDesignTemplate(od)) return null;

  const name =
    manifestEntry?.name ?? localizedStringOrNull(frontmatter?.name) ?? titleizeSlug(entry.slug);
  const description =
    manifestEntry?.description ??
    localizedStringOrNull(frontmatter?.description) ??
    firstParagraph(entry.body) ??
    'Renderable design template.';
  const mode = manifestEntry?.mode ?? od.mode;
  const artifactKind = inferDesignTemplateArtifactKind(od, {
    slug: entry.slug,
    name,
    artifactKind: manifestEntry?.artifactKind,
  });
  const includeInSlashCommands =
    manifestEntry?.includeInSlashCommands ?? options.defaults?.includeInSlashCommands ?? false;

  return {
    slug: entry.slug,
    name,
    description,
    origin: 'design-template',
    source: entry.source ?? 'bundled',
    dir: entry.dir,
    body: entry.body,
    mode,
    artifactKind,
    facets: {
      mode,
      artifactKind,
      platform: od.platform,
      scenario: od.scenario,
      category: od.category,
    },
    featured: finiteNumberOrNull(manifestEntry?.featured) ?? od.featured,
    previewUrl: manifestEntry?.previewUrl ?? previewUrlFromOd(od.preview),
    tags: Array.isArray(manifestEntry?.tags)
      ? manifestEntry.tags.filter((tag) => typeof tag === 'string')
      : [],
    includeInSlashCommands,
    renderable: true,
    od,
  };
}

export function buildDesignTemplateCatalog(
  entries: DesignTemplateSourceEntry[],
  manifest: DesignTemplateManifest = {},
): DesignTemplateRecord[] {
  const manifestEntries = new Map<string, DesignTemplateManifestEntry>();
  for (const entry of manifest.entries ?? []) {
    if (isValidSlug(entry.slug)) manifestEntries.set(entry.slug, entry);
  }

  return entries
    .map((entry) =>
      buildDesignTemplateRecord(entry, {
        manifestEntry: manifestEntries.get(entry.slug),
        defaults: manifest.defaults,
      }),
    )
    .filter((record): record is DesignTemplateRecord => record !== null)
    .sort((a, b) => {
      const af = a.featured ?? Number.POSITIVE_INFINITY;
      const bf = b.featured ?? Number.POSITIVE_INFINITY;
      if (af !== bf) return af - bf;
      return a.name.localeCompare(b.name);
    });
}

export function parseDesignTemplateManifest(value: unknown): DesignTemplateManifest {
  if (!isRecord(value)) return { entries: [] };
  const defaults = isRecord(value.defaults)
    ? { includeInSlashCommands: value.defaults.includeInSlashCommands === true }
    : undefined;
  const entries = Array.isArray(value.entries)
    ? value.entries.flatMap((entry) => normalizeManifestEntry(entry))
    : [];
  return {
    version: finiteNumberOrNull(value.version) ?? undefined,
    defaults,
    entries,
  };
}

function normalizeManifestEntry(value: unknown): DesignTemplateManifestEntry[] {
  if (!isRecord(value) || !isValidSlug(value.slug)) return [];
  const artifactKind = normalizeArtifactKind(value.artifactKind);
  return [
    {
      slug: value.slug,
      name: stringOrUndefined(value.name),
      description: stringOrUndefined(value.description),
      artifactKind: artifactKind ?? undefined,
      mode: stringOrUndefined(value.mode),
      featured: finiteNumberOrNull(value.featured) ?? undefined,
      previewUrl: stringOrUndefined(value.previewUrl),
      tags: normalizeStringList(value.tags),
      status: normalizeStatus(value.status),
      includeInSlashCommands:
        typeof value.includeInSlashCommands === 'boolean'
          ? value.includeInSlashCommands
          : undefined,
    },
  ];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function stringOrUndefined(value: unknown): string | undefined {
  return stringOrNull(value) ?? undefined;
}

function localizedStringOrNull(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (!isRecord(value)) return null;
  const english = value.en;
  if (typeof english === 'string' && english.trim()) return english.trim();
  for (const candidate of Object.values(value)) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return null;
}

function finiteNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function normalizeStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((item) => {
      if (typeof item === 'string') return [item];
      if (!isRecord(item)) return [];
      return [item.type, item.kind, item.format, item.id].filter(
        (part): part is string => typeof part === 'string',
      );
    })
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizeStatus(value: unknown): DesignTemplateManifestEntry['status'] | undefined {
  return value === 'available' || value === 'hidden' || value === 'draft' ? value : undefined;
}

function normalizeArtifactKind(value: unknown): DesignTemplateArtifactKind | null {
  const normalized = slugifyFacet(value);
  return ARTIFACT_KINDS.has(normalized) ? (normalized as DesignTemplateArtifactKind) : null;
}

function previewUrlFromOd(preview: Record<string, unknown> | null): string | null {
  if (!preview) return null;
  return stringOrNull(preview.url) ?? stringOrNull(preview.src) ?? stringOrNull(preview.image);
}

function slugifyFacet(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function isValidSlug(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(value);
}

function titleizeSlug(slug: string): string {
  return slug
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function firstParagraph(markdown: string): string | null {
  for (const raw of markdown.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('---') || line.startsWith('#') || line.startsWith('>')) continue;
    if (/^[-*+]\s/.test(line)) continue;
    return line.replace(/\s+/g, ' ');
  }
  return null;
}
