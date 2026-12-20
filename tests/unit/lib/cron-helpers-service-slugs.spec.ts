/**
 * Tests for getServiceSlugs helper
 *
 * Service slug extraction logic:
 * 1. Prefer explicit `services` field (JSON array)
 * 2. Fall back to deriving from `approvedTools`
 * 3. Enrich with trigger/recipe toolkit slugs
 * 4. Filter out meta-tool slugs (rube)
 */
import { describe, it, expect } from 'vitest'
import { getServiceSlugs } from '@/lib/cron-helpers'
import type { CronJobRecord } from '@/lib/ipc/cron'

// =============================================================================
// Test Data Factory
// =============================================================================

function makeJob(overrides: Partial<CronJobRecord> = {}): CronJobRecord {
  return {
    id: 'cjob_test001',
    name: 'Test Job',
    description: null,
    scheduleKind: 'cron',
    scheduleConfig: '{"expr":"0 8 * * *"}',
    payload: '{"message":"test"}',
    projectId: null,
    areaId: null,
    enabled: true,
    deleteAfterRun: false,
    nextRunAt: '2026-02-20T08:00:00Z',
    lastRunAt: null,
    lastStatus: null,
    lastError: null,
    lastDurationMs: null,
    consecutiveErrors: 0,
    runningAtMs: null,
    permissionMode: 'restricted',
    approvedTools: '[]',
    maxBudgetUsd: null,
    maxConsecutiveErrors: 10,
    timeoutSeconds: 600,
    createdBy: 'user',
    createdAt: '2026-02-19T00:00:00Z',
    updatedAt: '2026-02-19T00:00:00Z',
    executionMode: 'agent',
    recipeSlug: null,
    recipeInputs: '{}',
    triggerSlug: null,
    triggerId: null,
    triggerConfig: '{}',
    triggerStatus: null,
    triggerCooldownMs: 60000,
    services: '[]',
    ...overrides,
  }
}

// =============================================================================
// Tests
// =============================================================================

describe('getServiceSlugs', () => {
  describe('Priority 1: Explicit services field', () => {
    it('returns parsed services array when populated', () => {
      const job = makeJob({ services: '["gmail","slack"]' })
      expect(getServiceSlugs(job)).toEqual(['gmail', 'slack'])
    })

    it('returns services even when approvedTools also has data', () => {
      const job = makeJob({
        services: '["gmail"]',
        approvedTools: '["SLACK_SEND_MESSAGE"]',
      })
      // services takes priority over approvedTools derivation
      expect(getServiceSlugs(job)).toEqual(['gmail'])
    })

    it('returns services with single entry', () => {
      const job = makeJob({ services: '["googlesheets"]' })
      expect(getServiceSlugs(job)).toEqual(['googlesheets'])
    })
  })

  describe('Priority 2: Derive from approvedTools (legacy fallback)', () => {
    it('derives slugs from approvedTools when services is empty', () => {
      const job = makeJob({
        services: '[]',
        approvedTools: '["GMAIL_SEND_EMAIL","GMAIL_FETCH_EMAILS","SLACK_SEND_MESSAGE"]',
      })
      const result = getServiceSlugs(job)
      expect(result).toContain('gmail')
      expect(result).toContain('slack')
    })

    it('filters out rube meta-tool slugs', () => {
      const job = makeJob({
        services: '[]',
        approvedTools: '["RUBE_MULTI_EXECUTE_TOOL","GMAIL_SEND_EMAIL"]',
      })
      const result = getServiceSlugs(job)
      expect(result).not.toContain('rube')
      expect(result).toContain('gmail')
    })

    it('returns empty array when approvedTools only has meta-tools', () => {
      const job = makeJob({
        services: '[]',
        approvedTools: '["RUBE_MULTI_EXECUTE_TOOL"]',
      })
      const result = getServiceSlugs(job)
      expect(result).toEqual([])
    })
  })

  describe('Priority 3: Trigger/recipe toolkit enrichment', () => {
    it('adds trigger toolkit slug when no other slugs found', () => {
      const job = makeJob({
        services: '[]',
        approvedTools: '[]',
        triggerSlug: 'GMAIL_NEW_EMAIL',
      })
      const result = getServiceSlugs(job)
      expect(result).toContain('gmail')
    })

    it('prepends trigger toolkit at the beginning', () => {
      const job = makeJob({
        services: '[]',
        approvedTools: '["SLACK_SEND_MESSAGE"]',
        triggerSlug: 'GMAIL_NEW_EMAIL',
      })
      const result = getServiceSlugs(job)
      expect(result[0]).toBe('gmail')
      expect(result).toContain('slack')
    })

    it('does not duplicate trigger toolkit if already derived', () => {
      const job = makeJob({
        services: '[]',
        approvedTools: '["GMAIL_SEND_EMAIL"]',
        triggerSlug: 'GMAIL_NEW_EMAIL',
      })
      const result = getServiceSlugs(job)
      const gmailCount = result.filter(s => s === 'gmail').length
      expect(gmailCount).toBe(1)
    })

    it('appends recipe toolkit at the end', () => {
      const job = makeJob({
        services: '[]',
        approvedTools: '["GMAIL_SEND_EMAIL"]',
        recipeSlug: 'SLACK_POST_MESSAGE',
      })
      const result = getServiceSlugs(job)
      expect(result).toContain('slack')
      expect(result[result.length - 1]).toBe('slack')
    })

    it('does not duplicate recipe toolkit if already derived', () => {
      const job = makeJob({
        services: '[]',
        approvedTools: '["SLACK_SEND_MESSAGE"]',
        recipeSlug: 'SLACK_POST_MESSAGE',
      })
      const result = getServiceSlugs(job)
      const slackCount = result.filter(s => s === 'slack').length
      expect(slackCount).toBe(1)
    })
  })

  describe('Edge cases', () => {
    it('handles null services field gracefully', () => {
      const job = makeJob({ services: null as unknown as string })
      // Should fall through to approvedTools
      expect(() => getServiceSlugs(job)).not.toThrow()
    })

    it('handles undefined services field', () => {
      const job = makeJob({ services: undefined as unknown as string })
      expect(() => getServiceSlugs(job)).not.toThrow()
    })

    it('handles malformed services JSON', () => {
      const job = makeJob({ services: '{invalid json' })
      // Should fall through to approvedTools
      expect(() => getServiceSlugs(job)).not.toThrow()
    })

    it('handles empty string services', () => {
      const job = makeJob({ services: '' })
      // Empty string -> fall through to approvedTools
      expect(() => getServiceSlugs(job)).not.toThrow()
    })

    it('handles job with no sources at all', () => {
      const job = makeJob({
        services: '[]',
        approvedTools: '[]',
        triggerSlug: null,
        recipeSlug: null,
      })
      expect(getServiceSlugs(job)).toEqual([])
    })
  })
})
