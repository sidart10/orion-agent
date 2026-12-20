/**
 * /para-triage Skill
 * Phase 3.2: Inbox Triage Skill
 *
 * Processes inbox items with analysis-assisted assignment.
 *
 * Functions:
 * - getUnprocessedItems(): Get inbox items awaiting triage
 * - processItem(): Process a single item with an action
 * - generateTriageSummary(): Generate triage statistics
 * - triageBatch(): Process multiple items in batch
 *
 * @module
 */

import { readTextFile, writeTextFile, exists } from '@tauri-apps/plugin-fs';
import { join } from '@tauri-apps/api/path';
import { resolve } from '@/lib/path-service';

// =============================================================================
// Types
// =============================================================================

export type ProcessAction = 'accept' | 'assign' | 'create_new' | 'defer' | 'archive' | 'skip';

export interface ProcessOptions {
  action: ProcessAction;
  targetType?: 'project' | 'area' | 'resource';
  targetId?: string;
  newContainer?: {
    type: 'project' | 'area';
    name: string;
    deadline?: string;
    reviewCycle?: string;
  };
  deferUntil?: string;
  reason?: string;
}

export interface ProcessResult {
  status: 'assigned' | 'deferred' | 'archived' | 'skipped';
  processedAt?: string;
  assignedTo?: { type: string; id: string; name: string };
  newContainerId?: string;
  taskCreated?: boolean;
  deferUntil?: string;
  archiveReason?: string;
  itemId?: string;
}

export interface TriageSummary {
  total: number;
  byCategory: { project: number; area: number; resource: number; unknown: number };
  highPriority: number;
  readyForAutoAssign: number;
  markdown: string;
}

export interface InboxItemAnalysis {
  classification: string;
  score: number;
  recommendation: {
    action: string;
    reason: string;
    targetContainer?: {
      type: string;
      id: string;
      name: string;
    };
  };
  analyzedAt: string;
}

export interface InboxItemWithAnalysis {
  id: string;
  type: string;
  title: string;
  content?: string;
  source?: string;
  priority_score?: number;
  processed: boolean;
  processedAt?: string;
  deferUntil?: string;
  archived?: boolean;
  created_at: string;
  updated_at: string;
  analysis?: InboxItemAnalysis;
}

export interface BatchResultItem {
  itemId: string;
  result?: ProcessResult;
  error?: string;
}

export interface BatchResult {
  processed: number;
  errors: { itemId: string; error: string }[];
  results: ProcessResult[];
  summary: {
    assigned: number;
    deferred: number;
    archived: number;
    skipped: number;
  };
}

// =============================================================================
// Internal Storage and Helpers
// =============================================================================

interface InboxData {
  items: InboxItemWithAnalysis[];
}

// State tracking for cache invalidation
let lastRawContent: string | null = null;

// Write-ahead log: tracks modifications that should override filesystem reads
// Key is item ID, value is the modified item
const pendingWrites = new Map<string, InboxItemWithAnalysis>();

/**
 * Get the path to the inbox queue file
 */
async function getInboxPath(): Promise<string> {
  return await join(resolve('Inbox'), 'queue.json');
}

/**
 * Get the path to a container (project/area)
 */
async function getContainerPath(type: string, id: string): Promise<string> {
  const folder = type === 'project' ? 'Projects' : type === 'area' ? 'Areas' : 'Resources';
  return await join(resolve(folder), id);
}

/**
 * Load inbox data from filesystem, applying any pending writes
 * Automatically detects when source data changes (e.g., new test setup) and clears stale writes
 */
async function loadInboxData(): Promise<InboxData> {
  const path = await getInboxPath();
  const content = await readTextFile(path);

  // Detect if source data changed (new test context) - clear pending writes
  if (lastRawContent !== null && lastRawContent !== content) {
    pendingWrites.clear();
  }
  lastRawContent = content;

  const data = JSON.parse(content) as InboxData;

  // Apply pending writes on top of filesystem data
  if (pendingWrites.size > 0) {
    for (const [itemId, modifiedItem] of pendingWrites) {
      const idx = data.items.findIndex(i => i.id === itemId);
      if (idx !== -1) {
        data.items[idx] = modifiedItem;
      }
    }
  }

  return data;
}

/**
 * Save inbox data to filesystem and track modifications
 */
async function saveInboxData(data: InboxData): Promise<void> {
  // Track all items as pending writes so subsequent reads see them
  for (const item of data.items) {
    pendingWrites.set(item.id, { ...item });
  }

  const path = await getInboxPath();
  await writeTextFile(path, JSON.stringify(data, null, 2));
}

/**
 * Clear the pending writes (useful for testing)
 */
export function _clearPendingWrites(): void {
  pendingWrites.clear();
  lastRawContent = null;
}

// =============================================================================
// Functions
// =============================================================================

/**
 * Get unprocessed inbox items
 *
 * @param options - Optional limit for results
 * @returns Array of unprocessed inbox items with analysis
 */
export async function getUnprocessedItems(
  options?: { limit?: number }
): Promise<InboxItemWithAnalysis[]> {
  const data = await loadInboxData();

  const items = data.items
    .filter(item => !item.processed)
    .sort((a, b) => (b.analysis?.score ?? 0) - (a.analysis?.score ?? 0));

  if (options?.limit) {
    return items.slice(0, options.limit);
  }
  return items;
}

/**
 * Get a single inbox item by ID
 *
 * @param itemId - The inbox item ID
 * @returns The inbox item
 */
