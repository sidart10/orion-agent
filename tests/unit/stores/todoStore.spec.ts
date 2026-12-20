/**
 * Todo Store Unit Tests
 * Test IDs: TS-001 to TS-005
 *
 * TDD RED Phase: Tests for Zustand store managing todo items per conversation.
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { useTodoStore } from '@/stores/todoStore'
import type { TodoItem, TodoStatus } from '@/stores/todoStore'

describe('todoStore', () => {
  beforeEach(() => {
    useTodoStore.getState().clear()
  })

  describe('Initial State', () => {
    it('TS-001: initial state has empty items', () => {
      const state = useTodoStore.getState()
      expect(state.items).toEqual([])
      expect(state.conversationId).toBeNull()
    })
  })

  describe('setItems', () => {
    it('TS-002: setItems updates items and conversationId', () => {
      const items: TodoItem[] = [
        { content: 'Fix the login bug', status: 'in_progress' },
        { content: 'Write tests', status: 'pending' },
      ]

      useTodoStore.getState().setItems('conv_abc', items)

      const state = useTodoStore.getState()
      expect(state.items).toHaveLength(2)
      expect(state.items[0].content).toBe('Fix the login bug')
      expect(state.items[0].status).toBe('in_progress')
      expect(state.conversationId).toBe('conv_abc')
    })

    it('TS-004: setItems replaces (not appends) items', () => {
      useTodoStore.getState().setItems('conv_abc', [
        { content: 'Task A', status: 'pending' },
        { content: 'Task B', status: 'pending' },
      ])

      useTodoStore.getState().setItems('conv_abc', [
        { content: 'Task C', status: 'completed' },
      ])

      const state = useTodoStore.getState()
      expect(state.items).toHaveLength(1)
      expect(state.items[0].content).toBe('Task C')
    })
  })

  describe('clear', () => {
    it('TS-003: clear resets to empty state', () => {
      useTodoStore.getState().setItems('conv_abc', [
        { content: 'Task A', status: 'pending' },
      ])

      useTodoStore.getState().clear()

      const state = useTodoStore.getState()
      expect(state.items).toEqual([])
      expect(state.conversationId).toBeNull()
    })
  })

  describe('Type Shape', () => {
    it('TS-005: items are typed with content, status, and optional activeForm', () => {
      const items: TodoItem[] = [
        { content: 'Active task', status: 'in_progress', activeForm: 'Doing the task' },
        { content: 'Pending task', status: 'pending' },
        { content: 'Done task', status: 'completed' },
      ]

      useTodoStore.getState().setItems('conv_typed', items)

      const state = useTodoStore.getState()
      expect(state.items).toHaveLength(3)
      expect(state.items[0].activeForm).toBe('Doing the task')
      expect(state.items[1].activeForm).toBeUndefined()
    })
  })
})
