/**
 * PARA Smart Formatters
 *
 * Pre-formatted text responses for MCP tool output.
 * Three detail levels: counts (smallest), summary (default), full (all fields).
 *
 * All status/priority labels use the simplified vocabulary from IMPL-0:
 *   Status: todo, queued, in_progress, done, blocked
 *   Priority: 1=urgent, 2=high, 3=medium, 4=low, 5=lowest
 */

// ---------------------------------------------------------------------------
// Label maps
// ---------------------------------------------------------------------------

export const PRIORITY_LABELS = {
  1: 'P1/urgent',
  2: 'P2/high',
  3: 'P3/medium',
  4: 'P4/low',
  5: 'P5/lowest',
};

export const STATUS_LABELS = {
  todo: 'TODO',
  queued: 'QUEUED',
  in_progress: 'IN PROGRESS',
  done: 'DONE',
  blocked: 'BLOCKED',
};

// ---------------------------------------------------------------------------
// Date formatting
// ---------------------------------------------------------------------------

/**
 * Format an ISO date string as a relative human label.
 * @param {string|null} isoDate
 * @returns {string} e.g. "today", "tomorrow", "2 days ago", "Apr 14"
 */
export function relativeDate(isoDate) {
  if (!isoDate) return '';
  const date = new Date(isoDate);
  if (isNaN(date.getTime())) return isoDate;

  const now = new Date();
  const todayStr = now.toISOString().slice(0, 10);
  const dateStr = isoDate.slice(0, 10);

  const diffMs = new Date(dateStr) - new Date(todayStr);
  const diffDays = Math.round(diffMs / 86400000);

  if (diffDays === 0) return 'today';
  if (diffDays === 1) return 'tomorrow';
  if (diffDays === -1) return 'yesterday';
  if (diffDays > 1 && diffDays <= 7) return `in ${diffDays} days`;
  if (diffDays < -1 && diffDays >= -7) return `${Math.abs(diffDays)} days ago`;

  // Beyond a week: show "Apr 14" format
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[date.getMonth()]} ${date.getDate()}`;
}

// ---------------------------------------------------------------------------
// Task formatting
// ---------------------------------------------------------------------------

/**
 * Format a single task for summary view (one line).
 * @param {object} task - Task object from invoke result
 * @returns {string}
 */
export function formatTaskSummary(task) {
  const status = STATUS_LABELS[task.status] || task.status || '?';
  // Priority arrives as an int (Rust invoke path) OR a label string like
  // "high" (direct para-db.mjs path, SID-121) — render both.
  const priority =
    PRIORITY_LABELS[task.priority] ||
    (typeof task.priority === 'string' ? task.priority : '');
  const parts = [`[${status}] ${task.title || task.id}`];

  if (priority) parts.push(priority);
  if (task.dueDate || task.due_date) {
    const due = relativeDate(task.dueDate || task.due_date);
    if (due) parts.push(`due ${due}`);
  }
  if (task.assignee) parts.push(`assigned: ${task.assignee}`);
  if (task.blockedBy || task.blocked_by) parts.push(`blocked by: ${task.blockedBy || task.blocked_by}`);

  return parts.length > 1
    ? `${parts[0]} (${parts.slice(1).join(', ')})`
    : parts[0];
}

/**
 * Format a single task with full details.
 * @param {object} task
 * @returns {string}
 */
function formatTaskFull(task) {
  const lines = [formatTaskSummary(task)];
  if (task.id) lines.push(`  ID: ${task.id}`);
  if (task.notes) lines.push(`  Notes: ${task.notes}`);
  if (task.tags && task.tags.length > 0) {
    const tagList = Array.isArray(task.tags) ? task.tags : [];
    if (tagList.length > 0) lines.push(`  Tags: ${tagList.join(', ')}`);
  }
  if (task.doDate || task.do_date) lines.push(`  Planned: ${relativeDate(task.doDate || task.do_date)}`);
  if (task.projectId || task.project_id) lines.push(`  Project: ${task.projectId || task.project_id}`);
  if (task.areaId || task.area_id) lines.push(`  Area: ${task.areaId || task.area_id}`);
  if (task.createdAt || task.created_at) lines.push(`  Created: ${relativeDate(task.createdAt || task.created_at)}`);
  if (task.completedAt || task.completed_at) lines.push(`  Completed: ${relativeDate(task.completedAt || task.completed_at)}`);
  return lines.join('\n');
}

/**
 * Format a list of tasks at the given detail level.
 * @param {object[]} tasks
 * @param {'counts'|'summary'|'full'} detail
 * @returns {string}
 */
export function formatTasks(tasks, detail) {
  if (!tasks || tasks.length === 0) return 'No tasks found.';

  if (detail === 'counts') {
    return formatTaskCounts(tasks);
  }

  if (detail === 'full') {
    return tasks.map(formatTaskFull).join('\n\n');
  }

  // summary (default)
  return tasks.map((t, i) => `${i + 1}. ${formatTaskSummary(t)}`).join('\n');
}

/**
 * Build a counts-only summary from a task list.
 * @param {object[]} tasks
 * @returns {string}
 */
function formatTaskCounts(tasks) {
  const counts = {};
  for (const t of tasks) {
    const s = t.status || 'unknown';
    counts[s] = (counts[s] || 0) + 1;
  }
  const parts = [];
  for (const [status, count] of Object.entries(counts)) {
    const label = STATUS_LABELS[status] || status;
    parts.push(`${count} ${label.toLowerCase()}`);
  }
  return `${tasks.length} tasks: ${parts.join(', ')}`;
}

// ---------------------------------------------------------------------------
// Project / Entity formatting
// ---------------------------------------------------------------------------

/**
 * Format a project summary with task counts and linked resources.
 * @param {object} project - Project entity from invoke result
 * @param {{[status: string]: number}} taskCounts - Task counts by status
 * @param {string[]} linkedResources - Names of linked resources
 * @param {string|null} areaName - Parent area name
 * @returns {string}
 */
export function formatProjectSummary(project, taskCounts, linkedResources, areaName) {
  const name = project.name || project.slug || project.id;
  const status = project.status || 'active';
  const priority = PRIORITY_LABELS[project.priority] || '';

  const header = [name];
  header.push(`(${status}${priority ? ', ' + priority : ''}${areaName ? ', area: ' + areaName : ''})`);

  // Task counts
  const taskParts = [];
  if (taskCounts && Object.keys(taskCounts).length > 0) {
    for (const [s, count] of Object.entries(taskCounts)) {
      const label = (STATUS_LABELS[s] || s).toLowerCase();
      taskParts.push(`${count} ${label}`);
    }
  }

  const parts = [header.join(' ')];
  if (taskParts.length > 0) parts.push(taskParts.join(', '));

  // Linked resources
  if (linkedResources && linkedResources.length > 0) {
    parts.push(`Resources: ${linkedResources.join(', ')}`);
  }

  return parts.join(' | ');
}

/**
 * Format a list of entities at the given detail level.
 * @param {object[]} entities
 * @param {string} entityType - 'project', 'area', 'resource'
 * @param {'counts'|'summary'|'full'} detail
 * @returns {string}
 */
export function formatEntities(entities, entityType, detail) {
  if (!entities || entities.length === 0) return `No ${entityType}s found.`;

  if (detail === 'counts') {
    return `${entities.length} ${entityType}${entities.length !== 1 ? 's' : ''}.`;
  }

  if (detail === 'full') {
    return entities.map((e) => formatEntityFull(e, entityType)).join('\n\n');
  }

  // summary
  return entities.map((e, i) => {
    const name = e.name || e.slug || e.id;
    const status = e.status || '';
    const desc = e.description ? ` -- ${e.description.slice(0, 80)}` : '';
    return `${i + 1}. ${name} (${status})${desc}`;
  }).join('\n');
}

/**
 * Format a single entity with full details.
 */
function formatEntityFull(entity, entityType) {
  const lines = [];
  const name = entity.name || entity.slug || entity.id;
  lines.push(`## ${name}`);
  if (entity.id) lines.push(`ID: ${entity.id}`);
  if (entity.status) lines.push(`Status: ${entity.status}`);
  if (entity.description) lines.push(`Description: ${entity.description}`);
  if (entity.path) lines.push(`Path: ${entity.path}`);

  if (entityType === 'project') {
    if (entity.priority) lines.push(`Priority: ${PRIORITY_LABELS[entity.priority] || entity.priority}`);
    if (entity.kind) lines.push(`Kind: ${entity.kind}`);
    if (entity.deadline) lines.push(`Deadline: ${relativeDate(entity.deadline)}`);
    if (entity.goal) lines.push(`Goal: ${entity.goal}`);
    if (entity.areaId || entity.area_id) lines.push(`Area: ${entity.areaId || entity.area_id}`);
  }

  if (entityType === 'area') {
    if (entity.responsibility) lines.push(`Responsibility: ${entity.responsibility}`);
    if (entity.reviewCadence || entity.review_cadence) lines.push(`Review: ${entity.reviewCadence || entity.review_cadence}`);
  }

  if (entityType === 'resource') {
    if (entity.category) lines.push(`Category: ${entity.category}`);
    if (entity.sourceUrl || entity.source_url) lines.push(`Source: ${entity.sourceUrl || entity.source_url}`);
  }

  if (entity.tags) {
    const tagList = typeof entity.tags === 'string' ? JSON.parse(entity.tags || '[]') : (entity.tags || []);
    if (tagList.length > 0) lines.push(`Tags: ${tagList.join(', ')}`);
  }

  if (entity.createdAt || entity.created_at) lines.push(`Created: ${relativeDate(entity.createdAt || entity.created_at)}`);
  if (entity.updatedAt || entity.updated_at) lines.push(`Updated: ${relativeDate(entity.updatedAt || entity.updated_at)}`);

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Inbox formatting
// ---------------------------------------------------------------------------

