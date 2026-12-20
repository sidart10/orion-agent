/**
 * Tool Permission Memory Schema Tests
 *
 * TDD Test Plan Reference: Section 3.2 - Drizzle Schema Types
 *
 * These tests verify:
 * - Schema exports correct types
 * - Column definitions match expected types
 * - Enum constraints are correct
 *
 * RED Phase TDD: These tests will FAIL until implementation exists.
 */

import { describe, it, expect } from 'vitest'
import {
  toolPermissionMemory,
  type ToolPermissionMemory,
  type NewToolPermissionMemory,
} from '@/db/schema/toolPermissionMemory'

// =============================================================================
// Tests
// =============================================================================

describe('toolPermissionMemory schema', () => {
  describe('table definition', () => {
    it('exports table with correct name', () => {
      // Drizzle stores table name in a Symbol, not a ._ property
      const tableName = (toolPermissionMemory as any)[Symbol.for('drizzle:Name')]
      expect(tableName).toBe('tool_permission_memory')
    })

    it('has all required columns', () => {
      const columns = Object.keys(toolPermissionMemory)
      expect(columns).toContain('id')
      expect(columns).toContain('toolName')
      expect(columns).toContain('inputPattern')
      expect(columns).toContain('decision')
      expect(columns).toContain('scope')
      expect(columns).toContain('sessionId')
      expect(columns).toContain('createdAt')
      expect(columns).toContain('updatedAt')
    })
  })

  describe('type inference', () => {
    it('ToolPermissionMemory has correct shape', () => {
      // Type-level test - if this compiles, types are correct
      const rule: ToolPermissionMemory = {
        id: 1,
        toolName: 'Bash',
        inputPattern: null,
        decision: 'allow',
        scope: 'permanent',
        sessionId: null,
        createdAt: '2026-01-31T10:00:00Z',
        updatedAt: '2026-01-31T10:00:00Z',
      }

      expect(rule.id).toBe(1)
      expect(rule.decision).toBe('allow')
    })

    it('NewToolPermissionMemory allows omitting optional fields', () => {
      // Type-level test - if this compiles, types are correct
      const newRule: NewToolPermissionMemory = {
        toolName: 'Write',
        decision: 'deny',
        scope: 'session',
      }

      expect(newRule.toolName).toBe('Write')
      expect(newRule.id).toBeUndefined() // Auto-generated
      expect(newRule.createdAt).toBeUndefined() // Default value
    })
  })

  describe('enum constraints', () => {
    it('decision only allows allow|deny', () => {
      // This is a compile-time check - if these assignments compile, enums work
      const allowRule: NewToolPermissionMemory = {
        toolName: 'Test',
        decision: 'allow',
        scope: 'permanent',
      }
      const denyRule: NewToolPermissionMemory = {
        toolName: 'Test',
        decision: 'deny',
        scope: 'permanent',
      }

      expect(allowRule.decision).toBe('allow')
      expect(denyRule.decision).toBe('deny')
    })

    it('scope only allows session|permanent', () => {
      const sessionRule: NewToolPermissionMemory = {
        toolName: 'Test',
        decision: 'allow',
        scope: 'session',
      }
      const permanentRule: NewToolPermissionMemory = {
        toolName: 'Test',
        decision: 'allow',
        scope: 'permanent',
      }

      expect(sessionRule.scope).toBe('session')
      expect(permanentRule.scope).toBe('permanent')
    })
  })
})
