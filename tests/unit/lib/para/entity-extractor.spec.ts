/**
 * Tests for PARA Entity Extractor Module
 * TDD Phase 2.1: Entity Extraction for Auto-Assignment
 *
 * TDD Phase: RED - Write failing tests first
 *
 * This module provides:
 * - extractContacts(): Extract email, phone, mentions, names from text
 * - extractDates(): Extract and parse dates with deadline/event detection
 * - extractKeywords(): Extract project/area/resource keywords and hashtags
 * - extractOrganizations(): Extract company and organization names
 * - extractAll(): Combined extraction returning ExtractionResult
 *
 * Uses neverthrow Result pattern where appropriate for error handling.
 */
import { describe, it, expect, beforeEach } from 'vitest';

// Import from non-existent module - WILL FAIL until implemented
import {
  extractContacts,
  extractDates,
  extractKeywords,
  extractOrganizations,
  extractAll,
  type ContactEntity,
  type DateEntity,
  type ExtractedKeywords,
  type ExtractionResult,
} from '@/lib/para/entity-extractor';

// =============================================================================
// Test Data Fixtures
// =============================================================================

/** Sample text with multiple entity types */
const complexText = `
  Email john@acme.com by March 15 about the #urgent launch.
  Also cc: sarah.jones@example.org and @mike_dev.
  Meeting with Dr. Emily Chen at Google Inc. on next Monday at 3pm.
  Call +1-555-123-4567 before the deadline.
`;

/** Text with no extractable entities */
const emptyEntityText = 'Just some plain text without any entities.';

/** Text with edge cases */
const edgeCaseText = `
  Multiple emails: test@test.com, another@domain.co.uk, weird+tag@sub.domain.org
  Phones: (800) 555-1234, 555.123.4567, 1-800-FLOWERS
  Dates: 01/15/2026, 2026-03-20, sometime next month
  Organizations: Apple Inc., Microsoft Corp., Amazon.com LLC
`;

// =============================================================================
// Contact Extraction Tests
// =============================================================================

