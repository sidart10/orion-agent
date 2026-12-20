import { describe, it, expect } from 'vitest';
import {
  conversations,
  messages,
  sessionIndex,
  sessionLineageOperations,
  generateId,
  validateId,
  getIdPrefix,
  ID_PREFIXES,
} from '@/db/schema';

describe('Schema Definitions', () => {
  describe('conversations table', () => {
    it('has correct columns', () => {
      const columns = Object.keys(conversations);
      expect(columns).toContain('id');
      expect(columns).toContain('title');
      expect(columns).toContain('sdkSessionId');
      expect(columns).toContain('type');
      expect(columns).toContain('projectId');
      expect(columns).toContain('startedAt');
      expect(columns).toContain('lastMessageAt');
      expect(columns).toContain('messageCount');
      expect(columns).toContain('contextSummary');
    });

    it('has 19 columns (13 + parentConversationId from G6/0044 + isArchived, archivedAt from F-005/0051 + runtimeSessionId, runtimeKind, legacySdkSessionId from Spec 7/0061)', () => {
      const columns = Object.keys(conversations);
      // 9 from Story 3.3 + activeRequestId + totalInputTokens, totalOutputTokens, totalCostUsd (0003)
      // + parentConversationId (G6 fork/merge lineage, Migration 0044)
      // + isArchived, archivedAt (F-005 archive cornerstone, Migration 0051)
      // + runtimeSessionId, runtimeKind, legacySdkSessionId (Spec 7 Pi runtime identity, Migration 0061)
      expect(columns).toContain('runtimeSessionId');
      expect(columns).toContain('runtimeKind');
      expect(columns).toContain('legacySdkSessionId');
      expect(columns).toHaveLength(19);
    });

    it('has token tracking columns from Migration 0003', () => {
      const columns = Object.keys(conversations);
      expect(columns).toContain('totalInputTokens');
      expect(columns).toContain('totalOutputTokens');
      expect(columns).toContain('totalCostUsd');
    });
  });

  describe('messages table', () => {
    it('has correct columns', () => {
      const columns = Object.keys(messages);
      expect(columns).toContain('id');
      expect(columns).toContain('conversationId');
      expect(columns).toContain('role');
      expect(columns).toContain('content');
      expect(columns).toContain('toolCalls');
      expect(columns).toContain('toolResults');
      expect(columns).toContain('createdAt');
    });

    it('has 16 columns (7 original + 5 Migration 0003 + 3 Migration 0014 + 1 Migration 0017)', () => {
      const columns = Object.keys(messages);
      // Original 7 + activityStream, inputTokens, outputTokens, cacheCreationTokens, cacheReadTokens
      // + costUsd, durationMs, stopReason (Migration 0014)
      // + contentBlocks (Migration 0017)
      expect(columns).toHaveLength(16);
    });

    it('has activity stream and token columns from Migration 0003', () => {
      const columns = Object.keys(messages);
      expect(columns).toContain('activityStream');
      expect(columns).toContain('inputTokens');
      expect(columns).toContain('outputTokens');
      expect(columns).toContain('cacheCreationTokens');
      expect(columns).toContain('cacheReadTokens');
    });

    it('has foreign key to conversations', () => {
      // Verify the conversationId column exists and is a valid Drizzle column
      // The FK constraint is verified in integration tests with actual SQLite
      expect(messages.conversationId).toBeDefined();
      expect(messages.conversationId.name).toBe('conversation_id');
    });
  });

  describe('sessionIndex table', () => {
    it('has correct columns', () => {
      const columns = Object.keys(sessionIndex);
      expect(columns).toContain('id');
      expect(columns).toContain('conversationId');
      expect(columns).toContain('type');
      expect(columns).toContain('displayName');
      expect(columns).toContain('lastActive');
      expect(columns).toContain('isActive');
    });

    it('has 14 columns (8 + tags + parentSessionId, transactionId from G6/R3 + provider from 0045 + isArchived, archivedAt from F-005/0051)', () => {
      const columns = Object.keys(sessionIndex);
      // 6 from Story 3.5 + tasksCompleted, capturesMade (Phase 3G)
      // + tags + parentSessionId (G6 fork/merge) + transactionId (R3)
      // + provider (Multica backend port, Migration 0045)
      // + isArchived, archivedAt (F-005 archive cornerstone, Migration 0051)
      expect(columns).toHaveLength(14);
    });

    it('has session outcome metric columns from Phase 3G', () => {
      const columns = Object.keys(sessionIndex);
      expect(columns).toContain('tasksCompleted');
      expect(columns).toContain('capturesMade');
    });
  });

  describe('sessionLineageOperations table', () => {
    it('exposes the complete durable request and adoption result columns', () => {
      expect(Object.keys(sessionLineageOperations)).toEqual([
        'operationId',
        'targetSessionId',
        'targetConversationId',
        'mode',
        'canonicalParentSessionId',
        'canonicalParentConversationId',
        'orderedSourceConversationIdsJson',
        'orderedSourceConversationIdsDigest',
        'sourceSnapshotJson',
        'boundedTranscriptJson',
        'targetCwd',
        'displayName',
        'requestSnapshotDigest',
        'status',
        'sidecarInputDigest',
        'preparedAction',
        'preparedRuntimeKind',
        'preparedRuntimeSessionId',
        'createdAt',
        'adoptedAt',
      ]);
    });

    it('keeps target IDs as plain text columns without target-table references', () => {
      expect(sessionLineageOperations.targetSessionId.name).toBe('target_session_id');
      expect(sessionLineageOperations.targetConversationId.name).toBe('target_conversation_id');
    });
  });
});

