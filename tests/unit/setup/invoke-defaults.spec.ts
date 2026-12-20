/**
 * Invoke Mock Defaults Tests
 *
 * Verifies the global invoke mock in tests/setup.tsx returns
 * command-aware defaults that prevent runtime crashes:
 *
 * - Array-returning commands get [] (not null)
 * - Boolean-returning commands get false (not null)
 * - Default fallback is null (backward-compatible)
 *
 * Test IDs: INVOKE-{SEQ}
 */

import { describe, it, expect } from 'vitest'
import { invoke } from '@tauri-apps/api/core'

describe('Global invoke mock defaults', () => {
  // =========================================================================
  // Cluster 1: Commands that return arrays must not return null
  // (prevents "X is not iterable" when code does `for (const x of result)`)
  // =========================================================================

  it('INVOKE-001: get_enabled_commands returns [] (not null)', async () => {
    const result = await invoke('get_enabled_commands')
    expect(result).toEqual([])
    expect(Array.isArray(result)).toBe(true)
  })

  it('INVOKE-002: get_all_commands returns []', async () => {
    const result = await invoke('get_all_commands')
    expect(result).toEqual([])
    expect(Array.isArray(result)).toBe(true)
  })

  it('INVOKE-003: upsert_commands returns []', async () => {
    const result = await invoke('upsert_commands', { commands: [] })
    expect(result).toEqual([])
  })

  // =========================================================================
  // Cluster 3: Session count commands must return arrays
  // (prevents "Cannot read properties of null (reading 'length')")
  // =========================================================================

  it('INVOKE-004: get_project_session_counts returns []', async () => {
    const result = await invoke('get_project_session_counts')
    expect(result).toEqual([])
    expect(Array.isArray(result)).toBe(true)
  })

  it('INVOKE-005: get_sessions_by_project returns []', async () => {
    const result = await invoke('get_sessions_by_project', { projectId: 'test', limit: 10 })
    expect(result).toEqual([])
    expect(Array.isArray(result)).toBe(true)
  })

  it('INVOKE-006: get_recent_sessions returns []', async () => {
    const result = await invoke('get_recent_sessions', { limit: 10 })
    expect(result).toEqual([])
    expect(Array.isArray(result)).toBe(true)
  })

  // =========================================================================
  // Other array-returning commands
  // =========================================================================

  it('INVOKE-007: get_all_preferences returns []', async () => {
    const result = await invoke('get_all_preferences')
    expect(result).toEqual([])
  })

  it('INVOKE-008: get_folder_permissions returns []', async () => {
    const result = await invoke('get_folder_permissions')
    expect(result).toEqual([])
  })

  it('INVOKE-009: get_toolkit_connections returns []', async () => {
    const result = await invoke('get_toolkit_connections')
    expect(result).toEqual([])
  })

  it('INVOKE-010: list_connected_accounts returns []', async () => {
    const result = await invoke('list_connected_accounts', { toolkit: null })
    expect(result).toEqual([])
  })

  it('INVOKE-011: para_search returns []', async () => {
    const result = await invoke('para_search', { query: 'test' })
    expect(result).toEqual([])
  })

  // =========================================================================
  // Non-array commands should still return null (backward compat)
  // =========================================================================

  it('INVOKE-012: unknown commands return null (fallback)', async () => {
    const result = await invoke('some_unknown_command')
    expect(result).toBeNull()
  })

  it('INVOKE-013: get_preference returns null', async () => {
    const result = await invoke('get_preference', { key: 'test' })
    expect(result).toBeNull()
  })
})