describe('extractContacts (TDD Phase 2.1 - Entity Extraction)', () => {
  describe('email extraction', () => {
    it('should extract single email address', () => {
      const result = extractContacts('Contact john@example.com for details');

      expect(result).toHaveLength(1);
      expect(result[0]).toEqual({
        type: 'email',
        value: 'john@example.com',
      });
    });

    it('should extract multiple emails from text', () => {
      const result = extractContacts(
        'Send to alice@foo.com and bob@bar.org'
      );

      expect(result).toHaveLength(2);
      expect(result.map((c) => c.value)).toContain('alice@foo.com');
      expect(result.map((c) => c.value)).toContain('bob@bar.org');
    });

    it('should handle emails with subdomains', () => {
      const result = extractContacts('Email user@mail.company.co.uk');

      expect(result).toHaveLength(1);
      expect(result[0].value).toBe('user@mail.company.co.uk');
    });

    it('should handle emails with plus tags', () => {
      const result = extractContacts('Use test+newsletter@gmail.com');

      expect(result).toHaveLength(1);
      expect(result[0].value).toBe('test+newsletter@gmail.com');
    });

    it('should handle emails with dots in local part', () => {
      const result = extractContacts('Contact john.doe.smith@example.com');

      expect(result).toHaveLength(1);
      expect(result[0].value).toBe('john.doe.smith@example.com');
    });
  });

  describe('mention extraction', () => {
    it('should extract @mentions as potential contacts', () => {
      const result = extractContacts('Talk to @johndoe about it');

      expect(result).toHaveLength(1);
      expect(result[0]).toEqual({
        type: 'mention',
        value: 'johndoe',
      });
    });

    it('should extract multiple @mentions', () => {
      const result = extractContacts('CC @alice and @bob_smith');

      expect(result).toHaveLength(2);
      expect(result.map((c) => c.value)).toContain('alice');
      expect(result.map((c) => c.value)).toContain('bob_smith');
    });

    it('should handle mentions with underscores and numbers', () => {
      const result = extractContacts('Ask @user_123 or @dev99');

      expect(result).toHaveLength(2);
      expect(result.map((c) => c.value)).toContain('user_123');
      expect(result.map((c) => c.value)).toContain('dev99');
    });
  });

  describe('phone number extraction', () => {
    it('should extract phone numbers in US format with country code', () => {
      const result = extractContacts('Call +1-555-123-4567');

      expect(result).toHaveLength(1);
      expect(result[0].type).toBe('phone');
      expect(result[0].value).toMatch(/555.*123.*4567/);
    });

    it('should extract phone numbers with parentheses', () => {
      const result = extractContacts('Phone: (555) 123-4567');

      expect(result).toHaveLength(1);
      expect(result[0].type).toBe('phone');
    });

    it('should extract phone numbers with dots', () => {
      const result = extractContacts('Call me at 555.123.4567');

      expect(result).toHaveLength(1);
      expect(result[0].type).toBe('phone');
    });

    it('should extract phone numbers without separators', () => {
      const result = extractContacts('Dial 5551234567');

      expect(result).toHaveLength(1);
      expect(result[0].type).toBe('phone');
    });

    it('should extract multiple phone numbers', () => {
      const result = extractContacts(
        'Office: (555) 111-2222, Mobile: 555-333-4444'
      );

      expect(result).toHaveLength(2);
      expect(result.every((c) => c.type === 'phone')).toBe(true);
    });
  });

  describe('name extraction', () => {
    it('should extract names with titles', () => {
      const result = extractContacts('Meeting with Dr. John Smith');

      expect(result.some((c) => c.type === 'name')).toBe(true);
      const nameContact = result.find((c) => c.type === 'name');
      expect(nameContact?.value).toContain('Dr.');
      expect(nameContact?.value).toContain('John Smith');
    });

    it('should extract names with Mr./Mrs./Ms. titles', () => {
      const result = extractContacts('Contact Mr. Robert Johnson');

      expect(result.some((c) => c.type === 'name')).toBe(true);
      const nameContact = result.find((c) => c.type === 'name');
      expect(nameContact?.value).toContain('Mr.');
    });

    it('should extract names with Prof. title', () => {
      const result = extractContacts('Speak with Prof. Maria Garcia');

      expect(result.some((c) => c.type === 'name')).toBe(true);
      const nameContact = result.find((c) => c.type === 'name');
      expect(nameContact?.value).toContain('Prof.');
    });
  });

  describe('edge cases', () => {
    it('should handle empty text', () => {
      const result = extractContacts('');

      expect(result).toEqual([]);
    });

    it('should handle text with no contacts', () => {
      const result = extractContacts('Just some regular text here.');

      expect(result).toEqual([]);
    });

    it('should handle whitespace-only text', () => {
      const result = extractContacts('   \n\t   ');

      expect(result).toEqual([]);
    });

    it('should deduplicate identical contacts', () => {
      const result = extractContacts(
        'Email john@test.com, also john@test.com again'
      );

      expect(result).toHaveLength(1);
    });

    it('should not extract invalid email-like strings', () => {
      const result = extractContacts('This is not@valid or @');

      // Should not match incomplete patterns
      expect(result.filter((c) => c.type === 'email')).toHaveLength(0);
    });
  });

  describe('confidence scores', () => {
    it('should include confidence score when available', () => {
      const result = extractContacts('Email john@example.com');

      expect(result[0]).toHaveProperty('confidence');
      expect(result[0].confidence).toBeGreaterThanOrEqual(0);
      expect(result[0].confidence).toBeLessThanOrEqual(1);
    });
  });
});

// =============================================================================
// Date Extraction Tests
// =============================================================================

