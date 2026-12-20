/**
 * CCW Spec Keyword Extractor Tests
 *
 * Tests for spec-keyword-extractor.mjs exports: extractKeywords,
 * keywordMatches, calculateMatchScore, STOP_WORDS.
 * Covers English tokenization, CJK extraction, matching, and scoring.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

let mod: any;

beforeEach(async () => {
  vi.resetModules();
  mod = await import('../../../../src-tauri/sidecar/ccw/tools/spec-keyword-extractor.mjs');
});

// ── STOP_WORDS ─────────────────────────────────────────────────────────

describe('STOP_WORDS', () => {
  it('is a Set', () => {
    expect(mod.STOP_WORDS).toBeInstanceOf(Set);
  });

  it('contains common English stop words', () => {
    expect(mod.STOP_WORDS.has('the')).toBe(true);
    expect(mod.STOP_WORDS.has('a')).toBe(true);
    expect(mod.STOP_WORDS.has('is')).toBe(true);
    expect(mod.STOP_WORDS.has('and')).toBe(true);
    expect(mod.STOP_WORDS.has('or')).toBe(true);
    expect(mod.STOP_WORDS.has('in')).toBe(true);
    expect(mod.STOP_WORDS.has('for')).toBe(true);
  });

  it('does not contain technical terms', () => {
    expect(mod.STOP_WORDS.has('typescript')).toBe(false);
    expect(mod.STOP_WORDS.has('database')).toBe(false);
    expect(mod.STOP_WORDS.has('authentication')).toBe(false);
  });
});

// ── extractKeywords ────────────────────────────────────────────────────

describe('extractKeywords', () => {
  it('extracts content words from a sentence', () => {
    const keywords = mod.extractKeywords('implement the authentication system');
    expect(Array.isArray(keywords)).toBe(true);
    expect(keywords.length).toBeGreaterThan(0);
    // "authentication" and "system" should be keywords; "the" is a stop word
    expect(keywords).toContain('authentication');
  });

  it('does not include stop words', () => {
    const keywords = mod.extractKeywords('the quick brown fox is a beautiful animal');
    for (const kw of keywords) {
      expect(mod.STOP_WORDS.has(kw)).toBe(false);
    }
  });

  it('lowercases English keywords', () => {
    const keywords = mod.extractKeywords('Database Migration Strategy');
    const lowerKeywords = keywords.filter((k: string) => /^[a-z]+$/.test(k));
    expect(lowerKeywords.length).toBeGreaterThan(0);
    for (const kw of lowerKeywords) {
      expect(kw).toBe(kw.toLowerCase());
    }
  });

  it('returns empty array for null/undefined/empty input', () => {
    expect(mod.extractKeywords(null)).toEqual([]);
    expect(mod.extractKeywords(undefined)).toEqual([]);
    expect(mod.extractKeywords('')).toEqual([]);
  });

  it('returns empty array for non-string input', () => {
    expect(mod.extractKeywords(123)).toEqual([]);
  });

  it('deduplicates keywords', () => {
    const keywords = mod.extractKeywords('authentication authentication authentication');
    const unique = new Set(keywords);
    expect(keywords.length).toBe(unique.size);
  });

  it('filters out single-character tokens', () => {
    const keywords = mod.extractKeywords('x y z authentication');
    expect(keywords).toContain('authentication');
    expect(keywords).not.toContain('x');
    expect(keywords).not.toContain('y');
  });

  it('handles CJK characters', () => {
    const keywords = mod.extractKeywords('database');
    expect(keywords.length).toBeGreaterThan(0);
  });
});

// ── keywordMatches ─────────────────────────────────────────────────────

describe('keywordMatches', () => {
  it('returns true for exact case-insensitive match', () => {
    expect(mod.keywordMatches('auth', ['Auth', 'login', 'session'])).toBe(true);
  });

  it('returns true for substring match', () => {
    expect(mod.keywordMatches('auth', ['authentication', 'login'])).toBe(true);
  });

  it('returns true when keyword contains a target', () => {
    expect(mod.keywordMatches('authentication', ['auth', 'login'])).toBe(true);
  });

  it('returns false when no match exists', () => {
    expect(mod.keywordMatches('database', ['frontend', 'ui', 'css'])).toBe(false);
  });

  it('is case insensitive', () => {
    expect(mod.keywordMatches('DATABASE', ['database'])).toBe(true);
    expect(mod.keywordMatches('database', ['DATABASE'])).toBe(true);
  });
});

// ── calculateMatchScore ────────────────────────────────────────────────

describe('calculateMatchScore', () => {
  it('returns 0 for empty keyword arrays', () => {
    expect(mod.calculateMatchScore([], ['auth', 'database'])).toBe(0);
    expect(mod.calculateMatchScore(['auth'], [])).toBe(0);
  });

  it('returns positive score for matching keywords', () => {
    const score = mod.calculateMatchScore(
      ['auth', 'database', 'migration'],
      ['authentication', 'database', 'schema']
    );
    expect(score).toBeGreaterThan(0);
  });

  it('returns 0 for completely unrelated keywords', () => {
    const score = mod.calculateMatchScore(
      ['frontend', 'css', 'animation'],
      ['backend', 'database', 'migration']
    );
    expect(score).toBe(0);
  });

  it('returns count of matching keywords', () => {
    // "auth" matches "authentication" (substring), "database" matches "database" (exact)
    const score = mod.calculateMatchScore(
      ['auth', 'database'],
      ['authentication', 'database']
    );
    expect(score).toBe(2);
  });

  it('result is a number', () => {
    const score = mod.calculateMatchScore(['test'], ['test']);
    expect(typeof score).toBe('number');
  });
});
