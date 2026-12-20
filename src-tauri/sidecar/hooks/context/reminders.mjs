/**
 * Message classification and conditional reminders for the para-context-hook.
 *
 * Contains:
 * - classifyMessage: keyword-match user messages against PARA entities
 * - evaluateConditions: collect, prioritize, and cap reminder strings
 * - Constants: MAX_REMINDERS, REMINDER_PRIORITY, URGENT_DEADLINE_HOURS
 */

import { MIN_KEYWORD_LENGTH, STOPWORDS } from './constants.mjs';
import { renderReminder } from './rendering.mjs';
import {
  loadEntityClaudeMd,
  formatContactCard,
} from './entity-context.mjs';

// ---------------------------------------------------------------------------
// Message Classifier
// ---------------------------------------------------------------------------

/**
 * Classify a user message by matching against PARA entity keywords.
 *
 * @param {string} prompt - User's message
 * @param {Array} entities - Entity list from buildParaState()
 * @returns {Array<{entity: object, matchCount: number, confidence: string}>}
 */
export function classifyMessage(prompt, entities) {
  if (!prompt || entities.length === 0) return [];

  // Tokenize prompt into lowercase words
  const promptWords = new Set(
    prompt.toLowerCase()
      .split(/[\s,.:;!?()\[\]{}"'`\-/\\]+/)
      .filter(w => w.length >= MIN_KEYWORD_LENGTH && !STOPWORDS.has(w))
  );

  if (promptWords.size === 0) return [];

  const matches = [];

  for (const entity of entities) {
    if (entity.keywords.length === 0) continue;

    // Count how many of the entity's keywords appear in the prompt
    let matchCount = 0;
    for (const keyword of entity.keywords) {
      if (promptWords.has(keyword)) {
        matchCount++;
      }
    }

    // Also check for exact entity name (case-insensitive substring match)
    const promptLower = prompt.toLowerCase();
    const nameLower = entity.name.toLowerCase();
    if (nameLower.length >= MIN_KEYWORD_LENGTH && promptLower.includes(nameLower)) {
      matchCount = Math.max(matchCount, 3); // Treat exact name as high confidence
    }

    if (matchCount > 0) {
      let confidence;
      if (matchCount >= 3) confidence = 'high';
      else if (matchCount >= 2) confidence = 'medium';
      else confidence = 'low';

      matches.push({ entity, matchCount, confidence });
    }
  }

  // Sort by match count descending, return top matches
  matches.sort((a, b) => b.matchCount - a.matchCount);
  return matches;
}

// ---------------------------------------------------------------------------
// Conditional Reminders -- with throttling and priority ordering
// ---------------------------------------------------------------------------

export const MAX_REMINDERS = 4;
export const REMINDER_PRIORITY = [
  'deadline-urgent',              // 0 - highest
  'tasks-overdue',                // 1
  'deadline-approaching',         // 2
  'tasks-today',                  // 3
  'inbox-overflow',               // 4
  'review-due',                   // 5
  'stale-project',                // 6
  'stale-resource',               // 7
  'archive-suggestion',           // 8
  'classification-hint',          // 9
  'cross-link-hint',              // 10
  'knowledge-writeback',          // 11 - lowest
];

export const URGENT_DEADLINE_HOURS = 48;

/**
 * Evaluate conditions and return reminder strings to append.
 * Collects reminders as { priority, text } tuples, sorts by priority,
 * and returns at most MAX_REMINDERS items (text only).
 *
 * @param {object} state - PARA state from buildParaState()
 * @param {object} input - Hook input (prompt, sessionType, etc.)
 * @param {Array} classifications - Results from classifyMessage()
 * @returns {string[]} Reminder strings to append to additionalContext
 */
export function evaluateConditions(state, input, classifications) {
  /** @type {Array<{ priority: number, text: string }>} */
  const collected = [];

  if (!state.exists) return [];

  const today = new Date();

  // --- Urgent deadlines (< 48 hours) ---
  const urgentDeadlines = [];
  const nonUrgentDeadlines = [];

  for (const p of (state.approachingDeadlines || [])) {
    if (!p.deadline) continue;
    try {
      const deadlineDate = new Date(p.deadline);
      const hoursUntil = (deadlineDate - today) / (1000 * 60 * 60);
      const daysUntil = Math.ceil(hoursUntil / 24);
      if (hoursUntil >= 0 && hoursUntil <= URGENT_DEADLINE_HOURS) {
        urgentDeadlines.push({ ...p, _daysUntil: Math.max(0, daysUntil) });
      } else {
        nonUrgentDeadlines.push(p);
      }
    } catch {
      nonUrgentDeadlines.push(p);
    }
  }

  for (const p of urgentDeadlines) {
    const rendered = renderReminder('para-deadline-urgent', {
      PROJECT_NAME: p.name,
      DAYS_UNTIL: String(p._daysUntil),
    });
    if (rendered) {
      collected.push({ priority: REMINDER_PRIORITY.indexOf('deadline-urgent'), text: rendered });
    }
  }

  // --- Approaching deadlines (non-urgent, within 7 days) ---
  if (nonUrgentDeadlines.length > 0) {
    const list = nonUrgentDeadlines
      .map(p => `${p.name} (${p.deadline})`)
      .join(', ');
    const rendered = renderReminder('para-deadline-approaching', {
      DEADLINE_PROJECTS: list,
    });
    if (rendered) {
      collected.push({ priority: REMINDER_PRIORITY.indexOf('deadline-approaching'), text: rendered });
    }
  }

  // --- Overdue tasks ---
  if (state._taskSummary && state._taskSummary.overdue > 0) {
    const items = state._taskSummary.overdueItems;
    const summary = items.map(t => `"${t.title}" (due ${t.due_date})`).join(', ');
    const rendered = renderReminder('para-tasks-overdue', {
      OVERDUE_COUNT: String(state._taskSummary.overdue),
      OVERDUE_SUMMARY: summary || 'various tasks',
    });
    if (rendered) {
      collected.push({ priority: REMINDER_PRIORITY.indexOf('tasks-overdue'), text: rendered });
    }
  }

  // --- Today's tasks ---
  if (state._taskSummary && state._taskSummary.todayItems.length > 0) {
    const sessionType = input.sessionType || 'ad-hoc';
    if (sessionType === 'ad-hoc' || sessionType === 'daily') {
      const summary = state._taskSummary.todayItems.map(t => `"${t.title}"`).join(', ');
      const rendered = renderReminder('para-tasks-today', {
        TODAY_COUNT: String(state._taskSummary.todayItems.length),
        TODAY_SUMMARY: summary,
      });
      if (rendered) {
        collected.push({ priority: REMINDER_PRIORITY.indexOf('tasks-today'), text: rendered });
      }
    }
  }

  // --- Inbox overflow (> 10 items) ---
  if (state.inboxOverflow) {
    const rendered = renderReminder('para-inbox-overflow', {
      INBOX_COUNT: String(state.inboxCount),
    });
    if (rendered) {
      collected.push({ priority: REMINDER_PRIORITY.indexOf('inbox-overflow'), text: rendered });
    }
  }

  // --- Overdue reviews (with entity-specific variables and severity boost) ---
  const CADENCE_DAYS = { weekly: 7, monthly: 30, quarterly: 90 };
  const REVIEW_ITEMS_BY_TYPE = {
    project: 'status, progress toward milestones, upcoming deadlines',
    area: 'goals, ongoing commitments, recent updates',
    resource: 'relevance, accuracy, updates needed',
  };

  for (const e of (state.overdueReviews || []).slice(0, 2)) {
    const cadenceKey = (e.reviewCadence || '').toLowerCase().trim();
    const cadenceDays = CADENCE_DAYS[cadenceKey] || 30;
    const daysSinceReview = e._daysSinceReview ?? 0;
    const daysOverdue = Math.max(0, daysSinceReview - cadenceDays);

    const rendered = renderReminder('para-review-due', {
      REVIEW_TYPE: e.reviewCadence || 'periodic',
      ENTITY_NAME: e.name || 'unknown',
      ENTITY_TYPE: e.type || 'entity',
      LAST_REVIEW_DATE: e.updatedAt || 'unknown',
      DAYS_OVERDUE: String(daysOverdue),
      REVIEW_ITEMS: REVIEW_ITEMS_BY_TYPE[e.type] || 'status, progress, updates',
    });
    if (rendered) {
      // Severity-based priority boosting (capped at priority 2-3, NOT 0-1)
      // Default review-due priority = 7 (index in REMINDER_PRIORITY). Boost to 3 if >2x cadence, boost to 2 if >3x cadence.
      let priority = REMINDER_PRIORITY.indexOf('review-due');
      if (daysSinceReview > cadenceDays * 3) {
        priority = 2; // 'deadline-approaching' level — never higher than deadline-urgent (0) or tasks-overdue (1)
      } else if (daysSinceReview > cadenceDays * 2) {
        priority = 3; // 'tasks-today' level
      }
      collected.push({ priority, text: rendered });
    }
  }

  // --- Stale projects (14+ days without update) ---
  for (const p of (state.staleProjects || []).slice(0, 3)) {
    const rendered = renderReminder('para-stale-project', {
      PROJECT_NAME: p.name,
      DAYS_STALE: String(p._daysSinceUpdate),
    });
    if (rendered) {
      collected.push({ priority: REMINDER_PRIORITY.indexOf('stale-project'), text: rendered });
    }
  }

  // --- Completed but not archived ---
  for (const p of (state.completedNotArchived || []).slice(0, 2)) {
    const rendered = renderReminder('para-archive-suggestion', {
      PROJECT_NAME: p.name,
    });
    if (rendered) {
      collected.push({ priority: REMINDER_PRIORITY.indexOf('archive-suggestion'), text: rendered });
    }
  }

  // --- Classification hint --- only for medium/high confidence matches
  const significantMatches = (classifications || []).filter(
    m => m.confidence === 'high' || m.confidence === 'medium'
  );

  if (significantMatches.length > 0) {
    const top = significantMatches[0];
    const rendered = renderReminder('para-classification-hint', {
      ENTITY_TYPE: top.entity.type,
      ENTITY_NAME: top.entity.name,
      ENTITY_PATH: top.entity.path,
    });
    if (rendered) {
      collected.push({ priority: REMINDER_PRIORITY.indexOf('classification-hint'), text: rendered });
    }

    // Load entity CLAUDE.md for high confidence (non-inbox entities)
    if (top.confidence === 'high' && top.entity.type !== 'inbox') {
      const entityContent = loadEntityClaudeMd(top.entity.path);
      if (entityContent) {
        collected.push({
          priority: REMINDER_PRIORITY.indexOf('classification-hint'),
          text: `Entity knowledge (${top.entity.name}):\n${entityContent}`,
        });
      }
    }

    // Contact card injection: up to 2 contacts, ranked by updated_at DESC
    const contactMatches = significantMatches
      .filter(m => m.entity.type === 'contact')
      .sort((a, b) => {
        const aDate = a.entity.updatedAt ? new Date(a.entity.updatedAt).getTime() : 0;
        const bDate = b.entity.updatedAt ? new Date(b.entity.updatedAt).getTime() : 0;
        return bDate - aDate;
      })
      .slice(0, 2);

    for (const match of contactMatches) {
      const cardCtx = formatContactCard(match.entity);
      if (cardCtx) {
        collected.push({
          priority: REMINDER_PRIORITY.indexOf('classification-hint'),
          text: cardCtx,
        });
      }
    }

    // Write-back nudge: high-confidence match, after message #3
    if (top.confidence === 'high' && top.entity.type !== 'inbox') {
      const msgNum = parseInt(input.messageNumber, 10) || 0;
      if (msgNum >= 3) {
        const wbRendered = renderReminder('knowledge-writeback', {
          ENTITY_NAME: top.entity.name,
        });
        if (wbRendered) {
          collected.push({
            priority: REMINDER_PRIORITY.indexOf('knowledge-writeback'),
            text: wbRendered,
          });
        }
      }
    }
  }

  // --- Stale resources (90+ days without update) ---
  const STALE_RESOURCE_DAYS = 90;
  const staleResources = (state.resources || []).reduce((acc, r) => {
    if (!r.updatedAt) return acc;
    try {
      const updatedDate = new Date(r.updatedAt);
      const daysSince = Math.floor((today - updatedDate) / (1000 * 60 * 60 * 24));
      if (daysSince >= STALE_RESOURCE_DAYS) acc.push({ ...r, _daysSinceUpdate: daysSince });
    } catch { /* skip */ }
    return acc;
  }, []);

  for (const r of staleResources.slice(0, 2)) {
    const rendered = renderReminder('para-resource-stale', {
      RESOURCE_NAME: r.name,
      DAYS_STALE: String(r._daysSinceUpdate),
    });
    if (rendered) {
      collected.push({ priority: REMINDER_PRIORITY.indexOf('stale-resource'), text: rendered });
    }
  }

  // --- Cross-entity link hints (project sessions only) ---
  const sessionType = input.sessionType || 'ad-hoc';
  if (sessionType === 'project' && input.projectName) {
    const crossMatches = (classifications || []).filter(
      m => m.confidence === 'high' && m.entity.name !== input.projectName
    );
    if (crossMatches.length > 0) {
      const match = crossMatches[0];
      const rendered = renderReminder('para-cross-link-hint', {
        MATCHED_ENTITY_NAME: match.entity.name,
        MATCHED_ENTITY_TYPE: match.entity.type,
        ACTIVE_ENTITY_NAME: input.projectName,
      });
      if (rendered) {
        collected.push({
          priority: REMINDER_PRIORITY.indexOf('cross-link-hint'),
          text: rendered,
        });
      }
    }
  }

  // Sort by priority (lower index = higher priority), take top MAX_REMINDERS
  collected.sort((a, b) => a.priority - b.priority);
  return collected.slice(0, MAX_REMINDERS).map(r => r.text);
}
