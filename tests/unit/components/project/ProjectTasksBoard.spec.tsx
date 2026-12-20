import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { ProjectTaskCardData } from '@/components/project/ProjectTaskCard'
import type { BoardTaskStatus } from '@/components/project/ProjectTasksBoard'

const loggerMocks = vi.hoisted(() => ({
  warn: vi.fn(),
  info: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
}))

vi.mock('@/lib/logger', () => ({
  logger: loggerMocks,
}))

vi.mock('motion/react', () => ({
  useReducedMotion: () => true,
}))

vi.mock('@/hooks/useAgents', () => ({
  useAgents: () => ({ agents: [], isLoading: false }),
}))

vi.mock('@dnd-kit/core', () => ({
  DndContext: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DragOverlay: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  closestCorners: () => [],
  useSensors: () => [],
  useSensor: () => ({}),
  useDroppable: () => ({ setNodeRef: vi.fn() }),
  PointerSensor: vi.fn(),
  KeyboardSensor: vi.fn(),
}))

vi.mock('@dnd-kit/sortable', () => ({
  SortableContext: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  verticalListSortingStrategy: {},
  sortableKeyboardCoordinates: vi.fn(),
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: vi.fn(),
    transform: null,
    transition: undefined,
    isDragging: false,
  }),
}))

vi.mock('@dnd-kit/utilities', () => ({
  CSS: { Transform: { toString: () => undefined } },
}))

import { ProjectTasksBoard } from '@/components/project/ProjectTasksBoard'

function makeBoardTask(id: string, status: string): ProjectTaskCardData {
  return {
    id,
    title: id,
    status: status as BoardTaskStatus,
    priority: 3,
    assignee: { type: 'human', name: 'you', initials: 'S' },
    tags: [],
  }
}

function headerText(label: string): string {
  return screen.getByText(label).closest('header')?.textContent ?? ''
}

describe('ProjectTasksBoard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('normalizes legacy statuses and keeps unknown-status cards visible', () => {
    render(
      <ProjectTasksBoard
        tasks={[
          makeBoardTask('registered task', 'registered'),
          makeBoardTask('planned task', 'planned'),
          makeBoardTask('executing task', 'executing'),
          makeBoardTask('completed task', 'completed'),
          makeBoardTask('mystery task', 'deferred'),
        ]}
      />
    )

    expect(screen.getByText(/open across five stages/).textContent).toContain('4')
    expect(screen.getByRole('button', { name: 'All5' }).textContent).toContain('5')
    expect(headerText('Todo')).toContain('3')
    expect(headerText('In progress')).toContain('1')
    expect(headerText('Done')).toContain('1')

    expect(screen.getByText('registered task')).toBeTruthy()
    expect(screen.getByText('planned task')).toBeTruthy()
    expect(screen.getByText('executing task')).toBeTruthy()
    expect(screen.getByText('completed task')).toBeTruthy()
    expect(screen.getByText('mystery task')).toBeTruthy()
    expect(loggerMocks.warn).toHaveBeenCalledWith(
      '[ProjectTasksBoard] Unknown task statuses normalized to todo for board visibility',
      { deferred: 1 }
    )
  })
})
