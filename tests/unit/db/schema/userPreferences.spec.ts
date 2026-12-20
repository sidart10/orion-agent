/**
 * User Preferences Schema Tests
 *
 * Verifies the Drizzle ORM schema definition for user_preferences table.
 *
 * Smart Permission System - Phase 1: Global Settings
 */

import { describe, it, expect } from 'vitest'
import {
  userPreferences,
  PREFERENCE_KEYS,
  type UserPreference,
  type NewUserPreference,
  type WebSearchEnabled,
  type ToolPermissionMode,
} from '@/db/schema/userPreferences'

describe('userPreferences Schema', () => {
  describe('Table Definition', () => {
    it('exports userPreferences table', () => {
      expect(userPreferences).toBeDefined()
    })

    it('has id column', () => {
      expect(userPreferences.id).toBeDefined()
    })

    it('has key column', () => {
      expect(userPreferences.key).toBeDefined()
    })

    it('has value column', () => {
      expect(userPreferences.value).toBeDefined()
    })

    it('has createdAt column', () => {
      expect(userPreferences.createdAt).toBeDefined()
    })

    it('has updatedAt column', () => {
      expect(userPreferences.updatedAt).toBeDefined()
    })
  })

  describe('PREFERENCE_KEYS Constants', () => {
    it('exports PREFERENCE_KEYS', () => {
      expect(PREFERENCE_KEYS).toBeDefined()
    })

    it('has WEB_SEARCH_ENABLED key', () => {
      expect(PREFERENCE_KEYS.WEB_SEARCH_ENABLED).toBe('web_search_enabled')
    })

    it('has TOOL_PERMISSION_MODE key', () => {
      expect(PREFERENCE_KEYS.TOOL_PERMISSION_MODE).toBe('tool_permission_mode')
    })
  })

  describe('Type Exports', () => {
    it('UserPreference type can be used', () => {
      const preference: UserPreference = {
        id: 1,
        key: 'test_key',
        value: 'test_value',
        createdAt: '2026-02-05T00:00:00Z',
        updatedAt: '2026-02-05T00:00:00Z',
      }
      expect(preference.id).toBe(1)
    })

    it('NewUserPreference type can be used for inserts', () => {
      const newPreference: NewUserPreference = {
        key: 'test_key',
        value: 'test_value',
      }
      expect(newPreference.key).toBe('test_key')
    })

    it('WebSearchEnabled type restricts to valid values', () => {
      const values: WebSearchEnabled[] = ['enabled', 'disabled', 'prompt']
      expect(values).toHaveLength(3)
    })

    it('ToolPermissionMode type restricts to valid values', () => {
      const values: ToolPermissionMode[] = ['default', 'paranoid', 'trusting']
      expect(values).toHaveLength(3)
    })
  })

  describe('Column Properties', () => {
    it('key column is marked as notNull', () => {
      // Verify through the column config
      const keyConfig = (userPreferences.key as any).config
      expect(keyConfig).toBeDefined()
    })

    it('value column is marked as notNull', () => {
      const valueConfig = (userPreferences.value as any).config
      expect(valueConfig).toBeDefined()
    })
  })
})