/**
 * Format inbox items.
 * @param {object[]} items
 * @param {'counts'|'summary'|'full'} detail
 * @returns {string}
 */
export function formatInbox(items, detail) {
  if (!items || items.length === 0) return 'Inbox is empty.';

  if (detail === 'counts') {
    return `${items.length} inbox item${items.length !== 1 ? 's' : ''}.`;
  }

  if (detail === 'full') {
    return items.map((item) => {
      const lines = [];
      lines.push(`[${(item.type || 'item').toUpperCase()}] ${item.metadata?.title || item.id}`);
      if (item.id) lines.push(`  ID: ${item.id}`);
      if (item.source) lines.push(`  Source: ${item.source}`);
      if (item.priorityScore != null || item.priority_score != null) {
        lines.push(`  Priority: ${item.priorityScore ?? item.priority_score}`);
      }
      if (item.processed != null) lines.push(`  Processed: ${item.processed ? 'yes' : 'no'}`);
      if (item.createdAt || item.created_at) lines.push(`  Created: ${relativeDate(item.createdAt || item.created_at)}`);
      return lines.join('\n');
    }).join('\n\n');
  }

  // summary
  return items.map((item, i) => {
    const type = (item.type || 'item').toUpperCase();
    let title = item.id;
    // metadata may be a JSON string or object
    if (item.metadata) {
      const meta = typeof item.metadata === 'string' ? safeParse(item.metadata) : item.metadata;
      if (meta?.title) title = meta.title;
    }
    const age = relativeDate(item.createdAt || item.created_at);
    return `${i + 1}. [${type}] ${title}${age ? ' (' + age + ')' : ''}`;
  }).join('\n');
}