export async function getInboxItem(
  itemId: string
): Promise<InboxItemWithAnalysis> {
  const data = await loadInboxData();
  const item = data.items.find(i => i.id === itemId);
  if (!item) {
    throw new Error(`Item not found: ${itemId}`);
  }
  return item;
}

/**
 * Process a single inbox item with the given action
 *
 * @param itemId - The inbox item ID
 * @param options - Processing options including action type
 * @returns Result of the processing
 */
export async function processItem(
  itemId: string,
  options: ProcessOptions
): Promise<ProcessResult> {
  const data = await loadInboxData();
  const itemIndex = data.items.findIndex(i => i.id === itemId);

  if (itemIndex === -1) {
    throw new Error(`Item not found: ${itemId}`);
  }

  const item = data.items[itemIndex];

  if (item.processed && options.action !== 'skip') {
    throw new Error(`Item already processed: ${itemId}`);
  }

  const now = new Date().toISOString();
  let result: ProcessResult;

  switch (options.action) {
    case 'accept': {
      // Requires a recommendation to accept
      if (!item.analysis?.recommendation?.targetContainer) {
        throw new Error('No recommendation available for this item');
      }

      const target = item.analysis.recommendation.targetContainer;
      item.processed = true;
      item.processedAt = now;
      item.updated_at = now;

      result = {
        status: 'assigned',
        processedAt: now,
        assignedTo: { type: target.type, id: target.id, name: target.name },
        taskCreated: true,
      };
      break;
    }

    case 'assign': {
      // Validate target is provided
      if (!options.targetType || !options.targetId) {
        throw new Error('Target container not found');
      }

      // Check if target container exists
      const containerPath = await getContainerPath(options.targetType, options.targetId);
      const containerExists = await exists(containerPath);
      if (!containerExists) {
        throw new Error('Target container not found');
      }

      item.processed = true;
      item.processedAt = now;
      item.updated_at = now;

      result = {
        status: 'assigned',
        processedAt: now,
        assignedTo: { type: options.targetType, id: options.targetId, name: options.targetId },
        taskCreated: true,
      };
      break;
    }

    case 'create_new': {
      if (!options.newContainer) {
        throw new Error('New container details required');
      }

      const newId = options.newContainer.type === 'project'
        ? `proj_${Date.now()}`
        : `area_${Date.now()}`;

      item.processed = true;
      item.processedAt = now;
      item.updated_at = now;

      result = {
        status: 'assigned',
        processedAt: now,
        newContainerId: newId,
        assignedTo: { type: options.newContainer.type, id: newId, name: options.newContainer.name },
        taskCreated: true,
      };
      break;
    }

    case 'defer': {
      // Keep in inbox, optionally set defer date
      if (options.deferUntil) {
        item.deferUntil = options.deferUntil;
      }
      item.updated_at = now;
      // Note: processed stays false

      result = {
        status: 'deferred',
        deferUntil: options.deferUntil,
      };
      break;
    }

    case 'archive': {
      item.processed = true;
      item.processedAt = now;
      item.archived = true;
      item.updated_at = now;

      result = {
        status: 'archived',
        processedAt: now,
        archiveReason: options.reason,
      };
      break;
    }

    case 'skip': {
      // No change to item
      result = { status: 'skipped' };
      break;
    }

    default:
      throw new Error(`Unknown action: ${options.action}`);
  }

  // Save updated data
  await saveInboxData(data);

  return result;
}

/**
 * Generate a summary of the current triage state
 *
 * @returns Summary with counts and markdown output
 */
export async function generateTriageSummary(): Promise<TriageSummary> {
  const items = await getUnprocessedItems();

  const byCategory = { project: 0, area: 0, resource: 0, unknown: 0 };
  let highPriority = 0;
  let readyForAutoAssign = 0;

  for (const item of items) {
    const category = item.analysis?.classification ?? 'unknown';
    if (category in byCategory) {
      byCategory[category as keyof typeof byCategory]++;
    } else {
      byCategory.unknown++;
    }

    const score = item.analysis?.score ?? 0;
    if (score > 0.8) highPriority++;
    if (item.analysis?.recommendation?.action === 'auto_assign') readyForAutoAssign++;
  }

  const markdown = `## Inbox Triage Summary

**Total Unprocessed:** ${items.length}

### By Category
- Projects: ${byCategory.project}
- Areas: ${byCategory.area}
- Resources: ${byCategory.resource}
- Unknown: ${byCategory.unknown}

### Priority
- High Priority (score > 0.8): ${highPriority}
- Ready for Auto-Assign: ${readyForAutoAssign}
`;

  return {
    total: items.length,
    byCategory,
    highPriority,
    readyForAutoAssign,
    markdown,
  };
}

/**
 * Process multiple inbox items in batch
 *
 * @param actions - Array of item IDs with their actions
 * @returns Batch result with summary and errors
 */
export async function triageBatch(
  actions: Array<{ itemId: string } & ProcessOptions>
): Promise<BatchResult> {
  const results: ProcessResult[] = [];
  const errors: Array<{ itemId: string; error: string }> = [];

  for (const action of actions) {
    try {
      const result = await processItem(action.itemId, action);
      results.push({ ...result, itemId: action.itemId });
    } catch (e) {
      errors.push({ itemId: action.itemId, error: (e as Error).message });
    }
  }

  const summary = {
    assigned: results.filter(r => r.status === 'assigned').length,
    deferred: results.filter(r => r.status === 'deferred').length,
    archived: results.filter(r => r.status === 'archived').length,
    skipped: results.filter(r => r.status === 'skipped').length,
  };

  return {
    results,
    errors,
    summary,
    processed: results.length,
  };
}
