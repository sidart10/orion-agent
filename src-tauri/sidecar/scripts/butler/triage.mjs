#!/usr/bin/env node
/**
 * triage.mjs — Batch inbox scoring with context
 *
 * Reads all files from ~/Orion/Inbox/, extracts metadata, queries memory
 * for related context, and returns scored items with suggested PARA destinations.
 *
 * Usage:
 *   node scripts/butler/triage.mjs --format json
 *   node scripts/butler/triage.mjs --format json --limit 10
 */
import { readFileSync, statSync } from 'node:fs';
import { join, basename } from 'node:path';
import { openDb } from './lib/db.mjs';
import { scanInbox, scanProjects, scanAreas, INBOX_DIR } from './lib/para.mjs';
import { outputJson, outputError, parseArgs } from './lib/format.mjs';

const args = parseArgs(process.argv);
const limit = args.limit ? parseInt(args.limit, 10) : 50;

function extractDateFromFilename(filename) {
  const m = filename.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

function daysSince(dateStr) {
  if (!dateStr) return null;
  try {
    const d = new Date(dateStr);
    return Math.floor((Date.now() - d.getTime()) / (1000 * 60 * 60 * 24));
  } catch { return null; }
}

function extractKeywords(text) {
  const words = text.toLowerCase().split(/[\s,.:;!?()[\]{}"'`/\\-]+/);
  const stopwords = new Set([
    'the', 'and', 'for', 'with', 'from', 'this', 'that', 'are', 'was', 'not',
    'but', 'all', 'can', 'will', 'would', 'could', 'should', 'has', 'have',
    'been', 'had', 'you', 'your', 'they', 'their', 'our', 'just', 'more',
  ]);
  return [...new Set(words.filter(w => w.length >= 3 && !stopwords.has(w)))];
}

function matchEntities(keywords, projects, areas) {
  const matches = { projects: [], areas: [] };

  for (const proj of projects) {
    const projKeywords = [
      ...proj.name.toLowerCase().split(/[\s-]+/),
      proj.slug,
      ...(proj.tags || []),
    ];
    const overlap = keywords.filter(k => projKeywords.some(pk => pk.includes(k) || k.includes(pk)));
    if (overlap.length > 0) {
      matches.projects.push({ name: proj.name, slug: proj.slug, matchedKeywords: overlap });
    }
  }

  for (const area of areas) {
    const areaKeywords = [
      ...area.name.toLowerCase().split(/[\s-]+/),
      area.slug,
    ];
    const overlap = keywords.filter(k => areaKeywords.some(ak => ak.includes(k) || k.includes(ak)));
    if (overlap.length > 0) {
      matches.areas.push({ name: area.name, slug: area.slug, matchedKeywords: overlap });
    }
  }

  return matches;
}

function suggestDestination(matches) {
  if (matches.projects.length > 0) {
    return { type: 'project', name: matches.projects[0].name, slug: matches.projects[0].slug };
  }
  if (matches.areas.length > 0) {
    return { type: 'area', name: matches.areas[0].name, slug: matches.areas[0].slug };
  }
  return { type: 'inbox', name: 'Keep in Inbox', slug: null };
}

try {
  const inboxItems = scanInbox();
  const projects = scanProjects();
  const areas = scanAreas();

  // Try to get memory context
  let memoryContext = [];
  try {
    const db = openDb();
    memoryContext = db
      .prepare(
        `SELECT text, memory_type FROM memory_chunks
         WHERE source = 'learning'
         ORDER BY created_at DESC LIMIT 20`
      )
      .all();
    db.close();
  } catch {
    // DB unavailable
  }

  const items = inboxItems.slice(0, limit).map(item => {
    let content = '';
    try {
      const fullPath = join(INBOX_DIR, item.slug);
      content = readFileSync(fullPath, 'utf-8').slice(0, 1000); // First 1KB
    } catch { /* file unreadable */ }

    const fileDate = extractDateFromFilename(item.slug);
    const age = daysSince(fileDate);
    const keywords = extractKeywords(item.name + ' ' + content);
    const entityMatches = matchEntities(keywords, projects, areas);
    const destination = suggestDestination(entityMatches);

    return {
      name: item.name,
      slug: item.slug,
      path: item.path,
      fileDate,
      ageDays: age,
      contentPreview: content.slice(0, 200),
      keywords: keywords.slice(0, 10),
      relatedProjects: entityMatches.projects,
      relatedAreas: entityMatches.areas,
      suggestedDestination: destination,
    };
  });

  // Sort by age (oldest first, as they need attention most)
  items.sort((a, b) => (b.ageDays || 0) - (a.ageDays || 0));

  outputJson({
    timestamp: new Date().toISOString(),
    totalInboxItems: inboxItems.length,
    processedCount: items.length,
    items,
  });
} catch (err) {
  outputError(err.message, 'TRIAGE_ERROR');
}
