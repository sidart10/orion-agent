/**
 * Tests for Note Zod Schema
 * Story 4.9b: Create Notes Directory and Schema
 *
 * TDD Phase: RED - Write failing tests first
 */
import { describe, it, expect } from 'vitest';

// Import schemas - will fail until implemented
import {
  NoteMetaSchema,
  NoteIndexSchema,
  type NoteMeta,
  type NoteIndex,
} from '@/lib/para/schemas/note';

describe('NoteMetaSchema (Story 4.9b)', () => {
  const validNote = {
    id: 'note_research123abc',
    title: 'API Rate Limiting Best Practices',
    created_at: '2026-01-27T00:00:00Z',
  };

  describe('id validation', () => {
    it('should accept id starting with note_', () => {
      const result = NoteMetaSchema.safeParse(validNote);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.id).toBe('note_research123abc');
      }
    });

    it('should reject id not starting with note_', () => {
      const result = NoteMetaSchema.safeParse({
        ...validNote,
        id: 'proj_abc123456789',
      });
      expect(result.success).toBe(false);
    });

    it('should reject id starting with notes_ (singular required)', () => {
      const result = NoteMetaSchema.safeParse({
        ...validNote,
        id: 'notes_abc123456789',
      });
      expect(result.success).toBe(false);
    });

    it('should reject empty id', () => {
      const result = NoteMetaSchema.safeParse({
        ...validNote,
        id: '',
      });
      expect(result.success).toBe(false);
    });

    it('should reject missing id', () => {
      const { id, ...withoutId } = validNote;
      const result = NoteMetaSchema.safeParse(withoutId);
      expect(result.success).toBe(false);
    });
  });

  describe('title validation', () => {
    it('should accept non-empty title', () => {
      const result = NoteMetaSchema.safeParse(validNote);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.title).toBe('API Rate Limiting Best Practices');
      }
    });

    it('should accept single character title', () => {
      const result = NoteMetaSchema.safeParse({
        ...validNote,
        title: 'A',
      });
      expect(result.success).toBe(true);
    });

    it('should reject empty title', () => {
      const result = NoteMetaSchema.safeParse({
        ...validNote,
        title: '',
      });
      expect(result.success).toBe(false);
    });

    it('should reject missing title', () => {
      const { title, ...withoutTitle } = validNote;
      const result = NoteMetaSchema.safeParse(withoutTitle);
      expect(result.success).toBe(false);
    });
  });

  describe('optional content field', () => {
    it('should accept optional content as markdown string', () => {
      const result = NoteMetaSchema.safeParse({
        ...validNote,
        content: '# API Rate Limiting\n\nKey strategies:\n- Token bucket algorithm',
      });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.content).toContain('# API Rate Limiting');
      }
    });

    it('should accept note without content', () => {
      const result = NoteMetaSchema.safeParse(validNote);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.content).toBeUndefined();
      }
    });

    it('should accept empty content string', () => {
      const result = NoteMetaSchema.safeParse({
        ...validNote,
        content: '',
      });
      // Empty content is valid (optional field can be empty string)
      expect(result.success).toBe(true);
    });
  });

  describe('optional summary field', () => {
    it('should accept optional summary for previews', () => {
      const result = NoteMetaSchema.safeParse({
        ...validNote,
        summary: 'Research on API rate limiting strategies',
      });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.summary).toBe('Research on API rate limiting strategies');
      }
    });

    it('should accept note without summary', () => {
      const result = NoteMetaSchema.safeParse(validNote);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.summary).toBeUndefined();
      }
    });
  });

  describe('optional source field', () => {
    it('should accept optional source description', () => {
      const result = NoteMetaSchema.safeParse({
        ...validNote,
        source: 'blog article',
      });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.source).toBe('blog article');
      }
    });

    it('should accept various source types', () => {
      const sources = ['meeting notes', 'book excerpt', 'video transcript', 'personal reflection'];
      for (const source of sources) {
        const result = NoteMetaSchema.safeParse({
          ...validNote,
          source,
        });
        expect(result.success).toBe(true);
      }
    });
  });

  describe('optional source_url field', () => {
    it('should accept valid URL for source_url', () => {
      const result = NoteMetaSchema.safeParse({
        ...validNote,
        source_url: 'https://example.com/rate-limiting',
      });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.source_url).toBe('https://example.com/rate-limiting');
      }
    });

    it('should accept URL with path and query params', () => {
      const result = NoteMetaSchema.safeParse({
        ...validNote,
        source_url: 'https://docs.example.com/api/v2/rate-limiting?section=best-practices#intro',
      });
      expect(result.success).toBe(true);
    });

    it('should reject invalid URL format', () => {
      const result = NoteMetaSchema.safeParse({
        ...validNote,
        source_url: 'not-a-valid-url',
      });
      expect(result.success).toBe(false);
    });

    it('should reject URL without protocol', () => {
      const result = NoteMetaSchema.safeParse({
        ...validNote,
        source_url: 'example.com/path',
      });
      expect(result.success).toBe(false);
    });
  });

  describe('optional tags field', () => {
    it('should accept optional tags array', () => {
      const result = NoteMetaSchema.safeParse({
        ...validNote,
        tags: ['api', 'architecture', 'performance'],
      });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.tags).toEqual(['api', 'architecture', 'performance']);
      }
    });

    it('should accept empty tags array', () => {
      const result = NoteMetaSchema.safeParse({
        ...validNote,
        tags: [],
      });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.tags).toHaveLength(0);
      }
    });

    it('should accept note without tags', () => {
      const result = NoteMetaSchema.safeParse(validNote);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.tags).toBeUndefined();
      }
    });
  });

  describe('optional related_to field (entity references)', () => {
    it('should accept related_to with project references', () => {
      const result = NoteMetaSchema.safeParse({
        ...validNote,
        related_to: ['proj_backend456', 'proj_api789'],
      });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.related_to).toContain('proj_backend456');
      }
    });

    it('should accept related_to with area references', () => {
      const result = NoteMetaSchema.safeParse({
        ...validNote,
        related_to: ['area_engineering123'],
      });
      expect(result.success).toBe(true);
    });

    it('should accept related_to with contact references', () => {
      const result = NoteMetaSchema.safeParse({
        ...validNote,
        related_to: ['cont_johndoe456'],
      });
      expect(result.success).toBe(true);
    });

    it('should accept mixed entity references', () => {
      const result = NoteMetaSchema.safeParse({
        ...validNote,
        related_to: ['proj_backend456', 'area_engineering123', 'cont_johndoe456'],
      });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.related_to).toHaveLength(3);
      }
    });

    it('should accept empty related_to array', () => {
      const result = NoteMetaSchema.safeParse({
        ...validNote,
        related_to: [],
      });
      expect(result.success).toBe(true);
    });

    it('should accept note without related_to', () => {
      const result = NoteMetaSchema.safeParse(validNote);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.related_to).toBeUndefined();
      }
    });
  });

  describe('timestamp validation', () => {
    it('should accept valid ISO datetime for created_at', () => {
      const result = NoteMetaSchema.safeParse(validNote);
      expect(result.success).toBe(true);
    });

    it('should accept datetime with timezone offset', () => {
      const result = NoteMetaSchema.safeParse({
        ...validNote,
        created_at: '2026-01-27T12:00:00+05:30',
      });
      expect(result.success).toBe(true);
    });

    it('should reject invalid datetime format', () => {
      const result = NoteMetaSchema.safeParse({
        ...validNote,
        created_at: 'not-a-date',
      });
      expect(result.success).toBe(false);
    });

    it('should reject missing created_at', () => {
      const { created_at, ...withoutCreatedAt } = validNote;
      const result = NoteMetaSchema.safeParse(withoutCreatedAt);
      expect(result.success).toBe(false);
    });

    it('should accept optional updated_at timestamp', () => {
      const result = NoteMetaSchema.safeParse({
        ...validNote,
        updated_at: '2026-01-28T10:00:00Z',
      });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.updated_at).toBe('2026-01-28T10:00:00Z');
      }
    });

    it('should accept note without updated_at (optional)', () => {
      const result = NoteMetaSchema.safeParse(validNote);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.updated_at).toBeUndefined();
      }
    });

    it('should reject invalid updated_at format', () => {
      const result = NoteMetaSchema.safeParse({
        ...validNote,
        updated_at: 'invalid-date',
      });
      expect(result.success).toBe(false);
    });
  });

  describe('full note validation', () => {
    it('should accept complete valid note with all fields', () => {
      const fullNote = {
        id: 'note_research123',
        title: 'API Rate Limiting Best Practices',
        content: `# API Rate Limiting

Key strategies:
- Token bucket algorithm
- Sliding window counters`,
        summary: 'Research on API rate limiting strategies',
        source: 'blog article',
        source_url: 'https://example.com/rate-limiting',
        tags: ['api', 'architecture'],
        related_to: ['proj_backend456'],
        created_at: '2026-01-20T14:00:00Z',
        updated_at: '2026-01-27T10:00:00Z',
      };
      const result = NoteMetaSchema.safeParse(fullNote);
      expect(result.success).toBe(true);
    });

    it('should accept minimal valid note with only required fields', () => {
      const minimalNote = {
        id: 'note_minimal123',
        title: 'Quick thought',
        created_at: '2026-01-27T00:00:00Z',
      };
      const result = NoteMetaSchema.safeParse(minimalNote);
      expect(result.success).toBe(true);
    });

    it('should accept research note example from YAML spec', () => {
      const researchNote = {
        id: 'note_research123',
        title: 'API Rate Limiting Best Practices',
        content: `# API Rate Limiting
Key strategies:
- Token bucket algorithm
- Sliding window counters`,
        summary: 'Research on API rate limiting strategies',
        source: 'blog article',
        source_url: 'https://example.com/rate-limiting',
        tags: ['api', 'architecture'],
        related_to: ['proj_backend456'],
        created_at: '2026-01-20T14:00:00Z',
        updated_at: '2026-01-27T10:00:00Z',
      };
      const result = NoteMetaSchema.safeParse(researchNote);
      expect(result.success).toBe(true);
    });
  });
});