describe('ID Generation', () => {
  describe('generateId', () => {
    it('generates conversation ID with correct prefix', () => {
      const id = generateId('conversation');
      expect(id).toMatch(/^conv_[a-z0-9]{12}$/);
    });

    it('generates message ID with correct prefix', () => {
      const id = generateId('message');
      expect(id).toMatch(/^msg_[a-z0-9]{12}$/);
    });

    it('generates session ID with correct prefix', () => {
      const id = generateId('session');
      expect(id).toMatch(/^sess_[a-z0-9]{12}$/);
    });

    it('generates unique IDs', () => {
      const ids = new Set<string>();
      for (let i = 0; i < 100; i++) {
        ids.add(generateId('conversation'));
      }
      expect(ids.size).toBe(100);
    });
  });

  describe('validateId', () => {
    it('validates correct conversation IDs', () => {
      expect(validateId('conv_a1b2c3d4e5f6', 'conversation')).toBe(true);
      expect(validateId('conv_000000000000', 'conversation')).toBe(true);
      expect(validateId('conv_zzzzzzzzzzzz', 'conversation')).toBe(true);
    });

    it('rejects IDs with wrong prefix', () => {
      expect(validateId('msg_a1b2c3d4e5f6', 'conversation')).toBe(false);
      expect(validateId('sess_a1b2c3d4e5f6', 'conversation')).toBe(false);
    });

    it('rejects IDs with wrong length', () => {
      expect(validateId('conv_a1b2c3d4e5f', 'conversation')).toBe(false); // too short
      expect(validateId('conv_a1b2c3d4e5f6g', 'conversation')).toBe(false); // too long
    });

    it('rejects invalid formats', () => {
      expect(validateId('invalid', 'conversation')).toBe(false);
      expect(validateId('', 'conversation')).toBe(false);
      expect(validateId('conv-a1b2c3d4e5f6', 'conversation')).toBe(false); // wrong separator
    });

    it('validates message IDs', () => {
      expect(validateId('msg_a1b2c3d4e5f6', 'message')).toBe(true);
      expect(validateId('conv_a1b2c3d4e5f6', 'message')).toBe(false);
    });

    it('validates session IDs', () => {
      expect(validateId('sess_a1b2c3d4e5f6', 'session')).toBe(true);
      expect(validateId('conv_a1b2c3d4e5f6', 'session')).toBe(false);
    });
  });

  describe('getIdPrefix', () => {
    it('extracts prefix from valid IDs', () => {
      expect(getIdPrefix('conv_a1b2c3d4e5f6')).toBe('conv');
      expect(getIdPrefix('msg_a1b2c3d4e5f6')).toBe('msg');
      expect(getIdPrefix('sess_a1b2c3d4e5f6')).toBe('sess');
    });

    it('returns null for invalid formats', () => {
      expect(getIdPrefix('invalid')).toBe(null);
      expect(getIdPrefix('123_abc')).toBe(null); // must start with letter
      expect(getIdPrefix('')).toBe(null);
    });
  });

  describe('ID_PREFIXES', () => {
    it('has all required prefixes', () => {
      expect(ID_PREFIXES.conversation).toBe('conv');
      expect(ID_PREFIXES.message).toBe('msg');
      expect(ID_PREFIXES.session).toBe('sess');
    });
  });
});