// ---------------------------------------------------------------------------
// Overview formatting
// ---------------------------------------------------------------------------

/**
 * Format a combined overview (projects + tasks + inbox).
 * @param {{projects: object, tasks: object, inbox: object}} data
 * @returns {string}
 */
export function formatOverview({ projects, tasks, inbox }) {
  const sections = [];

  // Projects
  const projectList = projects?.entities || [];
  const activeProjects = projectList.filter(p => p.status !== 'archived' && p.status !== 'completed');
  sections.push(`Projects: ${activeProjects.length} active`);
  if (activeProjects.length > 0) {
    const names = activeProjects.slice(0, 5).map(p => p.name || p.slug);
    sections.push(`  ${names.join(', ')}${activeProjects.length > 5 ? ` (+${activeProjects.length - 5} more)` : ''}`);
  }

  // Tasks
  const taskList = Array.isArray(tasks) ? tasks : (tasks?.tasks || []);
  const openTasks = taskList.filter(t => t.status !== 'done' && !t.isArchived && !t.is_archived);
  const overdue = taskList.filter(t => {
    const due = t.dueDate || t.due_date;
    if (!due || t.status === 'done') return false;
    return due < new Date().toISOString().slice(0, 10);
  });
  sections.push(`Tasks: ${openTasks.length} open${overdue.length > 0 ? ` (${overdue.length} overdue)` : ''}`);

  // Task status breakdown
  const statusCounts = {};
  for (const t of openTasks) {
    const s = t.status || 'unknown';
    statusCounts[s] = (statusCounts[s] || 0) + 1;
  }
  const statusParts = Object.entries(statusCounts).map(([s, c]) => `${c} ${(STATUS_LABELS[s] || s).toLowerCase()}`);
  if (statusParts.length > 0) sections.push(`  ${statusParts.join(', ')}`);

  // Inbox
  const inboxItems = inbox?.items || [];
  const unprocessed = inboxItems.filter(item => !item.processed);
  sections.push(`Inbox: ${unprocessed.length} unprocessed`);

  return sections.join('\n');
}

// ---------------------------------------------------------------------------
// Error formatting
// ---------------------------------------------------------------------------

/**
 * Format a "not found" error with helpful suggestions.
 * @param {string} type - What was being looked for (task, project, etc.)
 * @param {string} id - The ID/slug that was not found
 * @param {string[]} suggestions - Nearby matches to suggest
 * @returns {string}
 */
export function formatNotFound(type, id, suggestions) {
  let msg = `No ${type} '${id}' found.`;
  if (suggestions && suggestions.length > 0) {
    msg += ` Did you mean: ${suggestions.join(', ')}?`;
  }
  return msg;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function safeParse(str) {
  try {
    return JSON.parse(str);
  } catch {
    return null;
  }
}
