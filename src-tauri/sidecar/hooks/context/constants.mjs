/**
 * Shared constants for the para-context-hook modules.
 *
 * Extracted from para-context-hook.mjs to avoid duplication across
 * datetime, memory-recall, modes, session-context, and entity-context modules.
 */

import { join } from 'path';
import { getOrionHome } from '../../lib/paths.mjs';

// ---------------------------------------------------------------------------
// Vault / PARA directories
// ---------------------------------------------------------------------------

export const ORION_DIR = getOrionHome();
export const PROJECTS_DIR = join(ORION_DIR, 'Projects');
export const AREAS_DIR = join(ORION_DIR, 'Areas');
export const RESOURCES_DIR = join(ORION_DIR, 'Resources');
export const INBOX_DIR = join(ORION_DIR, 'Inbox');
export const CONTACTS_DIR = join(ORION_DIR, 'Resources', 'contacts');

// ---------------------------------------------------------------------------
// Tuning constants
// ---------------------------------------------------------------------------

export const CACHE_TTL_MS = 30_000; // 30 seconds
export const INBOX_OVERFLOW_THRESHOLD = 10;
export const DEADLINE_HORIZON_DAYS = 7;
export const STALE_THRESHOLD_DAYS = 14;
export const MIN_KEYWORD_LENGTH = 3;
export const MAX_ENTITY_CONTEXT_CHARS = 1500;
export const MAX_CONTACT_CONTEXT_CHARS = 800;

// Map entity types to their PARA directory names (uppercase per vault conventions)
export const ENTITY_TYPE_TO_DIR = {
  project: 'Projects',
  area: 'Areas',
  resource: 'Resources',
  inbox: 'Inbox',
};

// ---------------------------------------------------------------------------
// Stopwords
// ---------------------------------------------------------------------------

export const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'are', 'was',
  'were', 'been', 'has', 'have', 'had', 'not', 'but', 'all', 'can',
  'her', 'his', 'its', 'our', 'they', 'you', 'your', 'will', 'would',
  'could', 'should', 'may', 'might', 'shall', 'into', 'about', 'over',
  'after', 'before', 'between', 'under', 'again', 'then', 'than',
  'also', 'just', 'more', 'some', 'other', 'what', 'which', 'when',
  'where', 'how', 'who', 'whom', 'why', 'each', 'every', 'both',
  'few', 'many', 'much', 'most', 'own', 'same', 'such', 'only',
]);
