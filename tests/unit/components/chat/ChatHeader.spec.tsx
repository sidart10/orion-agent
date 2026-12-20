/**
 * ChatHeader Component Tests
 * Phase 1: UI Design Template Match - Chat Header
 *
 * Test IDs: CHATHEADER-UNIT-001 through CHATHEADER-UNIT-010
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { ChatHeader } from '@/components/chat/ChatHeader'
import { useCanvasStore } from '@/stores/canvasStore'
import { useSessionStore } from '@/stores/sessionStore'
import type { Session } from '@/stores/sessionStore'

describe('ChatHeader Component', () => {
  describe('Layout and Structure', () => {
    it('CHATHEADER-UNIT-001: should render as header element', () => {
      render(<ChatHeader title="Test Title" />)
      const header = screen.getByRole('banner')
      expect(header).toBeInTheDocument()
    })

    it('CHATHEADER-UNIT-002: should have 80px height', () => {
      render(<ChatHeader title="Test Title" />)
      const header = screen.getByRole('banner')
      expect(header).toHaveClass('h-header')
    })

    it('CHATHEADER-UNIT-003: should have cream background with transparency', () => {
      render(<ChatHeader title="Test Title" />)
      const header = screen.getByRole('banner')
      expect(header).toHaveClass('bg-orion-bg/50')
    })

    it('CHATHEADER-UNIT-004: should have NO bottom border (NO_LINES — S4)', () => {
      render(<ChatHeader title="Test Title" />)
      const header = screen.getByRole('banner')
      // S4 (chat-v3-subagent-streaming): the bottom hairline was removed —
      // sections separate via whitespace, not a divider line.
      expect(header).not.toHaveClass('border-b')
      expect(header).not.toHaveClass('border-orion-bg')
    })

    it('CHATHEADER-UNIT-005: should not shrink (shrink-0)', () => {
      render(<ChatHeader title="Test Title" />)
      const header = screen.getByRole('banner')
      expect(header).toHaveClass('shrink-0')
    })

    it('CHATHEADER-UNIT-006: should have flex layout with space between', () => {
      render(<ChatHeader title="Test Title" />)
      const header = screen.getByRole('banner')
      expect(header).toHaveClass('flex', 'items-center', 'justify-between')
    })
  })

  describe('Title Display', () => {
    it('CHATHEADER-UNIT-007: should display the provided title', () => {
      render(<ChatHeader title="Email to Sarah" />)
      const heading = screen.getByRole('heading', { name: 'Email to Sarah' })
      expect(heading).toBeInTheDocument()
    })

    it('CHATHEADER-UNIT-008: should have luxury tracking and small-caps on title', () => {
      render(<ChatHeader title="Test Title" />)
      const heading = screen.getByRole('heading')
      expect(heading).toHaveClass('tracking-luxury')
      expect(heading).toHaveClass('small-caps')
    })

    it('CHATHEADER-UNIT-009: should have 14px font size on title', () => {
      render(<ChatHeader title="Test Title" />)
      const heading = screen.getByRole('heading')
      expect(heading).toHaveClass('text-sm')
    })
  })

  // ISS-20260612-003: the dead Search shell was replaced by the canvas
  // open/close toggle — the ONE chat-header canvas affordance. All other
  // canvas chrome lives in the canvas panel (CanvasTabBar); CanvasSwitcher
  // (pills, +, ×) is exported but not mounted anywhere.
  describe('Canvas Toggle', () => {
    beforeEach(() => {
      useCanvasStore.getState().reset()
    })

    it('CHATHEADER-UNIT-010: should NOT render the dead search button', () => {
      render(<ChatHeader title="Test Title" />)
      expect(screen.queryByRole('button', { name: /search/i })).not.toBeInTheDocument()
    })

    it('CHATHEADER-CANVAS-001: renders the canvas toggle with open label when closed', () => {
      render(<ChatHeader title="Test Title" />)
      const toggle = screen.getByTestId('toggle-canvas')
      expect(toggle).toHaveAttribute('aria-label', 'Open canvas')
      expect(toggle).toHaveAttribute('aria-pressed', 'false')
    })

    it('CHATHEADER-CANVAS-002: clicking the toggle opens the canvas', () => {
      render(<ChatHeader title="Test Title" />)
      fireEvent.click(screen.getByTestId('toggle-canvas'))
      expect(useCanvasStore.getState().isCanvasOpen).toBe(true)
    })

    it('CHATHEADER-CANVAS-003: toggle shows active (gold) state + close label while open', () => {
      useCanvasStore.getState().openCanvas()
      render(<ChatHeader title="Test Title" />)
      const toggle = screen.getByTestId('toggle-canvas')
      expect(toggle).toHaveAttribute('aria-label', 'Close canvas')
      expect(toggle).toHaveAttribute('aria-pressed', 'true')
      expect(toggle).toHaveClass('text-orion-gold')
    })

    it('CHATHEADER-CANVAS-004: clicking the toggle while open closes the canvas', () => {
      useCanvasStore.getState().openCanvas()
      render(<ChatHeader title="Test Title" />)
      fireEvent.click(screen.getByTestId('toggle-canvas'))
      expect(useCanvasStore.getState().isCanvasOpen).toBe(false)
    })

    it('CHATHEADER-CANVAS-005: no canvas pills render in the header anymore', () => {
      useCanvasStore.getState().openFile('/path/to/a.md', 'document') // Canvas 1
      useCanvasStore.getState().createCanvas() // Canvas 2
      render(<ChatHeader title="Test Title" />)
      expect(screen.queryByTestId('canvas-pills')).not.toBeInTheDocument()
      expect(screen.queryByTestId('canvas-reopen-pill')).not.toBeInTheDocument()
    })
  })

  describe('Accessibility', () => {
    it('should have heading level 2', () => {
      render(<ChatHeader title="Test Title" />)
      const heading = screen.getByRole('heading', { level: 2 })
      expect(heading).toBeInTheDocument()
    })
  })

  // #636: local session export from the session actions menu.
  describe('Session export', () => {
    beforeEach(() => {
      useSessionStore.setState({
        activeSession: { id: 's1', conversationId: 'c1', title: 'Plan', messages: [] } as unknown as Session,
      })
    })
    afterEach(() => {
      useSessionStore.setState({ activeSession: null })
    })

    function openSessionMenu() {
      const trigger = screen.getByRole('button', { name: 'Session actions' })
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    }

    it('offers Markdown and JSON export that report the chosen format', () => {
      const onExport = vi.fn()
      render(<ChatHeader title="Plan" onExport={onExport} />)

      openSessionMenu()
      fireEvent.click(screen.getByRole('menuitem', { name: /export as markdown/i }))
      expect(onExport).toHaveBeenLastCalledWith('markdown')

      openSessionMenu()
      fireEvent.click(screen.getByRole('menuitem', { name: /export as json/i }))
      expect(onExport).toHaveBeenLastCalledWith('json')
    })

    it('does not render export items when no export handler is provided', () => {
      render(<ChatHeader title="Plan" onRename={vi.fn()} />)
      openSessionMenu()
      expect(screen.queryByRole('menuitem', { name: /export/i })).not.toBeInTheDocument()
    })
  })
})
