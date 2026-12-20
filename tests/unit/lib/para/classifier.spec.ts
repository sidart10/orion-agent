/**
 * Tests for PARA Auto-Assignment Classifier
 * Phase 2.2: Classification Logic
 *
 * TDD Phase: RED - Write failing tests first
 *
 * Classification Rules:
 * - PROJECT: Has deadline OR clear "done" state
 * - AREA: Ongoing responsibility (manage, maintain, track, ensure)
 * - RESOURCE: Reference material, learning, interest only
 * - UNKNOWN: Ambiguous, keep in inbox
 */

import { describe, it, expect } from 'vitest';

// Import the classifier function - will fail until implemented
import { classify } from '@/lib/para/classifier';
import type {
  ClassificationResult,
  ParaCategory,
  ExtractionResult,
} from '@/lib/para/classifier';

// =============================================================================
// Test Helpers
// =============================================================================

/**
 * Creates a minimal extraction result with optional overrides
 */
function createExtractionResult(
  overrides: Partial<ExtractionResult> = {}
): ExtractionResult {
  return {
    dates: [],
    entities: [],
    keywords: [],
    urls: [],
    ...overrides,
  };
}

/**
 * Creates a date entity for testing
 */
function createDateEntity(
  type: 'deadline' | 'scheduled' | 'reminder' | 'reference',
  parsed: string,
  confidence: number = 0.9
) {
  return { type, parsed, confidence };
}