describe('extractDates (TDD Phase 2.1 - Entity Extraction)', () => {
  describe('explicit date extraction', () => {
    it('should extract explicit dates with month names', () => {
      const result = extractDates('Complete by March 15');

      expect(result).toHaveLength(1);
      expect(result[0].text).toContain('March 15');
      expect(result[0].parsed).toMatch(/2026-03-15/);
    });

    it('should extract dates with year', () => {
      const result = extractDates('Due January 1, 2027');

      expect(result).toHaveLength(1);
      expect(result[0].parsed).toMatch(/2027-01-01/);
    });

    it('should extract dates in MM/DD/YYYY format', () => {
      const result = extractDates('Submit by 03/20/2026');

      expect(result).toHaveLength(1);
      expect(result[0].parsed).toMatch(/2026-03-20/);
    });

    it('should extract dates in YYYY-MM-DD format', () => {
      const result = extractDates('Deadline: 2026-04-15');

      expect(result).toHaveLength(1);
      expect(result[0].parsed).toBe('2026-04-15');
    });

    it('should extract dates in DD Month YYYY format', () => {
      const result = extractDates('Meeting on 15 April 2026');

      expect(result).toHaveLength(1);
      expect(result[0].parsed).toMatch(/2026-04-15/);
    });
  });

  describe('relative date extraction', () => {
    it('should extract "next Friday" relative to today', () => {
      const result = extractDates('Meet by next Friday');

      expect(result).toHaveLength(1);
      expect(result[0].text).toContain('next Friday');
      expect(result[0].parsed).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    it('should extract "next Monday" relative to today', () => {
      const result = extractDates('Call on next Monday');

      expect(result).toHaveLength(1);
      expect(result[0].text).toContain('next Monday');
    });

    it('should extract "tomorrow"', () => {
      const result = extractDates('Need this tomorrow');

      expect(result).toHaveLength(1);
      expect(result[0].text).toContain('tomorrow');
    });

    it('should extract "today"', () => {
      const result = extractDates('Do it today');

      expect(result).toHaveLength(1);
      expect(result[0].text).toContain('today');
    });

    it('should extract "this week"', () => {
      const result = extractDates('Finish this week');

      expect(result).toHaveLength(1);
      expect(result[0].text).toContain('this week');
    });

    it('should extract "next week"', () => {
      const result = extractDates('Start next week');

      expect(result).toHaveLength(1);
      expect(result[0].text).toContain('next week');
    });
  });

  describe('duration-based dates', () => {
    it('should extract "in X days" format', () => {
      const result = extractDates('Complete in 3 days');

      expect(result).toHaveLength(1);
      expect(result[0].text).toContain('3 days');
      expect(result[0].parsed).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    it('should extract "in X weeks" format', () => {
      const result = extractDates('Review in 2 weeks');

      expect(result).toHaveLength(1);
      expect(result[0].text).toContain('2 weeks');
    });

    it('should extract "in X months" format', () => {
      const result = extractDates('Launch in 3 months');

      expect(result).toHaveLength(1);
      expect(result[0].text).toContain('3 months');
    });
  });

  describe('deadline detection', () => {
    it('should detect "due by" as deadline type', () => {
      const result = extractDates('Due by March 15');

      expect(result).toHaveLength(1);
      expect(result[0].type).toBe('deadline');
    });

    it('should detect "deadline:" as deadline type', () => {
      const result = extractDates('Deadline: April 1st');

      expect(result).toHaveLength(1);
      expect(result[0].type).toBe('deadline');
    });

    it('should detect "before" as deadline type', () => {
      const result = extractDates('Submit before June 30');

      expect(result).toHaveLength(1);
      expect(result[0].type).toBe('deadline');
    });

    it('should detect "no later than" as deadline type', () => {
      const result = extractDates('Deliver no later than May 5');

      expect(result).toHaveLength(1);
      expect(result[0].type).toBe('deadline');
    });

    it('should detect "by" as deadline type', () => {
      const result = extractDates('Finish by Friday');

      expect(result).toHaveLength(1);
      expect(result[0].type).toBe('deadline');
    });
  });

  describe('event detection', () => {
    it('should detect "meet on" as event type', () => {
      const result = extractDates('Meet on Monday');

      expect(result).toHaveLength(1);
      expect(result[0].type).toBe('event');
    });

    it('should detect "scheduled for" as event type', () => {
      const result = extractDates('Call scheduled for 3pm');

      expect(result).toHaveLength(1);
      expect(result[0].type).toBe('event');
    });

    it('should detect "meeting on" as event type', () => {
      const result = extractDates('Team meeting on Tuesday');

      expect(result).toHaveLength(1);
      expect(result[0].type).toBe('event');
    });

    it('should detect "appointment" as event type', () => {
      const result = extractDates('Appointment at 2pm tomorrow');

      expect(result).toHaveLength(1);
      expect(result[0].type).toBe('event');
    });
  });

  describe('time extraction', () => {
    it('should extract time component in 12-hour format', () => {
      const result = extractDates('Meeting at 3pm');

      expect(result).toHaveLength(1);
      expect(result[0].time).toMatch(/15:00|3:00\s*PM/i);
    });

    it('should extract time component in 24-hour format', () => {
      const result = extractDates('Call at 14:30');

      expect(result).toHaveLength(1);
      expect(result[0].time).toMatch(/14:30/);
    });

    it('should extract time with AM/PM', () => {
      const result = extractDates('Start at 9:30 AM');

      expect(result).toHaveLength(1);
      expect(result[0].time).toMatch(/9:30|09:30/);
    });
  });

  describe('confidence scores', () => {
    it('should have high confidence for explicit dates', () => {
      const result = extractDates('Due March 15, 2026');

      expect(result[0].confidence).toBeGreaterThanOrEqual(0.8);
    });

    it('should have lower confidence for ambiguous dates', () => {
      const result = extractDates('sometime next month');

      expect(result).toHaveLength(1);
      expect(result[0].confidence).toBeLessThan(0.8);
    });

    it('should have medium confidence for relative dates', () => {
      const result = extractDates('next Friday');

      expect(result[0].confidence).toBeGreaterThan(0.5);
      expect(result[0].confidence).toBeLessThanOrEqual(0.9);
    });
  });

  describe('edge cases', () => {
    it('should return empty for no dates', () => {
      const result = extractDates('no dates here');

      expect(result).toEqual([]);
    });

    it('should handle empty text', () => {
      const result = extractDates('');

      expect(result).toEqual([]);
    });

    it('should handle multiple dates in one text', () => {
      const result = extractDates(
        'Start March 1 and finish by March 15'
      );

      expect(result).toHaveLength(2);
    });

    it('should not extract numbers that look like dates but are not', () => {
      const result = extractDates('Version 2.15.0 released');

      // Should not interpret version numbers as dates
      expect(result).toHaveLength(0);
    });
  });
});

// =============================================================================
// Keyword Extraction Tests
// =============================================================================

describe('extractKeywords (TDD Phase 2.1 - Entity Extraction)', () => {
  describe('project-related keywords', () => {
    it('should extract "launch" as project keyword', () => {
      const result = extractKeywords('Need to launch the new feature');

      expect(result.project).toContain('launch');
    });

    it('should extract "complete" as project keyword', () => {
      const result = extractKeywords('Complete the documentation');

      expect(result.project).toContain('complete');
    });

    it('should extract "finish" as project keyword', () => {
      const result = extractKeywords('Finish the prototype');

      expect(result.project).toContain('finish');
    });

    it('should extract "deliver" as project keyword', () => {
      const result = extractKeywords('Deliver the final version');

      expect(result.project).toContain('deliver');
    });

    it('should extract "ship" as project keyword', () => {
      const result = extractKeywords('Ship version 2.0');

      expect(result.project).toContain('ship');
    });

    it('should extract "release" as project keyword', () => {
      const result = extractKeywords('Release the update');

      expect(result.project).toContain('release');
    });

    it('should extract "build" as project keyword', () => {
      const result = extractKeywords('Build the dashboard');

      expect(result.project).toContain('build');
    });

    it('should extract "deploy" as project keyword', () => {
      const result = extractKeywords('Deploy to production');

      expect(result.project).toContain('deploy');
    });
  });

  describe('area-related keywords', () => {
    it('should extract "maintain" as area keyword', () => {
      const result = extractKeywords('Maintain the server infrastructure');

      expect(result.area).toContain('maintain');
    });

    it('should extract "manage" as area keyword', () => {
      const result = extractKeywords('Manage team communications');

      expect(result.area).toContain('manage');
    });

    it('should extract "track" as area keyword', () => {
      const result = extractKeywords('Track monthly expenses');

      expect(result.area).toContain('track');
    });

    it('should extract "ensure" as area keyword', () => {
      const result = extractKeywords('Ensure code quality');

      expect(result.area).toContain('ensure');
    });

    it('should extract "ongoing" as area keyword', () => {
      const result = extractKeywords('Ongoing client support');

      expect(result.area).toContain('ongoing');
    });

    it('should extract "regular" as area keyword', () => {
      const result = extractKeywords('Regular backups needed');

      expect(result.area).toContain('regular');
    });

    it('should extract "monitor" as area keyword', () => {
      const result = extractKeywords('Monitor system performance');

      expect(result.area).toContain('monitor');
    });
  });

  describe('resource-related keywords', () => {
    it('should extract "article" as resource keyword', () => {
      const result = extractKeywords('Read this article on AI');

      expect(result.resource).toContain('article');
    });

    it('should extract "research" as resource keyword', () => {
      const result = extractKeywords('Research best practices');

      expect(result.resource).toContain('research');
    });

    it('should extract "learn" as resource keyword', () => {
      const result = extractKeywords('Learn about TypeScript');

      expect(result.resource).toContain('learn');
    });

    it('should extract "reference" as resource keyword', () => {
      const result = extractKeywords('Keep for reference');

      expect(result.resource).toContain('reference');
    });

    it('should extract "how-to" as resource keyword', () => {
      const result = extractKeywords('How-to guide for setup');

      expect(result.resource).toContain('how-to');
    });

    it('should extract "tutorial" as resource keyword', () => {
      const result = extractKeywords('Tutorial on React hooks');

      expect(result.resource).toContain('tutorial');
    });

    it('should extract "documentation" as resource keyword', () => {
      const result = extractKeywords('Documentation for the API');

      expect(result.resource).toContain('documentation');
    });

    it('should extract "guide" as resource keyword', () => {
      const result = extractKeywords('Guide to best practices');

      expect(result.resource).toContain('guide');
    });
  });

  describe('hashtag extraction', () => {
    it('should extract hashtags as custom tags', () => {
      const result = extractKeywords('Task is #urgent #work');

      expect(result.tags).toContain('urgent');
      expect(result.tags).toContain('work');
    });

    it('should extract single hashtag', () => {
      const result = extractKeywords('Mark as #important');

      expect(result.tags).toContain('important');
    });

    it('should handle hashtags with numbers', () => {
      const result = extractKeywords('Priority #p1 task');

      expect(result.tags).toContain('p1');
    });

    it('should handle hashtags with underscores', () => {
      const result = extractKeywords('Tag #follow_up');

      expect(result.tags).toContain('follow_up');
    });

    it('should not include the # symbol in tag value', () => {
      const result = extractKeywords('#test');

      expect(result.tags).toContain('test');
      expect(result.tags).not.toContain('#test');
    });
  });

  describe('action verb extraction', () => {
    it('should extract "review" as action', () => {
      const result = extractKeywords('Review the proposal');

      expect(result.actions).toContain('review');
    });

    it('should extract "send" as action', () => {
      const result = extractKeywords('Send the report');

      expect(result.actions).toContain('send');
    });

    it('should extract "create" as action', () => {
      const result = extractKeywords('Create a new document');

      expect(result.actions).toContain('create');
    });

    it('should extract "write" as action', () => {
      const result = extractKeywords('Write the summary');

      expect(result.actions).toContain('write');
    });

    it('should extract "call" as action', () => {
      const result = extractKeywords('Call the client');

      expect(result.actions).toContain('call');
    });

    it('should extract "email" as action', () => {
      const result = extractKeywords('Email the team');

      expect(result.actions).toContain('email');
    });

    it('should extract "schedule" as action', () => {
      const result = extractKeywords('Schedule a meeting');

      expect(result.actions).toContain('schedule');
    });

    it('should extract "update" as action', () => {
      const result = extractKeywords('Update the database');

      expect(result.actions).toContain('update');
    });
  });

  describe('normalization', () => {
    it('should normalize keywords to lowercase', () => {
      const result = extractKeywords('LAUNCH the FEATURE');

      expect(result.project).toContain('launch');
      expect(result.project).not.toContain('LAUNCH');
    });

    it('should deduplicate keywords', () => {
      const result = extractKeywords('Launch then launch again');

      const launchCount = result.project.filter(
        (k) => k === 'launch'
      ).length;
      expect(launchCount).toBe(1);
    });
  });

  describe('edge cases', () => {
    it('should return empty arrays for text with no keywords', () => {
      const result = extractKeywords('The quick brown fox');

      expect(result.project).toEqual([]);
      expect(result.area).toEqual([]);
      expect(result.resource).toEqual([]);
      expect(result.actions).toEqual([]);
      expect(result.tags).toEqual([]);
    });

    it('should handle empty text', () => {
      const result = extractKeywords('');

      expect(result.project).toEqual([]);
      expect(result.area).toEqual([]);
      expect(result.resource).toEqual([]);
      expect(result.actions).toEqual([]);
      expect(result.tags).toEqual([]);
    });

    it('should return ExtractedKeywords structure', () => {
      const result = extractKeywords('Test text');

      expect(result).toHaveProperty('project');
      expect(result).toHaveProperty('area');
      expect(result).toHaveProperty('resource');
      expect(result).toHaveProperty('actions');
      expect(result).toHaveProperty('tags');
      expect(Array.isArray(result.project)).toBe(true);
      expect(Array.isArray(result.area)).toBe(true);
      expect(Array.isArray(result.resource)).toBe(true);
      expect(Array.isArray(result.actions)).toBe(true);
      expect(Array.isArray(result.tags)).toBe(true);
    });
  });
});

// =============================================================================
// Organization Extraction Tests
// =============================================================================

describe('extractOrganizations (TDD Phase 2.1 - Entity Extraction)', () => {
  describe('company names with suffixes', () => {
    it('should extract company names with Inc.', () => {
      const result = extractOrganizations('Meeting with Acme Inc.');

      expect(result).toContain('Acme Inc.');
    });

    it('should extract company names with LLC', () => {
      const result = extractOrganizations('Partner with TechCorp LLC');

      expect(result).toContain('TechCorp LLC');
    });

    it('should extract company names with Ltd.', () => {
      const result = extractOrganizations('Contract with Global Ltd.');

      expect(result).toContain('Global Ltd.');
    });

    it('should extract company names with Corp.', () => {
      const result = extractOrganizations('Email from Microsoft Corp.');

      expect(result).toContain('Microsoft Corp.');
    });

    it('should extract company names with Co.', () => {
      const result = extractOrganizations('Visit Smith Co. office');

      expect(result).toContain('Smith Co.');
    });

    it('should extract company names with Corporation', () => {
      const result = extractOrganizations('Oracle Corporation meeting');

      expect(result).toContain('Oracle Corporation');
    });

    it('should extract company names with Company', () => {
      const result = extractOrganizations('The Ford Motor Company');

      expect(result).toContain('Ford Motor Company');
    });
  });

  describe('contextual organization extraction', () => {
    it('should extract organizations from context clues', () => {
      const result = extractOrganizations('Meeting with the Google team');

      expect(result).toContain('Google');
    });

    it('should extract organizations after "at"', () => {
      const result = extractOrganizations('She works at Apple');

      expect(result).toContain('Apple');
    });

    it('should extract organizations after "from"', () => {
      const result = extractOrganizations('Representative from Amazon');

      expect(result).toContain('Amazon');
    });

    it('should extract organizations with "team" suffix', () => {
      const result = extractOrganizations('Sync with Netflix team');

      expect(result).toContain('Netflix');
    });
  });

  describe('abbreviation handling', () => {
    it('should handle Inc abbreviation with period', () => {
      const result = extractOrganizations('Acme Inc. headquarters');

      expect(result).toContain('Acme Inc.');
    });

    it('should handle Inc abbreviation without period', () => {
      const result = extractOrganizations('Acme Inc is hiring');

      expect(result.some((o) => o.includes('Acme'))).toBe(true);
    });

    it('should handle multiple abbreviation styles', () => {
      const result = extractOrganizations(
        'Acme Inc., TechCorp LLC, and Global Ltd.'
      );

      expect(result).toHaveLength(3);
    });
  });

  describe('edge cases', () => {
    it('should handle empty text', () => {
      const result = extractOrganizations('');

      expect(result).toEqual([]);
    });

    it('should handle text with no organizations', () => {
      const result = extractOrganizations('Just a regular sentence.');

      expect(result).toEqual([]);
    });

    it('should deduplicate organizations', () => {
      const result = extractOrganizations(
        'Google is great. I love Google.'
      );

      const googleCount = result.filter((o) => o === 'Google').length;
      expect(googleCount).toBeLessThanOrEqual(1);
    });

    it('should handle organizations with special characters', () => {
      const result = extractOrganizations('Yahoo! news');

      expect(result.some((o) => o.includes('Yahoo'))).toBe(true);
    });
  });
});

// =============================================================================
// Combined Extraction Tests
// =============================================================================

describe('extractAll (TDD Phase 2.1 - Entity Extraction)', () => {
  it('should extract all entity types from text', () => {
    const text = 'Email john@acme.com by March 15 about the #urgent launch';
    const result = extractAll(text);

    expect(result.contacts).toHaveLength(1);
    expect(result.contacts[0].type).toBe('email');
    expect(result.contacts[0].value).toBe('john@acme.com');

    expect(result.dates).toHaveLength(1);
    expect(result.dates[0].parsed).toMatch(/2026-03-15/);

    expect(result.keywords.tags).toContain('urgent');
    expect(result.keywords.project).toContain('launch');
  });

  it('should return ExtractionResult type structure', () => {
    const result = extractAll('Test text');

    expect(result).toHaveProperty('contacts');
    expect(result).toHaveProperty('dates');
    expect(result).toHaveProperty('keywords');
    expect(result).toHaveProperty('organizations');

    expect(Array.isArray(result.contacts)).toBe(true);
    expect(Array.isArray(result.dates)).toBe(true);
    expect(typeof result.keywords).toBe('object');
    expect(Array.isArray(result.organizations)).toBe(true);
  });

  it('should handle complex text with multiple entity types', () => {
    const result = extractAll(complexText);

    // Should have contacts (emails, mentions, phone, name)
    expect(result.contacts.length).toBeGreaterThan(0);

    // Should have dates
    expect(result.dates.length).toBeGreaterThan(0);

    // Should have organizations
    expect(result.organizations).toContain('Google Inc.');

    // Should have keywords
    expect(result.keywords.tags).toContain('urgent');
  });

  it('should handle empty text', () => {
    const result = extractAll('');

    expect(result.contacts).toEqual([]);
    expect(result.dates).toEqual([]);
    expect(result.keywords.project).toEqual([]);
    expect(result.keywords.area).toEqual([]);
    expect(result.keywords.resource).toEqual([]);
    expect(result.keywords.actions).toEqual([]);
    expect(result.keywords.tags).toEqual([]);
    expect(result.organizations).toEqual([]);
  });

  it('should handle text with no extractable entities', () => {
    const result = extractAll(emptyEntityText);

    expect(result.contacts).toEqual([]);
    expect(result.dates).toEqual([]);
    expect(result.organizations).toEqual([]);
  });

  it('should handle edge case text', () => {
    const result = extractAll(edgeCaseText);

    // Multiple emails
    expect(result.contacts.filter((c) => c.type === 'email').length).toBeGreaterThanOrEqual(3);

    // Multiple phones
    expect(result.contacts.filter((c) => c.type === 'phone').length).toBeGreaterThanOrEqual(2);

    // Multiple organizations
    expect(result.organizations.length).toBeGreaterThanOrEqual(3);
  });
});

// =============================================================================
// Type Exports Tests
// =============================================================================

describe('Type exports (TDD Phase 2.1 - Entity Extraction)', () => {
  it('should export ContactEntity type', () => {
    const mockContact: ContactEntity = {
      type: 'email',
      value: 'test@example.com',
      confidence: 0.95,
    };
    expect(mockContact.type).toBe('email');
  });

  it('should export DateEntity type', () => {
    const mockDate: DateEntity = {
      text: 'March 15',
      parsed: '2026-03-15',
      type: 'deadline',
      confidence: 0.9,
      time: '14:00',
    };
    expect(mockDate.type).toBe('deadline');
  });

  it('should export ExtractedKeywords type', () => {
    const mockKeywords: ExtractedKeywords = {
      project: ['launch'],
      area: ['maintain'],
      resource: ['article'],
      actions: ['review'],
      tags: ['urgent'],
    };
    expect(mockKeywords.project).toContain('launch');
  });

  it('should export ExtractionResult type', () => {
    const mockResult: ExtractionResult = {
      contacts: [],
      dates: [],
      keywords: {
        project: [],
        area: [],
        resource: [],
        actions: [],
        tags: [],
      },
      organizations: [],
    };
    expect(mockResult).toHaveProperty('contacts');
  });
});
