/**
 * ProjectTabBar Component Tests (v3 IA — TASK-001)
 *
 * The v3 sub-nav: Home · Tasks · Sessions · Files · Settings (Tasks folds
 * Board/List/Calendar under store.tasksView). Active tab = fg text + gold bottom
 * underline; inactive = subtle text + transparent border. No full-width baseline
 * hairline (no-decorative-lines lock). Counts are gate-on-real-data.
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { ProjectTabBar } from '@/components/project/ProjectTabBar'

const tab = (name: RegExp) => screen.getByRole('button', { name })

describe('ProjectTabBar (v3 IA)', () => {
  it('renders all 5 v3 tabs', () => {
    render(<ProjectTabBar activeTab="home" onTabChange={vi.fn()} />)
    for (const label of [/Home/, /Tasks/, /Sessions/, /Files/, /Settings/]) {
      expect(tab(label)).toBeTruthy()
    }
  })

  it('active tab uses fg text + gold underline + the subnav-tab tier', () => {
    render(<ProjectTabBar activeTab="tasks" onTabChange={vi.fn()} />)
    const btn = tab(/Tasks/)
    expect(btn.classList.contains('text-orion-fg')).toBe(true)
    expect(btn.classList.contains('border-orion-gold')).toBe(true)
    expect(btn.classList.contains('border-b-2')).toBe(true)
    expect(btn.classList.contains('text-subnav-tab')).toBe(true)
  })

  it('inactive tab uses subtle text + transparent border', () => {
    render(<ProjectTabBar activeTab="home" onTabChange={vi.fn()} />)
    const btn = tab(/Tasks/)
    expect(btn.classList.contains('text-orion-fg-subtle')).toBe(true)
    expect(btn.classList.contains('border-transparent')).toBe(true)
  })

  it('renders counts only when provided (gate-on-real-data)', () => {
    const { rerender } = render(
      <ProjectTabBar activeTab="home" onTabChange={vi.fn()} counts={{ tasks: 14 }} />,
    )
    expect(screen.getByText('14')).toBeTruthy()
    rerender(<ProjectTabBar activeTab="home" onTabChange={vi.fn()} />)
    expect(screen.queryByText('14')).toBeNull()
  })

  it.each([
    [/Home/, 'home'],
    [/Tasks/, 'tasks'],
    [/Sessions/, 'sessions'],
    [/Files/, 'files'],
    [/Settings/, 'settings'],
  ] as const)('calls onTabChange(%s) when the tab is clicked', (label, key) => {
    const onTabChange = vi.fn()
    render(<ProjectTabBar activeTab="home" onTabChange={onTabChange} />)
    fireEvent.click(tab(label))
    expect(onTabChange).toHaveBeenCalledWith(key)
  })

  it('has no full-width baseline hairline (no-decorative-lines lock)', () => {
    const { container } = render(<ProjectTabBar activeTab="home" onTabChange={vi.fn()} />)
    expect(container.querySelector('.bg-orion-border-muted')).toBeNull()
  })
})