// =============================================================================
// PROJECT Classification Tests
// =============================================================================
describe('Classifier', () => {
  describe('PROJECT classification', () => {
    it('should classify as PROJECT when explicit deadline present', () => {
      const entities = createExtractionResult({
        dates: [createDateEntity('deadline', '2026-03-15', 0.9)],
      });

      const result = classify(entities, 'Finish report by March 15');

      expect(result.category).toBe('project');
      expect(result.confidence).toBeGreaterThanOrEqual(0.7);
    });

    it('should classify as PROJECT for high-confidence deadline', () => {
      const entities = createExtractionResult({
        dates: [createDateEntity('deadline', '2026-02-28', 0.95)],
      });

      const result = classify(entities, 'Submit proposal by end of February');

      expect(result.category).toBe('project');
      expect(result.confidence).toBeGreaterThanOrEqual(0.8);
    });

    it('should classify as PROJECT for "done" state verbs - complete', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Need to complete the presentation');

      expect(result.category).toBe('project');
      expect(result.reasons).toEqual(
        expect.arrayContaining([expect.stringMatching(/complete|done|finish/i)])
      );
    });

    it('should classify as PROJECT for "done" state verbs - finish', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Finish the quarterly report');

      expect(result.category).toBe('project');
    });

    it('should classify as PROJECT for "done" state verbs - ship', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Ship the new feature to production');

      expect(result.category).toBe('project');
    });

    it('should classify as PROJECT for "done" state verbs - launch', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Launch the marketing campaign');

      expect(result.category).toBe('project');
    });

    it('should classify as PROJECT for "done" state verbs - deliver', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Deliver the client presentation');

      expect(result.category).toBe('project');
    });

    it('should classify as PROJECT for "done" state verbs - release', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Release version 2.0 of the app');

      expect(result.category).toBe('project');
    });

    it('should classify as PROJECT for deliverable requests - send proposal', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Send proposal to the client');

      expect(result.category).toBe('project');
    });

    it('should classify as PROJECT for deliverable requests - create report', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Create the annual report');

      expect(result.category).toBe('project');
    });

    it('should classify as PROJECT for deliverable requests - write document', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Write the technical specification document');

      expect(result.category).toBe('project');
    });

    it('should classify as PROJECT for deliverable requests - prepare slides', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Prepare slides for the board meeting');

      expect(result.category).toBe('project');
    });

    it('should classify as PROJECT for one-time tasks - fix bug', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Fix the login bug');

      expect(result.category).toBe('project');
    });

    it('should classify as PROJECT for one-time tasks - review PR', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Review the pull request #123');

      expect(result.category).toBe('project');
    });

    it('should classify as PROJECT for one-time tasks - approve request', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Approve the budget request');

      expect(result.category).toBe('project');
    });

    it('should include confidence score between 0 and 1', () => {
      const entities = createExtractionResult({
        dates: [createDateEntity('deadline', '2026-03-15')],
      });

      const result = classify(entities, 'Finish by deadline');

      expect(result.confidence).toBeGreaterThan(0);
      expect(result.confidence).toBeLessThanOrEqual(1);
    });

    it('should include reasons for classification', () => {
      const entities = createExtractionResult({
        dates: [createDateEntity('deadline', '2026-03-15')],
      });

      const result = classify(entities, 'Finish by deadline');

      expect(result.reasons).toBeInstanceOf(Array);
      expect(result.reasons.length).toBeGreaterThan(0);
      expect(result.reasons).toEqual(
        expect.arrayContaining([expect.stringMatching(/deadline/i)])
      );
    });

    it('should track project signals count', () => {
      const entities = createExtractionResult({
        dates: [createDateEntity('deadline', '2026-03-15')],
      });

      const result = classify(entities, 'Complete the task by March 15');

      expect(result.signals.project).toBeGreaterThan(0);
    });
  });

  // ===========================================================================
  // AREA Classification Tests
  // ===========================================================================
  describe('AREA classification', () => {
    it('should classify as AREA for ongoing responsibilities - manage', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'I need to manage the team schedule');

      expect(result.category).toBe('area');
      expect(result.reasons).toEqual(
        expect.arrayContaining([expect.stringMatching(/ongoing|manage/i)])
      );
    });

    it('should classify as AREA for ongoing responsibilities - maintain', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Maintain the production servers');

      expect(result.category).toBe('area');
    });

    it('should classify as AREA for ongoing responsibilities - track', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Track team performance metrics');

      expect(result.category).toBe('area');
    });

    it('should classify as AREA for ongoing responsibilities - ensure', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Ensure code quality standards are met');

      expect(result.category).toBe('area');
    });

    it('should classify as AREA for recurring tasks - weekly review', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Weekly team review meeting');

      expect(result.category).toBe('area');
    });

    it('should classify as AREA for recurring tasks - monthly report', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Monthly expense report');

      expect(result.category).toBe('area');
    });

    it('should classify as AREA for recurring tasks - daily standup', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Daily standup notes');

      expect(result.category).toBe('area');
    });

    it('should classify as AREA for recurring tasks - quarterly check', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Quarterly security audit check');

      expect(result.category).toBe('area');
    });

    it('should classify as AREA for role-based items - as manager', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'As manager, I need to handle escalations');

      expect(result.category).toBe('area');
    });

    it('should classify as AREA for role-based items - my responsibility', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'It is my responsibility to review all PRs');

      expect(result.category).toBe('area');
    });

    it('should classify as AREA for role-based items - part of my job', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Part of my job is monitoring alerts');

      expect(result.category).toBe('area');
    });

    it('should classify as AREA for maintenance keywords - keep up with', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Keep up with industry trends');

      expect(result.category).toBe('area');
    });

    it('should classify as AREA for maintenance keywords - stay on top of', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Stay on top of customer feedback');

      expect(result.category).toBe('area');
    });

    it('should classify as AREA for maintenance keywords - monitor', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Monitor application performance');

      expect(result.category).toBe('area');
    });

    it('should classify as AREA for maintenance keywords - oversee', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Oversee the deployment process');

      expect(result.category).toBe('area');
    });

    it('should classify as AREA even without deadline (ongoing nature)', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Manage team resources effectively');

      expect(result.category).toBe('area');
      // No deadline needed - the ongoing nature is the signal
      expect(entities.dates).toHaveLength(0);
    });

    it('should track area signals count', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Maintain and monitor the systems');

      expect(result.signals.area).toBeGreaterThan(0);
    });
  });

  // ===========================================================================
  // RESOURCE Classification Tests
  // ===========================================================================
  describe('RESOURCE classification', () => {
    it('should classify as RESOURCE for reference material - interesting article', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Interesting article about AI agents');

      expect(result.category).toBe('resource');
      expect(result.reasons).toEqual(
        expect.arrayContaining([expect.stringMatching(/reference|article|interest/i)])
      );
    });

    it('should classify as RESOURCE for reference material - good reference', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Good reference for TypeScript patterns');

      expect(result.category).toBe('resource');
    });

    it('should classify as RESOURCE for reference material - save for later', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Save this for later reading');

      expect(result.category).toBe('resource');
    });

    it('should classify as RESOURCE for learning content - tutorial', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'React hooks tutorial');

      expect(result.category).toBe('resource');
    });

    it('should classify as RESOURCE for learning content - how-to', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'How-to guide for Docker deployment');

      expect(result.category).toBe('resource');
    });

    it('should classify as RESOURCE for learning content - learn about', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Learn about machine learning fundamentals');

      expect(result.category).toBe('resource');
    });

    it('should classify as RESOURCE for learning content - research on', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Research on microservices architecture');

      expect(result.category).toBe('resource');
    });

    it('should classify as RESOURCE for learning content - study', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Study material for AWS certification');

      expect(result.category).toBe('resource');
    });

    it('should classify as RESOURCE for shared links without action', () => {
      const entities = createExtractionResult({
        urls: [{ url: 'https://example.com/article', confidence: 0.9 }],
      });

      const result = classify(entities, 'https://example.com/article');

      expect(result.category).toBe('resource');
    });

    it('should classify as RESOURCE for bookmarks - bookmark this', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Bookmark this documentation page');

      expect(result.category).toBe('resource');
    });

    it('should classify as RESOURCE for bookmarks - save for reference', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Save for future reference');

      expect(result.category).toBe('resource');
    });

    it('should classify as RESOURCE for bookmarks - might be useful', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'This might be useful someday');

      expect(result.category).toBe('resource');
    });

    it('should classify as RESOURCE for knowledge items - notes about', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Notes about database optimization');

      expect(result.category).toBe('resource');
    });

    it('should classify as RESOURCE for knowledge items - summary of', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Summary of the conference talk');

      expect(result.category).toBe('resource');
    });

    it('should classify as RESOURCE for knowledge items - explanation of', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Explanation of OAuth2 flow');

      expect(result.category).toBe('resource');
    });

    it('should track resource signals count', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Interesting tutorial to bookmark');

      expect(result.signals.resource).toBeGreaterThan(0);
    });
  });

  // ===========================================================================
  // UNKNOWN Classification Tests
  // ===========================================================================
  describe('UNKNOWN classification', () => {
    it('should classify as UNKNOWN when ambiguous', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Think about this later');

      expect(result.category).toBe('unknown');
    });

    it('should classify as UNKNOWN with conflicting signals', () => {
      // Has deadline-like word but also "ongoing" keyword
      const entities = createExtractionResult();

      const result = classify(
        entities,
        'Ongoing task to finish by the deadline regularly'
      );

      // When signals conflict heavily, should be unknown
      expect(result.category).toBe('unknown');
      expect(result.confidence).toBeLessThan(0.5);
    });

    it('should classify as UNKNOWN for vague items - something to consider', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Something to consider');

      expect(result.category).toBe('unknown');
    });

    it('should classify as UNKNOWN for vague items - maybe', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Maybe look into this');

      expect(result.category).toBe('unknown');
    });

    it('should classify as UNKNOWN for vague items - possibly', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Possibly relevant');

      expect(result.category).toBe('unknown');
    });

    it('should have low confidence for UNKNOWN', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'hmm interesting');

      expect(result.category).toBe('unknown');
      expect(result.confidence).toBeLessThan(0.5);
    });

    it('should have minimal signals for UNKNOWN', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'random text without clear signals');

      expect(result.signals.project).toBeLessThanOrEqual(1);
      expect(result.signals.area).toBeLessThanOrEqual(1);
      expect(result.signals.resource).toBeLessThanOrEqual(1);
    });
  });

  // ===========================================================================
  // Edge Cases
  // ===========================================================================
  describe('edge cases', () => {
    it('should handle empty text', () => {
      const entities = createExtractionResult();

      const result = classify(entities, '');

      expect(result.category).toBe('unknown');
      expect(result.confidence).toBeLessThan(0.3);
    });

    it('should handle whitespace-only text', () => {
      const entities = createExtractionResult();

      const result = classify(entities, '   \n\t  ');

      expect(result.category).toBe('unknown');
    });

    it('should handle text with no signals', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'hello world');

      expect(result.category).toBe('unknown');
      expect(result.confidence).toBeLessThan(0.5);
    });

    it('should prioritize stronger signals - deadline overrides ongoing', () => {
      // Deadline is a stronger signal than "ongoing" keyword
      const entities = createExtractionResult({
        dates: [createDateEntity('deadline', '2026-03-15', 0.95)],
      });

      const result = classify(entities, 'Ongoing work due by March 15');

      // Explicit deadline wins
      expect(result.category).toBe('project');
    });

    it('should handle mixed signals with appropriate confidence reduction', () => {
      const entities = createExtractionResult();

      // Has both project signal (complete) and area signal (weekly)
      const result = classify(entities, 'Complete weekly review tasks');

      // Should still classify but with reduced confidence
      expect(['project', 'area']).toContain(result.category);
      expect(result.confidence).toBeLessThan(0.9);
    });

    it('should handle very long text efficiently', () => {
      const entities = createExtractionResult();
      const longText = 'word '.repeat(5000); // ~25k characters

      const start = Date.now();
      const result = classify(entities, longText);
      const elapsed = Date.now() - start;

      expect(result).toBeDefined();
      expect(elapsed).toBeLessThan(100); // Should complete quickly
    });

    it('should handle unicode text', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'Complete the task');

      expect(result.category).toBe('project');
    });

    it('should be case-insensitive for keyword matching', () => {
      const entities = createExtractionResult();

      const result1 = classify(entities, 'COMPLETE the task');
      const result2 = classify(entities, 'Complete the task');
      const result3 = classify(entities, 'complete the task');

      expect(result1.category).toBe('project');
      expect(result2.category).toBe('project');
      expect(result3.category).toBe('project');
    });

    it('should handle null/undefined entities gracefully', () => {
      const result = classify(null, 'Complete the task');

      expect(result.category).toBe('project');
    });

    it('should handle missing dates array', () => {
      const entities = { entities: [], keywords: [], urls: [] } as unknown as ExtractionResult;

      const result = classify(entities, 'Finish the report');

      expect(result.category).toBe('project');
    });
  });

  // ===========================================================================
  // Signal Strength and Priority Tests
  // ===========================================================================
  describe('signal strength and priority', () => {
    it('should weight explicit deadline highest', () => {
      const entitiesWithDeadline = createExtractionResult({
        dates: [createDateEntity('deadline', '2026-03-15', 0.95)],
      });
      const entitiesWithoutDeadline = createExtractionResult();

      const resultWith = classify(entitiesWithDeadline, 'Task for later');
      const resultWithout = classify(entitiesWithoutDeadline, 'Task for later');

      expect(resultWith.category).toBe('project');
      expect(resultWith.confidence).toBeGreaterThan(resultWithout.confidence);
    });

    it('should combine multiple signals for higher confidence', () => {
      const entities = createExtractionResult({
        dates: [createDateEntity('deadline', '2026-03-15')],
      });

      // Has deadline AND "complete" verb
      const result = classify(entities, 'Complete the task by March 15');

      expect(result.signals.project).toBeGreaterThanOrEqual(2);
      expect(result.confidence).toBeGreaterThanOrEqual(0.8);
    });

    it('should handle scheduled dates differently than deadlines', () => {
      const entities = createExtractionResult({
        dates: [createDateEntity('scheduled', '2026-03-15', 0.9)],
      });

      const result = classify(entities, 'Meeting scheduled for March 15');

      // Scheduled is less definitive than deadline
      expect(result.confidence).toBeLessThan(0.9);
    });

    it('should handle reference dates as weak signals', () => {
      const entities = createExtractionResult({
        dates: [createDateEntity('reference', '2026-03-15', 0.7)],
      });

      const result = classify(entities, 'Article from March 15');

      // Reference date should not strongly indicate project
      expect(result.signals.project).toBeLessThanOrEqual(1);
    });
  });

  // ===========================================================================
  // Type Verification Tests
  // ===========================================================================
  describe('types', () => {
    it('should return ClassificationResult type', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'test');

      expect(result).toHaveProperty('category');
      expect(result).toHaveProperty('confidence');
      expect(result).toHaveProperty('reasons');
      expect(result).toHaveProperty('signals');
    });

    it('should have valid ParaCategory value', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'test');

      const validCategories: ParaCategory[] = [
        'project',
        'area',
        'resource',
        'unknown',
      ];
      expect(validCategories).toContain(result.category);
    });

    it('should have signals object with all category counts', () => {
      const entities = createExtractionResult();

      const result = classify(entities, 'test');

      expect(result.signals).toHaveProperty('project');
      expect(result.signals).toHaveProperty('area');
      expect(result.signals).toHaveProperty('resource');
      expect(typeof result.signals.project).toBe('number');
      expect(typeof result.signals.area).toBe('number');
      expect(typeof result.signals.resource).toBe('number');
    });

    it('should have reasons as string array', () => {
      const entities = createExtractionResult({
        dates: [createDateEntity('deadline', '2026-03-15')],
      });

      const result = classify(entities, 'Finish by deadline');

      expect(Array.isArray(result.reasons)).toBe(true);
      result.reasons.forEach((reason) => {
        expect(typeof reason).toBe('string');
      });
    });
  });

  // ===========================================================================
  // Integration with Extraction Results
  // ===========================================================================
  describe('integration with extraction results', () => {
    it('should use extracted keywords for classification', () => {
      const entities = createExtractionResult({
        keywords: [
          { word: 'deadline', category: 'temporal', confidence: 0.9 },
          { word: 'urgent', category: 'priority', confidence: 0.85 },
        ],
      });

      const result = classify(entities, 'Task with keywords');

      expect(result.signals.project).toBeGreaterThan(0);
    });

    it('should use extracted entities for classification', () => {
      const entities = createExtractionResult({
        entities: [
          { type: 'person', value: 'John', confidence: 0.9 },
          { type: 'organization', value: 'Acme Corp', confidence: 0.85 },
        ],
      });

      const result = classify(entities, 'Send to John at Acme Corp');

      // Having people/orgs suggests action item (project)
      expect(['project', 'area']).toContain(result.category);
    });

    it('should use URL presence for resource classification', () => {
      const entities = createExtractionResult({
        urls: [
          { url: 'https://docs.example.com', confidence: 0.95 },
        ],
      });

      const result = classify(entities, 'Check out https://docs.example.com');

      // URLs without action verbs suggest resource
      expect(result.signals.resource).toBeGreaterThan(0);
    });
  });
});
