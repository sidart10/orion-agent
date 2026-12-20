/**
 * Tests for Common PARA Utilities
 * Epic 4, Plan 2: Common utilities for PARA schemas
 *
 * TDD Phase: RED - Write failing tests first
 *
 * Utilities provided:
 * - isoDatetime: Zod schema for full ISO datetime with timezone
 * - isoDate: Zod schema for date-only (YYYY-MM-DD)
 * - nowISO(): Get current timestamp in ISO 8601 format
 * - parseYAML<T>(): Parse YAML with JSON schema to prevent date coercion
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Import utilities - will fail until implemented
import {
  isoDatetime,
  isoDate,
  nowISO,
  parseYAML,
} from '@/lib/para/schemas/common';

// =============================================================================
// isoDatetime Zod Schema Tests
// =============================================================================

describe('isoDatetime schema (Epic 4, Plan 2)', () => {
  describe('valid ISO datetime formats', () => {
    it('should accept ISO datetime with Z timezone', () => {
      const result = isoDatetime.safeParse('2026-01-27T00:00:00Z');
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).toBe('2026-01-27T00:00:00Z');
      }
    });

    it('should accept ISO datetime with positive offset', () => {
      const result = isoDatetime.safeParse('2026-01-27T12:00:00+05:30');
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).toBe('2026-01-27T12:00:00+05:30');
      }
    });

    it('should accept ISO datetime with negative offset', () => {
      const result = isoDatetime.safeParse('2026-01-27T12:00:00-08:00');
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).toBe('2026-01-27T12:00:00-08:00');
      }
    });

    it('should accept ISO datetime with milliseconds', () => {
      const result = isoDatetime.safeParse('2026-01-27T12:30:45.123Z');
      expect(result.success).toBe(true);
    });
  });

  describe('invalid ISO datetime formats', () => {
    it('should reject date-only strings', () => {
      const result = isoDatetime.safeParse('2026-01-27');
      expect(result.success).toBe(false);
    });

    it('should reject plain text', () => {
      const result = isoDatetime.safeParse('not-a-date');
      expect(result.success).toBe(false);
    });

    it('should reject invalid month', () => {
      const result = isoDatetime.safeParse('2026-13-45T00:00:00Z');
      expect(result.success).toBe(false);
    });

    it('should reject datetime without timezone', () => {
      const result = isoDatetime.safeParse('2026-01-27T12:00:00');
      expect(result.success).toBe(false);
    });

    it('should reject empty string', () => {
      const result = isoDatetime.safeParse('');
      expect(result.success).toBe(false);
    });

    it('should reject non-string values', () => {
      const result = isoDatetime.safeParse(new Date());
      expect(result.success).toBe(false);
    });

    it('should reject number values', () => {
      const result = isoDatetime.safeParse(1706313600000);
      expect(result.success).toBe(false);
    });
  });
});

// =============================================================================
// isoDate Zod Schema Tests
// =============================================================================

describe('isoDate schema (Epic 4, Plan 2)', () => {
  describe('valid date formats', () => {
    it('should accept valid YYYY-MM-DD format', () => {
      const result = isoDate.safeParse('2026-01-27');
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).toBe('2026-01-27');
      }
    });

    it('should accept first day of month', () => {
      const result = isoDate.safeParse('2026-02-01');
      expect(result.success).toBe(true);
    });

    it('should accept last day of month', () => {
      const result = isoDate.safeParse('2026-12-31');
      expect(result.success).toBe(true);
    });
  });

  describe('invalid date formats', () => {
    it('should reject datetime strings', () => {
      const result = isoDate.safeParse('2026-01-27T00:00:00Z');
      expect(result.success).toBe(false);
    });

    it('should reject DD-MM-YYYY format', () => {
      const result = isoDate.safeParse('27-01-2026');
      expect(result.success).toBe(false);
    });

    it('should reject YYYY/MM/DD format', () => {
      const result = isoDate.safeParse('2026/01/27');
      expect(result.success).toBe(false);
    });

    it('should reject MM/DD/YYYY format', () => {
      const result = isoDate.safeParse('01/27/2026');
      expect(result.success).toBe(false);
    });

    it('should reject invalid month', () => {
      const result = isoDate.safeParse('2026-13-01');
      expect(result.success).toBe(false);
    });

    it('should reject invalid day', () => {
      const result = isoDate.safeParse('2026-01-32');
      expect(result.success).toBe(false);
    });

    it('should reject plain text', () => {
      const result = isoDate.safeParse('not-a-date');
      expect(result.success).toBe(false);
    });

    it('should reject empty string', () => {
      const result = isoDate.safeParse('');
      expect(result.success).toBe(false);
    });

    it('should reject non-string values', () => {
      const result = isoDate.safeParse(new Date());
      expect(result.success).toBe(false);
    });
  });
});

// =============================================================================
// nowISO() Function Tests
// =============================================================================

describe('nowISO function (Epic 4, Plan 2)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // Set "now" to January 28, 2026 at 14:30:00 UTC
    vi.setSystemTime(new Date('2026-01-28T14:30:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should return a string', () => {
    const result = nowISO();
    expect(typeof result).toBe('string');
  });

  it('should return valid ISO datetime format', () => {
    const result = nowISO();
    // Should match ISO 8601 format with Z timezone
    expect(result).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it('should return the current timestamp', () => {
    const result = nowISO();
    expect(result).toBe('2026-01-28T14:30:00.000Z');
  });

  it('should be parseable by isoDatetime schema', () => {
    const timestamp = nowISO();
    const parseResult = isoDatetime.safeParse(timestamp);
    expect(parseResult.success).toBe(true);
  });

  it('should return different values at different times', () => {
    const first = nowISO();

    // Advance time by 1 hour
    vi.advanceTimersByTime(60 * 60 * 1000);

    const second = nowISO();
    expect(first).not.toBe(second);
    expect(second).toBe('2026-01-28T15:30:00.000Z');
  });
});

// =============================================================================
// parseYAML<T>() Function Tests
// =============================================================================

describe('parseYAML function (Epic 4, Plan 2)', () => {
  describe('basic parsing', () => {
    it('should parse simple YAML object', () => {
      const yaml = `
name: Test Project
status: active
priority: 1
`;
      const result = parseYAML<{ name: string; status: string; priority: number }>(yaml);
      expect(result).toEqual({
        name: 'Test Project',
        status: 'active',
        priority: 1,
      });
    });

    it('should parse YAML arrays', () => {
      const yaml = `
items:
  - first
  - second
  - third
`;
      const result = parseYAML<{ items: string[] }>(yaml);
      expect(result.items).toEqual(['first', 'second', 'third']);
    });

    it('should parse nested YAML objects', () => {
      const yaml = `
project:
  name: Test
  metadata:
    created: 2026-01-27
    tags:
      - urgent
      - work
`;
      const result = parseYAML<{
        project: {
          name: string;
          metadata: {
            created: string;
            tags: string[];
          };
        };
      }>(yaml);
      expect(result.project.name).toBe('Test');
      expect(result.project.metadata.created).toBe('2026-01-27');
      expect(result.project.metadata.tags).toEqual(['urgent', 'work']);
    });
  });

  describe('date string preservation (critical behavior)', () => {
    it('should keep date-only strings as strings, NOT Date objects', () => {
      const yaml = `
date: 2026-01-27
`;
      const result = parseYAML<{ date: string }>(yaml);

      // The critical test: date should remain a string, not be coerced to Date
      expect(typeof result.date).toBe('string');
      expect(result.date).toBe('2026-01-27');
      expect(result.date).not.toBeInstanceOf(Date);
    });

    it('should keep datetime strings as strings, NOT Date objects', () => {
      const yaml = `
timestamp: 2026-01-27T14:30:00Z
`;
      const result = parseYAML<{ timestamp: string }>(yaml);

      // The critical test: datetime should remain a string
      expect(typeof result.timestamp).toBe('string');
      expect(result.timestamp).toBe('2026-01-27T14:30:00Z');
      expect(result.timestamp).not.toBeInstanceOf(Date);
    });

    it('should keep nested dates as strings', () => {
      const yaml = `
project:
  created_at: 2026-01-27T00:00:00Z
  updated_at: 2026-01-28T12:00:00Z
  deadline: 2026-03-01
`;
      const result = parseYAML<{
        project: {
          created_at: string;
          updated_at: string;
          deadline: string;
        };
      }>(yaml);

      expect(typeof result.project.created_at).toBe('string');
      expect(typeof result.project.updated_at).toBe('string');
      expect(typeof result.project.deadline).toBe('string');
    });

    it('should keep array of dates as strings', () => {
      const yaml = `
dates:
  - 2026-01-27
  - 2026-02-15
  - 2026-03-01
`;
      const result = parseYAML<{ dates: string[] }>(yaml);

      result.dates.forEach((date) => {
        expect(typeof date).toBe('string');
      });
      expect(result.dates).toEqual(['2026-01-27', '2026-02-15', '2026-03-01']);
    });
  });

  describe('type preservation', () => {
    it('should parse booleans correctly', () => {
      const yaml = `
active: true
archived: false
`;
      const result = parseYAML<{ active: boolean; archived: boolean }>(yaml);
      expect(result.active).toBe(true);
      expect(result.archived).toBe(false);
    });

    it('should parse numbers correctly', () => {
      const yaml = `
count: 42
price: 19.99
`;
      const result = parseYAML<{ count: number; price: number }>(yaml);
      expect(result.count).toBe(42);
      expect(result.price).toBe(19.99);
    });

    it('should parse null values', () => {
      const yaml = `
value: null
`;
      const result = parseYAML<{ value: null }>(yaml);
      expect(result.value).toBeNull();
    });
  });

  describe('error handling', () => {
    it('should throw on invalid YAML syntax', () => {
      const invalidYaml = `
key: value
  bad indentation
    more bad: stuff
`;
      expect(() => parseYAML(invalidYaml)).toThrow();
    });

    it('should handle empty input', () => {
      const result = parseYAML('');
      expect(result).toBeNull();
    });

    it('should handle whitespace-only input', () => {
      const result = parseYAML('   \n   ');
      expect(result).toBeNull();
    });
  });

  describe('PARA entity parsing', () => {
    it('should parse project-like YAML frontmatter correctly', () => {
      const yaml = `
id: proj_abc123456789
name: Test Project
status: active
priority: high
created_at: 2026-01-27T00:00:00Z
updated_at: 2026-01-28T12:00:00Z
tags:
  - work
  - urgent
`;
      const result = parseYAML<{
        id: string;
        name: string;
        status: string;
        priority: string;
        created_at: string;
        updated_at: string;
        tags: string[];
      }>(yaml);

      expect(result.id).toBe('proj_abc123456789');
      expect(result.name).toBe('Test Project');
      expect(result.status).toBe('active');
      expect(typeof result.created_at).toBe('string');
      expect(typeof result.updated_at).toBe('string');
      expect(result.tags).toEqual(['work', 'urgent']);
    });

    it('should parse inbox item YAML correctly', () => {
      const yaml = `
id: inbox_xyz987654321
source: manual
captured_at: 2026-01-28T10:00:00Z
content: Review quarterly reports
`;
      const result = parseYAML<{
        id: string;
        source: string;
        captured_at: string;
        content: string;
      }>(yaml);

      expect(result.id).toBe('inbox_xyz987654321');
      expect(result.source).toBe('manual');
      expect(typeof result.captured_at).toBe('string');
      expect(result.content).toBe('Review quarterly reports');
    });
  });
});
