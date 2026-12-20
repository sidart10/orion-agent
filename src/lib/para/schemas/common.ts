/**
 * Common PARA Utilities
 * Epic 4, Plan 2: Common utilities for PARA schemas
 *
 * Provides:
 * - isoDatetime: Zod schema for full ISO datetime with timezone
 * - isoDate: Zod schema for date-only (YYYY-MM-DD)
 * - nowISO(): Get current timestamp in ISO 8601 format
 * - parseYAML<T>(): Parse YAML with JSON schema to prevent date coercion
 */
import { z } from 'zod';
import { parse } from 'yaml';

/**
 * Zod schema for ISO 8601 datetime strings with timezone.
 * Accepts formats like:
 * - 2026-01-27T00:00:00Z
 * - 2026-01-27T12:00:00+05:30
 * - 2026-01-27T12:00:00-08:00
 */
export const isoDatetime = z.string().datetime({ offset: true });

/**
 * Zod schema for ISO 8601 date-only strings.
 * Accepts YYYY-MM-DD format only.
 */
export const isoDate = z.string().date();

/**
 * Get current timestamp as ISO 8601 string.
 * @returns ISO datetime string with milliseconds and Z timezone
 */
export function nowISO(): string {
  return new Date().toISOString();
}

/**
 * Parse YAML content keeping dates as strings.
 * The yaml library (v2.x) uses YAML 1.2 by default which does not
 * auto-coerce date strings to Date objects.
 *
 * @param content - YAML string to parse
 * @returns Parsed object of type T
 * @throws Error on invalid YAML syntax
 */
export function parseYAML<T>(content: string): T {
  return parse(content) as T;
}
