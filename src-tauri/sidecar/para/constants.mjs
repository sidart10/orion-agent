/**
 * PARA Constants
 *
 * Shared constants for PARA operations — categories, entity types, naming rules.
 */

/** The 5 PARA categories (UPPERCASE — matches filesystem) */
export const PARA_CATEGORIES = ['Projects', 'Areas', 'Resources', 'Archive', 'Inbox'];

/** Entity type metadata — directory names, ID prefixes, valid statuses */
export const ENTITY_TYPES = {
  project: { dir: 'Projects', prefix: 'proj_', statuses: ['active', 'paused', 'completed', 'cancelled'] },
  area:    { dir: 'Areas',    prefix: 'area_', statuses: ['active', 'dormant'] },
  resource:{ dir: 'Resources',prefix: 'res_',  statuses: ['active', 'archived'] },
};

/** Valid slug format: lowercase alphanumeric with hyphens, no leading/trailing hyphens */
export const SLUG_REGEX = /^[a-z0-9][a-z0-9-]*[a-z0-9]$/;

/** Valid date format: YYYY-MM-DD */
export const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Convert a human-readable name to a kebab-case slug.
 * @param {string} name - The name to slugify
 * @returns {string} Kebab-case slug
 */
export function toSlug(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/**
 * Generate a unique ID with the given prefix + 12 random alphanumeric chars.
 * @param {string} prefix - ID prefix (e.g., 'proj_', 'area_', 'res_')
 * @returns {string} Generated ID
 */
export function generateId(prefix) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let id = prefix;
  for (let i = 0; i < 12; i++) id += chars[Math.floor(Math.random() * chars.length)];
  return id;
}
