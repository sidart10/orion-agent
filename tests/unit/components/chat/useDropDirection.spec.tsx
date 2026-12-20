/**
 * useDropDirection — composer popover auto-flip.
 *
 * Guards the "prefer down, flip up only when there's no room below" contract
 * that fixes the launchpad dropdown-clipping bug (REMAINING BUG #1,
 * 2026-06-14). On the launchpad the composer sits high with ample room below
 * (menus must fall DOWN); bottom-docked it hugs the viewport bottom (menus must
 * open UP). Direction is measured at open time against window.innerHeight.
 */
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, beforeEach } from 'vitest'
import { useDropDirection } from '@/components/chat/ComposerMenu'

function refWithBottom(bottom: number): { current: HTMLElement | null } {
  const el = document.createElement('div')
  el.getBoundingClientRect = () => ({ bottom } as DOMRect)
  return { current: el }
}

describe('useDropDirection', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true })
  })

  it('defaults to dropUp=true before any measure (safe for bottom-dock)', () => {
    const { result } = renderHook(() => useDropDirection(refWithBottom(299), 170))
    expect(result.current.dropUp).toBe(true)
  })

  it('falls DOWN when there is room below (launchpad hero)', () => {
    // composer high in the viewport: bottom 299, innerHeight 900 → below = 601
    const { result } = renderHook(() => useDropDirection(refWithBottom(299), 170))
    act(() => result.current.measure())
    expect(result.current.dropUp).toBe(false)
  })

  it('falls DOWN on the launchpad even for a tall menu', () => {
    // 601px below comfortably fits a 340px (model/project) menu
    const { result } = renderHook(() => useDropDirection(refWithBottom(299), 340))
    act(() => result.current.measure())
    expect(result.current.dropUp).toBe(false)
  })

  it('opens UP when pinned to the viewport bottom (docked chat)', () => {
    // bottom 825, innerHeight 900 → below = 75 < 170 → no room → up
    const { result } = renderHook(() => useDropDirection(refWithBottom(825), 170))
    act(() => result.current.measure())
    expect(result.current.dropUp).toBe(true)
  })

  it('is a no-op when the ref is unmounted (keeps prior direction)', () => {
    const { result } = renderHook(() => useDropDirection({ current: null }, 170))
    act(() => result.current.measure())
    expect(result.current.dropUp).toBe(true)
  })
})
