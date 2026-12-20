#!/usr/bin/env node
/**
 * review.mjs — PARA health check for daily/weekly/monthly reviews
 *
 * Scans all PARA entities, flags issues, and returns a structured review
 * checklist ordered by urgency.
 *
 * Usage:
 *   node scripts/butler/review.mjs --type daily --format json
 *   node scripts/butler/review.mjs --type weekly --format json
 *   node scripts/butler/review.mjs --type monthly --format json
 */
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { scanProjects, scanAreas, scanInbox, RESOURCES_DIR, ARCHIVE_DIR, ORION_DIR } from './lib/para.mjs';
import { outputJson, outputError, parseArgs } from './lib/format.mjs';

const args = parseArgs(process.argv);
const reviewType = args.type || 'daily';

function countFiles(dir) {
  try {
    return readdirSync(dir).filter(f => !f.startsWith('.')).length;
  } catch { return 0; }
}

function daysSince(dateStr) {
  if (!dateStr) return null;
  try {
    return Math.floor((Date.now() - new Date(dateStr).getTime()) / (1000 * 60 * 60 * 24));
  } catch { return null; }
}

try {
  const projects = scanProjects();
  const areas = scanAreas();
  const inboxItems = scanInbox();

  const today = new Date();
  const activeProjects = projects.filter(p => p.status === 'active');
  const completedProjects = projects.filter(p => p.status === 'completed');
  const pausedProjects = projects.filter(p => p.status === 'paused' || p.status === 'on-hold');

  // Flags
  const flags = [];

  // Stale projects (14+ days without update)
  const staleProjects = activeProjects.filter(p => {
    const days = daysSince(p.updatedAt);
    return days !== null && days >= 14;
  });
  if (staleProjects.length > 0) {
    flags.push({
      type: 'stale_projects',
      severity: 'warning',
      count: staleProjects.length,
      items: staleProjects.map(p => ({ name: p.name, daysSinceUpdate: daysSince(p.updatedAt) })),
    });
  }

  // Approaching deadlines
  const approachingDeadlines = activeProjects.filter(p => {
    if (!p.deadline) return false;
    try {
      const daysUntil = Math.ceil((new Date(p.deadline) - today) / (1000 * 60 * 60 * 24));
      return daysUntil >= 0 && daysUntil <= 7;
    } catch { return false; }
  });
  if (approachingDeadlines.length > 0) {
    flags.push({
      type: 'approaching_deadlines',
      severity: approachingDeadlines.some(p => {
        const d = Math.ceil((new Date(p.deadline) - today) / (1000 * 60 * 60 * 24));
        return d <= 3;
      }) ? 'critical' : 'warning',
      count: approachingDeadlines.length,
      items: approachingDeadlines.map(p => ({
        name: p.name,
        deadline: p.deadline,
        daysUntil: Math.ceil((new Date(p.deadline) - today) / (1000 * 60 * 60 * 24)),
      })),
    });
  }

  // Completed not archived
  if (completedProjects.length > 0) {
    flags.push({
      type: 'completed_not_archived',
      severity: 'info',
      count: completedProjects.length,
      items: completedProjects.map(p => ({ name: p.name })),
    });
  }

  // Inbox backlog
  if (inboxItems.length > 10) {
    flags.push({
      type: 'inbox_backlog',
      severity: inboxItems.length > 20 ? 'warning' : 'info',
      count: inboxItems.length,
    });
  }

  // Build review sections based on type
  const sections = [];

  if (reviewType === 'daily' || reviewType === 'weekly' || reviewType === 'monthly') {
    sections.push({
      name: 'Inbox',
      itemCount: inboxItems.length,
      action: inboxItems.length > 0 ? 'Process or triage items' : 'Inbox clear',
    });
  }

  if (reviewType === 'daily' || reviewType === 'weekly' || reviewType === 'monthly') {
    sections.push({
      name: 'Active Projects',
      itemCount: activeProjects.length,
      items: activeProjects.map(p => ({
        name: p.name,
        status: p.status,
        deadline: p.deadline,
        daysSinceUpdate: daysSince(p.updatedAt),
      })),
    });
  }

  if (reviewType === 'weekly' || reviewType === 'monthly') {
    sections.push({
      name: 'Areas',
      itemCount: areas.length,
      items: areas.map(a => ({ name: a.name, slug: a.slug })),
      action: 'Review each area for active/paused projects',
    });

    sections.push({
      name: 'Paused Projects',
      itemCount: pausedProjects.length,
      items: pausedProjects.map(p => ({ name: p.name })),
      action: 'Resume, archive, or keep paused?',
    });
  }

  if (reviewType === 'monthly') {
    const resourceCount = countFiles(RESOURCES_DIR);
    const archiveCount = countFiles(ARCHIVE_DIR);

    sections.push({
      name: 'Resources',
      itemCount: resourceCount,
      action: 'Review resource collection for relevance',
    });

    sections.push({
      name: 'Archives',
      itemCount: archiveCount,
      action: 'Review recent archives, clean up if needed',
    });
  }

  // Suggested actions (ordered by urgency)
  const suggestedActions = [];
  for (const flag of flags.filter(f => f.severity === 'critical')) {
    suggestedActions.push({ action: `Address ${flag.type.replace(/_/g, ' ')}`, urgency: 'high' });
  }
  for (const flag of flags.filter(f => f.severity === 'warning')) {
    suggestedActions.push({ action: `Review ${flag.type.replace(/_/g, ' ')}`, urgency: 'medium' });
  }
  for (const flag of flags.filter(f => f.severity === 'info')) {
    suggestedActions.push({ action: `Consider ${flag.type.replace(/_/g, ' ')}`, urgency: 'low' });
  }

  outputJson({
    timestamp: new Date().toISOString(),
    reviewType,
    sections,
    flags,
    inboxBacklog: inboxItems.length,
    suggestedActions,
    summary: {
      activeProjects: activeProjects.length,
      pausedProjects: pausedProjects.length,
      completedProjects: completedProjects.length,
      areas: areas.length,
      inboxItems: inboxItems.length,
    },
  });
} catch (err) {
  outputError(err.message, 'REVIEW_ERROR');
}
