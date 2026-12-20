/**
 * PARA Entity ID Generators & Validators
 * Epic 4: PARA-Based File Structure
 *
 * Convenience wrappers around @/db/schema/id-generator for PARA-specific
 * entity types. Provides type-specific generators (generateProjectId, etc.)
 * and validators (isValidProjectId, etc.).
 */
import { generateId, getIdPrefix as _getIdPrefix } from '@/db/schema/id-generator';

/** PARA-specific ID prefixes (UPPERCASE keys for ergonomic access) */
export const ID_PREFIXES = {
  PROJECT: 'proj',
  AREA: 'area',
  CONTACT: 'cont',
  INBOX: 'inbox',
  RESOURCE: 'res',
  TEMPLATE: 'tmpl',
} as const;

// --- Generators ---

export const generateProjectId = () => generateId('project');
export const generateAreaId = () => generateId('area');
export const generateContactId = () => generateId('contact');
export const generateInboxId = () => generateId('inboxItem');
export const generateResourceId = () => generateId('resource');
export const generateTemplateId = () => generateId('template');

// --- Validators ---

/**
 * Generic ID validation: checks prefix match, length, and charset.
 * Format: prefix_xxxxxxxxxxxx (prefix + underscore + 12 lowercase-alphanumeric chars)
 */
export function isValidId(id: string, prefix: string): boolean {
  if (!id || !prefix) return false;
  if (!id.startsWith(`${prefix}_`)) return false;
  const suffix = id.slice(prefix.length + 1);
  if (suffix.length !== 12) return false;
  return /^[a-z0-9]+$/.test(suffix);
}

export const isValidProjectId = (id: string) => isValidId(id, ID_PREFIXES.PROJECT);
export const isValidAreaId = (id: string) => isValidId(id, ID_PREFIXES.AREA);
export const isValidContactId = (id: string) => isValidId(id, ID_PREFIXES.CONTACT);
export const isValidInboxId = (id: string) => isValidId(id, ID_PREFIXES.INBOX);
export const isValidResourceId = (id: string) => isValidId(id, ID_PREFIXES.RESOURCE);
export const isValidTemplateId = (id: string) => isValidId(id, ID_PREFIXES.TEMPLATE);

// --- Helpers ---

/** Re-export getIdPrefix from canonical source */
export { _getIdPrefix as getIdPrefix };

/**
 * Extract the suffix (after prefix_) from an ID.
 * Returns null if ID format is invalid or suffix contains non-alphanumeric chars.
 */
export function getIdSuffix(id: string): string | null {
  if (!id) return null;
  const underscoreIdx = id.indexOf('_');
  if (underscoreIdx === -1) return null;
  const suffix = id.slice(underscoreIdx + 1);
  if (!suffix || !/^[a-z0-9]+$/.test(suffix)) return null;
  return suffix;
}