describe('NoteIndexSchema (Story 4.9b)', () => {
  it('should accept valid note index with notes array', () => {
    const index = {
      version: 1,
      updated_at: '2026-01-27T00:00:00Z',
      notes: [
        {
          id: 'note_abc123456789',
          title: 'Test Note',
          created_at: '2026-01-27T00:00:00Z',
        },
      ],
    };
    const result = NoteIndexSchema.safeParse(index);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.notes).toHaveLength(1);
    }
  });

  it('should accept index with multiple notes', () => {
    const index = {
      version: 1,
      updated_at: '2026-01-27T00:00:00Z',
      notes: [
        {
          id: 'note_first123',
          title: 'First Note',
          created_at: '2026-01-26T00:00:00Z',
        },
        {
          id: 'note_second456',
          title: 'Second Note',
          created_at: '2026-01-27T00:00:00Z',
          tags: ['important'],
        },
      ],
    };
    const result = NoteIndexSchema.safeParse(index);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.notes).toHaveLength(2);
    }
  });

  it('should accept empty notes array', () => {
    const index = {
      version: 1,
      updated_at: '2026-01-27T00:00:00Z',
      notes: [],
    };
    const result = NoteIndexSchema.safeParse(index);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.notes).toHaveLength(0);
    }
  });

  it('should reject missing version', () => {
    const index = {
      updated_at: '2026-01-27T00:00:00Z',
      notes: [],
    };
    const result = NoteIndexSchema.safeParse(index);
    expect(result.success).toBe(false);
  });

  it('should reject version 0', () => {
    const index = {
      version: 0,
      updated_at: '2026-01-27T00:00:00Z',
      notes: [],
    };
    const result = NoteIndexSchema.safeParse(index);
    expect(result.success).toBe(false);
  });

  it('should reject negative version', () => {
    const index = {
      version: -1,
      updated_at: '2026-01-27T00:00:00Z',
      notes: [],
    };
    const result = NoteIndexSchema.safeParse(index);
    expect(result.success).toBe(false);
  });

  it('should reject missing updated_at', () => {
    const index = {
      version: 1,
      notes: [],
    };
    const result = NoteIndexSchema.safeParse(index);
    expect(result.success).toBe(false);
  });

  it('should reject invalid updated_at format', () => {
    const index = {
      version: 1,
      updated_at: 'not-a-date',
      notes: [],
    };
    const result = NoteIndexSchema.safeParse(index);
    expect(result.success).toBe(false);
  });

  it('should reject missing notes array', () => {
    const index = {
      version: 1,
      updated_at: '2026-01-27T00:00:00Z',
    };
    const result = NoteIndexSchema.safeParse(index);
    expect(result.success).toBe(false);
  });

  it('should reject invalid note in array', () => {
    const index = {
      version: 1,
      updated_at: '2026-01-27T00:00:00Z',
      notes: [{ invalid: 'note' }],
    };
    const result = NoteIndexSchema.safeParse(index);
    expect(result.success).toBe(false);
  });

  it('should reject note with missing required fields in array', () => {
    const index = {
      version: 1,
      updated_at: '2026-01-27T00:00:00Z',
      notes: [
        {
          id: 'note_abc123',
          // missing title and created_at
        },
      ],
    };
    const result = NoteIndexSchema.safeParse(index);
    expect(result.success).toBe(false);
  });
});

