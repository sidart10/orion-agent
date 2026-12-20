import { basename, extname } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { splitFrontmatter } from '../para/manifest-frontmatter.mjs';

function firstString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

function titleFromFilename(path) {
  const raw = basename(path, extname(path));
  return raw
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function parseFrontmatter(text) {
  const { frontmatter } = splitFrontmatter(text);
  if (frontmatter) return frontmatter;
  return {};
}

function extractH1(text) {
  const match = String(text || '').match(/^#\s+(.+)$/m);
  return match?.[1]?.trim() || null;
}

function extractHtmlTitle(text) {
  const match = String(text || '').match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return match?.[1]?.replace(/\s+/g, ' ').trim() || null;
}

function extractFirstSentence(text) {
  const clean = String(text || '')
    .replace(/^---[\s\S]*?---\s*/m, '')
    .replace(/^#+\s+.*$/gm, '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join(' ')
    .slice(0, 240);
  return clean || null;
}

export function parseMetadataFromText(text, path) {
  const ext = extname(path).toLowerCase();
  const fm = ext === '.md' || ext === '.markdown' ? parseFrontmatter(text) : {};

  let yamlData = {};
  if ((ext === '.yaml' || ext === '.yml') && path.split('/').at(-1) !== '_meta.yaml') {
    try {
      const parsed = parseYaml(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) yamlData = parsed;
    } catch {
      yamlData = {};
    }
  }

  const title = firstString(
    fm.title,
    fm.name,
    yamlData.title,
    yamlData.name,
    ext === '.html' || ext === '.htm' ? extractHtmlTitle(text) : null,
    extractH1(text),
    titleFromFilename(path),
  );

  const description = firstString(
    fm.description,
    fm.summary,
    yamlData.description,
    yamlData.summary,
    extractFirstSentence(text),
  );

  return { title, description };
}

export function metadataFromPath(path) {
  return {
    title: titleFromFilename(path),
    description: null,
  };
}
