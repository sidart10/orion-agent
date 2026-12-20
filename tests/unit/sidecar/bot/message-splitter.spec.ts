/**
 * Message Splitter Unit Tests
 *
 * Splits long messages into platform-safe chunks respecting content structure.
 * Priority: paragraph breaks > newlines > sentence ends > hard limit.
 */

import { describe, it, expect } from 'vitest';
import { splitMessage } from '../../../../src-tauri/sidecar/bot/message-splitter.mjs';

describe('splitMessage', () => {
  // ─── Short / exact text ───────────────────────────────────────

  describe('no split needed', () => {
    it('returns single-element array for short text', () => {
      const result = splitMessage('Hello, world!', 100);
      expect(result).toEqual(['Hello, world!']);
    });

    it('returns single-element array for text exactly at maxLen', () => {
      const text = 'A'.repeat(100);
      const result = splitMessage(text, 100);
      expect(result).toEqual([text]);
    });

    it('returns single-element array for text shorter than maxLen', () => {
      const text = 'Short message';
      const result = splitMessage(text, 4096);
      expect(result).toEqual(['Short message']);
    });
  });

  // ─── Empty / null / undefined input ───────────────────────────

  describe('edge cases: empty/null/undefined', () => {
    it('returns [""] for empty string', () => {
      expect(splitMessage('', 100)).toEqual(['']);
    });

    it('returns [""] for null input', () => {
      expect(splitMessage(null as unknown as string, 100)).toEqual(['']);
    });

    it('returns [""] for undefined input', () => {
      expect(splitMessage(undefined as unknown as string, 100)).toEqual(['']);
    });
  });

  // ─── Paragraph break splitting ────────────────────────────────

  describe('splits at paragraph break (double newline)', () => {
    it('splits at the last paragraph break within maxLen', () => {
      const para1 = 'A'.repeat(40);
      const para2 = 'B'.repeat(40);
      const para3 = 'C'.repeat(40);
      const text = `${para1}\n\n${para2}\n\n${para3}`;
      const maxLen = 90;

      const result = splitMessage(text, maxLen);
      expect(result.length).toBeGreaterThan(1);
      // First chunk should contain para1 + para break
      expect(result[0]).toContain(para1);
      // All chunks must be <= maxLen
      for (const chunk of result) {
        expect(chunk.length).toBeLessThanOrEqual(maxLen);
      }
    });
  });

  // ─── Single newline fallback ──────────────────────────────────

  describe('falls back to single newline', () => {
    it('splits at the last single newline when no paragraph break available', () => {
      const line1 = 'A'.repeat(40);
      const line2 = 'B'.repeat(40);
      const line3 = 'C'.repeat(40);
      const text = `${line1}\n${line2}\n${line3}`;
      const maxLen = 85;

      const result = splitMessage(text, maxLen);
      expect(result.length).toBeGreaterThan(1);
      // First chunk should end at a newline boundary
      expect(result[0]).toContain(line1);
      for (const chunk of result) {
        expect(chunk.length).toBeLessThanOrEqual(maxLen);
      }
    });
  });

  // ─── Sentence boundary fallback ───────────────────────────────

  describe('falls back to sentence boundary', () => {
    it('splits at sentence end (. followed by space)', () => {
      // Create text with no newlines but with sentence boundaries
      // MIN_CHUNK_RATIO is 0.3, so with maxLen=100, min chunk is 30
      const sentence1 = 'A'.repeat(45) + '. ';
      const sentence2 = 'B'.repeat(60);
      const text = sentence1 + sentence2;
      const maxLen = 100;

      const result = splitMessage(text, maxLen);
      expect(result.length).toBeGreaterThan(1);
      // First chunk should end at the sentence boundary
      expect(result[0]).toMatch(/\.$/);
      for (const chunk of result) {
        expect(chunk.length).toBeLessThanOrEqual(maxLen);
      }
    });

    it('splits at exclamation mark sentence boundary', () => {
      const sentence1 = 'A'.repeat(45) + '! ';
      const sentence2 = 'B'.repeat(60);
      const text = sentence1 + sentence2;
      const maxLen = 100;

      const result = splitMessage(text, maxLen);
      expect(result.length).toBeGreaterThan(1);
      expect(result[0]).toMatch(/!$/);
    });

    it('splits at question mark sentence boundary', () => {
      const sentence1 = 'A'.repeat(45) + '? ';
      const sentence2 = 'B'.repeat(60);
      const text = sentence1 + sentence2;
      const maxLen = 100;

      const result = splitMessage(text, maxLen);
      expect(result.length).toBeGreaterThan(1);
      expect(result[0]).toMatch(/\?$/);
    });
  });

  // ─── Hard split ───────────────────────────────────────────────

  describe('hard split at maxLen as last resort', () => {
    it('splits at maxLen when no natural break point exists', () => {
      const text = 'A'.repeat(250);
      const maxLen = 100;

      const result = splitMessage(text, maxLen);
      expect(result.length).toBe(3);
      expect(result[0].length).toBe(100);
      expect(result[1].length).toBe(100);
      expect(result[2].length).toBe(50);
    });
  });

  // ─── Multiple chunks ─────────────────────────────────────────

  describe('multiple chunks for very long text', () => {
    it('produces correct number of chunks', () => {
      const text = 'A'.repeat(500);
      const maxLen = 100;

      const result = splitMessage(text, maxLen);
      expect(result.length).toBe(5);
    });

    it('all chunks combined equal original text (accounting for trim)', () => {
      const parts = Array.from({ length: 10 }, (_, i) =>
        String.fromCharCode(65 + i).repeat(40)
      );
      const text = parts.join('\n\n');
      const maxLen = 100;

      const result = splitMessage(text, maxLen);
      // Chunks should cover all original content
      const joined = result.join('');
      // Due to trimming, whitespace may be removed but content chars remain
      for (const part of parts) {
        expect(joined).toContain(part);
      }
    });
  });

  // ─── Chunk trimming ───────────────────────────────────────────

  describe('chunks are trimmed', () => {
    it('chunks have no leading whitespace', () => {
      const text = 'A'.repeat(50) + '\n\n' + '   ' + 'B'.repeat(50) + '\n\n' + 'C'.repeat(50);
      const maxLen = 60;

      const result = splitMessage(text, maxLen);
      for (const chunk of result) {
        expect(chunk).toBe(chunk.trimStart());
      }
    });

    it('chunks have no trailing whitespace', () => {
      const text = 'A'.repeat(50) + '   \n\n' + 'B'.repeat(50) + '   \n\n' + 'C'.repeat(50);
      const maxLen = 60;

      const result = splitMessage(text, maxLen);
      for (const chunk of result) {
        expect(chunk).toBe(chunk.trimEnd());
      }
    });
  });

  // ─── Each chunk <= maxLen ─────────────────────────────────────

  describe('size guarantee', () => {
    it('every chunk respects the maxLen constraint', () => {
      // Realistic long message with mixed structure
      const paragraphs = Array.from({ length: 20 }, (_, i) =>
        `Paragraph ${i}: ${'word '.repeat(50)}`
      );
      const text = paragraphs.join('\n\n');
      const maxLen = 200;

      const result = splitMessage(text, maxLen);
      expect(result.length).toBeGreaterThan(1);
      for (const chunk of result) {
        expect(chunk.length).toBeLessThanOrEqual(maxLen);
      }
    });
  });
});