describe('Type exports (Story 4.9b)', () => {
  it('should export NoteMeta type', () => {
    const note: NoteMeta = {
      id: 'note_test123456',
      title: 'Test Note',
      created_at: '2026-01-27T00:00:00Z',
    };
    expect(note.title).toBe('Test Note');
  });

  it('should export NoteMeta type with optional fields', () => {
    const note: NoteMeta = {
      id: 'note_test123456',
      title: 'Test Note',
      content: 'Some content',
      summary: 'A summary',
      source: 'meeting',
      source_url: 'https://example.com',
      tags: ['tag1'],
      related_to: ['proj_123'],
      created_at: '2026-01-27T00:00:00Z',
      updated_at: '2026-01-27T00:00:00Z',
    };
    expect(note.content).toBe('Some content');
    expect(note.tags).toEqual(['tag1']);
  });

  it('should export NoteIndex type', () => {
    const index: NoteIndex = {
      version: 1,
      updated_at: '2026-01-27T00:00:00Z',
      notes: [],
    };
    expect(index.version).toBe(1);
  });

  it('should export NoteIndex type with notes', () => {
    const index: NoteIndex = {
      version: 1,
      updated_at: '2026-01-27T00:00:00Z',
      notes: [
        {
          id: 'note_test123',
          title: 'Test',
          created_at: '2026-01-27T00:00:00Z',
        },
      ],
    };
    expect(index.notes).toHaveLength(1);
  });
});
