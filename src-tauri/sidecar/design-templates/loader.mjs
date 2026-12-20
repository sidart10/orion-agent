/**
 * Design-template registry loader (engine-agnostic).
 *
 * Design templates are renderable artifact recipes. They live under
 * prompts/design-templates instead of prompts/skills so importing 100+ template
 * bundles does not flood the normal slash-command skill list.
 */
import { existsSync, readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { parse as parseYaml } from 'yaml';
import { bundledPromptsDir } from '../lib/paths.mjs';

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

const TEMPLATE_INTENT_ALIASES = [
  {
    slug: 'saas-landing',
    phrases: ['landing page', 'product page', 'product marketing page', 'homepage'],
  },
  {
    slug: 'web-prototype',
    phrases: [
      'comparison page',
      'comparison matrix',
      'competitive comparison',
      'competitor comparison',
      'feature comparison',
      'feature by feature',
      'orion vs competitors',
      'vs competitors',
    ],
  },
  {
    slug: 'html-ppt',
    phrases: ['deck', 'slide deck', 'slides', 'presentation', 'ppt', 'keynote', 'slideshow'],
  },
  {
    slug: 'html-ppt-pitch-deck',
    phrases: [
      'pitch deck',
      'investor deck',
      'vc deck',
      'fundraising deck',
      'investor presentation',
      'fundraising presentation',
      'pitch presentation',
    ],
  },
  {
    slug: 'finance-report',
    phrases: ['business report', 'financial review'],
  },
];

const TEMPLATE_FALLBACK_PENALTY = new Map([
  ['html-ppt', -80],
  ['web-prototype', -80],
  ['live-artifact', -80],
]);

export function bundledDesignTemplatesDir() {
  return join(bundledPromptsDir(), 'design-templates');
}

export function parseDesignTemplateFrontmatter(text) {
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

export function normalizeDesignTemplateOdMeta(frontmatter) {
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

export function listDesignTemplates({
  rootDir = bundledDesignTemplatesDir(),
  source = 'bundled',
} = {}) {
  const { manifest, entries } = scanDesignTemplateLayer(rootDir, source);
  const bySlug = new Map();
  for (const entry of manifest.entries ?? []) {
    if (isValidSlug(entry.slug)) bySlug.set(entry.slug, entry);
  }

  return entries
    .map((entry) => buildRecord(entry, bySlug.get(entry.slug), manifest.defaults))
    .filter(Boolean)
    .sort((a, b) => {
      const af = a.featured ?? Number.POSITIVE_INFINITY;
      const bf = b.featured ?? Number.POSITIVE_INFINITY;
      if (af !== bf) return af - bf;
      return a.name.localeCompare(b.name);
    });
}

export function getDesignTemplate(
  slug,
  { rootDir = bundledDesignTemplatesDir(), source = 'bundled' } = {},
) {
  if (!isValidSlug(slug)) return null;
  return listDesignTemplates({ rootDir, source }).find((record) => record.slug === slug) ?? null;
}

export function extractDesignTemplateIdFromPrompt(prompt) {
  if (typeof prompt !== 'string' || !prompt.trim()) return null;
  const patterns = [
    /\buse\s+design\s+template\s+["'“”]?([a-z0-9][a-z0-9-]*)["'“”]?/i,
    /\bdesign\s+template\s*[:=]\s*["'“”]?([a-z0-9][a-z0-9-]*)["'“”]?/i,
    /\btemplate\s*[:=]\s*["'“”]?([a-z0-9][a-z0-9-]*)["'“”]?/i,
  ];
  for (const pattern of patterns) {
    const match = prompt.match(pattern);
    if (match && isValidSlug(match[1])) return match[1];
  }
  return null;
}

export function inferDesignTemplateIdFromPrompt(
  prompt,
  { rootDir = bundledDesignTemplatesDir(), source = 'bundled' } = {},
) {
  const normalizedPrompt = normalizeForInference(prompt);
  if (!normalizedPrompt) return null;

  const templates = listDesignTemplates({ rootDir, source });
  const aliasBySlug = new Map(TEMPLATE_INTENT_ALIASES.map((entry) => [entry.slug, entry.phrases]));
  const candidates = [];

  for (const template of templates) {
    let best = null;
    for (const phrase of getTemplateTriggerPhrases(template)) {
      const score = scoreInferencePhrase(normalizedPrompt, phrase, 1000);
      if (score > 0 && (!best || score > best.score)) {
        best = { score, phrase, source: 'trigger' };
      }
    }

    for (const phrase of aliasBySlug.get(template.slug) ?? []) {
      const score = scoreInferencePhrase(normalizedPrompt, phrase, 1200);
      if (score > 0 && (!best || score > best.score)) {
        best = { score, phrase, source: 'alias' };
      }
    }

    if (!best) continue;
    candidates.push({
      slug: template.slug,
      score: best.score + (TEMPLATE_FALLBACK_PENALTY.get(template.slug) ?? 0),
      phrase: best.phrase,
      source: best.source,
      featured: template.featured ?? Number.POSITIVE_INFINITY,
      name: template.name || template.slug,
    });
  }

  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.featured !== b.featured) return a.featured - b.featured;
    return a.name.localeCompare(b.name);
  });

  return candidates[0]?.slug ?? null;
}

export function buildDesignTemplateSection(template) {
  if (!template || !template.body || !template.body.trim()) return '';
  const facets = [
    `slug=${template.slug}`,
    template.mode ? `mode=${template.mode}` : null,
    template.artifactKind ? `artifactKind=${template.artifactKind}` : null,
    template.facets?.scenario ? `scenario=${template.facets.scenario}` : null,
    template.facets?.platform ? `platform=${template.facets.platform}` : null,
    template.facets?.category ? `category=${template.facets.category}` : null,
  ].filter(Boolean);

  const root = template.dir
    ? `\n\nTemplate root: \`${template.dir}\`. Resolve any relative assets or references from this folder.`
    : '';

  return (
    `## Active design template — ${template.name || template.slug}\n\n` +
    `This renderable Open Design template is selected for the current artifact. ` +
    `It controls structure, taxonomy, required sections, and output contract. ` +
    `The active design system controls brand token values, typography, spacing, and component styling. ` +
    `When they overlap, keep this template's structure and bind it to the active design-system tokens. ` +
    `Do not fall back to a generic layout when this template applies.\n\n` +
    `Template facets: ${facets.join('; ')}.${root}\n\n` +
    '```markdown\n' +
    template.body.trim() +
    '\n```'
  );
}

/**
 * @param {{ prompt?: string, templateId?: string|null, rootDir?: string, source?: string }} opts
 * @returns {string}
 */
export function resolveDesignTemplateSectionForQuery({
  prompt,
  templateId,
  rootDir,
  source = 'bundled',
} = {}) {
  const explicitSlug = templateId || extractDesignTemplateIdFromPrompt(prompt);
  const slug =
    explicitSlug ||
    inferDesignTemplateIdFromPrompt(prompt, {
      rootDir: rootDir || bundledDesignTemplatesDir(),
      source,
    });
  if (!slug) return '';
  const template = getDesignTemplate(slug, {
    rootDir: rootDir || bundledDesignTemplatesDir(),
    source,
  });
  return buildDesignTemplateSection(template);
}

export function readDesignTemplateManifest(rootDir) {
  const parsed = safeJson(join(rootDir, 'index.json'));
  return normalizeManifest(parsed);
}

export function scanDesignTemplateLayer(rootDir, source = 'bundled') {
  const manifest = readDesignTemplateManifest(rootDir);
  if (!rootDir || !existsSync(rootDir)) return { manifest, entries: [] };

  let dirents;
  try {
    dirents = readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return { manifest, entries: [] };
  }

  const entries = [];
  for (const dirent of dirents) {
    if (!dirent.isDirectory()) continue;
    if (dirent.name.startsWith('.') || dirent.name.startsWith('_')) continue;
    if (!isValidSlug(dirent.name)) continue;
    const dir = join(rootDir, dirent.name);
    const skillPath = join(dir, 'SKILL.md');
    const body = safeRead(skillPath);
    if (!body) continue;
    entries.push({
      slug: dirent.name,
      source,
      dir,
      body,
      frontmatter: parseDesignTemplateFrontmatter(body),
    });
  }

  return { manifest, entries };
}

function buildRecord(entry, manifestEntry, defaults = {}) {
  if (manifestEntry?.status === 'hidden') return null;
  const od = normalizeDesignTemplateOdMeta(entry.frontmatter);
  if (!isRenderable(od)) return null;

  const name =
    manifestEntry?.name ??
    localizedStringOrNull(entry.frontmatter?.name) ??
    titleizeSlug(entry.slug);
  const description =
    manifestEntry?.description ??
    localizedStringOrNull(entry.frontmatter?.description) ??
    firstParagraph(entry.body) ??
    'Renderable design template.';
  const mode = manifestEntry?.mode ?? od.mode;
  const artifactKind = inferArtifactKind(od, {
    slug: entry.slug,
    name,
    artifactKind: manifestEntry?.artifactKind,
  });
  const includeInSlashCommands =
    manifestEntry?.includeInSlashCommands ?? defaults.includeInSlashCommands ?? false;

  return {
    slug: entry.slug,
    name,
    description,
    origin: 'design-template',
    source: entry.source,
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

function normalizeManifest(value) {
  if (!isRecord(value)) return { entries: [] };
  const entries = Array.isArray(value.entries)
    ? value.entries.flatMap((entry) => normalizeManifestEntry(entry))
    : [];
  return {
    version: finiteNumberOrNull(value.version) ?? undefined,
    defaults: isRecord(value.defaults)
      ? { includeInSlashCommands: value.defaults.includeInSlashCommands === true }
      : undefined,
    entries,
  };
}

function normalizeManifestEntry(value) {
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
      status:
        value.status === 'available' || value.status === 'hidden' || value.status === 'draft'
          ? value.status
          : undefined,
      includeInSlashCommands:
        typeof value.includeInSlashCommands === 'boolean'
          ? value.includeInSlashCommands
          : undefined,
    },
  ];
}

function isRenderable(meta) {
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

function inferArtifactKind(meta, context = {}) {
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

function safeRead(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function safeJson(path) {
  const text = safeRead(path);
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function getTemplateTriggerPhrases(template) {
  const frontmatter = parseDesignTemplateFrontmatter(template.body);
  return normalizeStringList(frontmatter?.triggers);
}

function scoreInferencePhrase(normalizedPrompt, phrase, baseScore) {
  const normalizedPhrase = normalizeForInference(phrase);
  if (!normalizedPhrase) return 0;
  const compactLength = normalizedPhrase.replace(/\s+/g, '').length;
  if (compactLength < 3) return 0;
  if (!containsNormalizedPhrase(normalizedPrompt, normalizedPhrase)) return 0;

  const wordCount = normalizedPhrase.split(/\s+/).filter(Boolean).length;
  return baseScore + wordCount * 50 + Math.min(compactLength, 40);
}

function containsNormalizedPhrase(normalizedPrompt, normalizedPhrase) {
  if (/[\u4e00-\u9fff]/.test(normalizedPhrase)) {
    return normalizedPrompt.includes(normalizedPhrase);
  }
  const escaped = normalizedPhrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|\\s)${escaped}(?:\\s|$)`, 'u').test(normalizedPrompt);
}

function normalizeForInference(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['"“”‘’`]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function stringOrNull(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function stringOrUndefined(value) {
  return stringOrNull(value) ?? undefined;
}

function localizedStringOrNull(value) {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (!isRecord(value)) return null;
  if (typeof value.en === 'string' && value.en.trim()) return value.en.trim();
  for (const candidate of Object.values(value)) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return null;
}

function finiteNumberOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function normalizeStringList(value) {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((item) => {
      if (typeof item === 'string') return [item];
      if (!isRecord(item)) return [];
      return [item.type, item.kind, item.format, item.id].filter(
        (part) => typeof part === 'string',
      );
    })
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizeArtifactKind(value) {
  const normalized = slugifyFacet(value);
  return ARTIFACT_KINDS.has(normalized) ? normalized : null;
}

function previewUrlFromOd(preview) {
  if (!preview) return null;
  return stringOrNull(preview.url) ?? stringOrNull(preview.src) ?? stringOrNull(preview.image);
}

function slugifyFacet(value) {
  if (typeof value !== 'string') return '';
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function isValidSlug(value) {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(value);
}

function titleizeSlug(slug) {
  return slug
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function firstParagraph(markdown) {
  for (const raw of markdown.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('---') || line.startsWith('#') || line.startsWith('>')) continue;
    if (/^[-*+]\s/.test(line)) continue;
    return line.replace(/\s+/g, ' ');
  }
  return null;
}
