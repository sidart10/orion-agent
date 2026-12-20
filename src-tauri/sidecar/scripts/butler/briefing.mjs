#!/usr/bin/env node
/**
 * briefing.mjs — Morning briefing payload
 *
 * Builds a structured briefing by combining PARA state, memory, sessions,
 * date/time awareness, and optionally calendar data.
 *
 * Usage:
 *   node scripts/butler/briefing.mjs --format json
 */
import { openDb } from './lib/db.mjs';
import { getParaSnapshot } from './lib/para.mjs';
import { outputJson, outputError, parseArgs } from './lib/format.mjs';

const args = parseArgs(process.argv);

function getDateContext() {
  const now = new Date();
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const months = ['January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'];
  const hours = now.getHours();
  const timeOfDay = hours < 12 ? 'morning' : hours < 17 ? 'afternoon' : 'evening';

  return {
    dayOfWeek: days[now.getDay()],
    date: `${months[now.getMonth()]} ${now.getDate()}, ${now.getFullYear()}`,
    timeOfDay,
    greeting: `Good ${timeOfDay}`,
    isWeekend: now.getDay() === 0 || now.getDay() === 6,
  };
}

function getGreeting(dateCtx) {
  if (dateCtx.isWeekend) {
    return `${dateCtx.greeting}! Happy ${dateCtx.dayOfWeek}, ${dateCtx.date}.`;
  }
  return `${dateCtx.greeting}! It's ${dateCtx.dayOfWeek}, ${dateCtx.date}.`;
}

try {
  const dateContext = getDateContext();
  const para = getParaSnapshot();

  const briefing = {
    timestamp: new Date().toISOString(),
    greeting: getGreeting(dateContext),
    dateContext,
    para: {
      exists: para.exists,
      activeProjectCount: para.activeProjects.length,
      activeProjects: para.activeProjects,
      inboxCount: para.inboxCount,
      inboxOverflow: para.inboxOverflow,
    },
    deadlines: para.approachingDeadlines.map(d => ({
      name: d.name,
      deadline: d.deadline,
      daysUntil: d.daysUntilDeadline,
      urgency: d.daysUntilDeadline <= 3 ? 'urgent' : 'approaching',
    })),
    staleProjects: para.staleProjects.map(s => ({
      name: s.name,
      daysSinceUpdate: s.daysSinceUpdate,
    })),
    completedNotArchived: para.completedNotArchived.map(p => p.name),
    calendar: null, // populated if calendar service connected
    openThreads: [],
    suggestedActions: [],
  };

  // Query DB for recent sessions (open threads)
  try {
    const db = openDb();
    const recentSessions = db
      .prepare(
        `SELECT si.display_name, si.type, si.last_active
         FROM session_index si
         WHERE si.is_active = 1
         ORDER BY si.last_active DESC LIMIT 3`
      )
      .all();

    briefing.openThreads = recentSessions.map(s => ({
      title: s.display_name,
      type: s.type,
      lastActive: s.last_active,
    }));
    db.close();
  } catch {
    // DB unavailable — skip
  }

  // Build suggested actions
  if (briefing.deadlines.length > 0) {
    briefing.suggestedActions.push({
      action: 'Review approaching deadlines',
      command: '/review daily',
      priority: 'high',
    });
  }
  if (briefing.para.inboxOverflow) {
    briefing.suggestedActions.push({
      action: `Process inbox (${briefing.para.inboxCount} items)`,
      command: '/inbox',
      priority: 'medium',
    });
  }
  if (briefing.staleProjects.length > 0) {
    briefing.suggestedActions.push({
      action: 'Check stale projects',
      command: '/review weekly',
      priority: 'low',
    });
  }

  // Calendar integration (graceful degradation)
  briefing.calendar = { connected: false, note: 'Connect calendar in Settings for schedule integration' };

  outputJson(briefing);
} catch (err) {
  outputError(err.message, 'BRIEFING_ERROR');
}
