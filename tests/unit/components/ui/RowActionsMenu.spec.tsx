/**
 * RowActionsMenu Component Tests
 *
 * Tests the shared hover-reveal "3-dot" actions menu used by every entity row
 * (session / project / area / resource / contact / media). The primitive wraps
 * the Radix-based `DropdownMenu` and standardizes the hover-trigger pattern so
 * IMPL-012 wraps rows instead of reimplementing the menu N times.
 *
 * jsdom note: `group-hover:` is a CSS-only pseudo-class jsdom does not evaluate,
 * so reveal-on-mouse-hover is asserted via class presence (the trigger is always
 * in the DOM at opacity-0, never display:none — focus is preserved). Open/close
 * and selection are exercised through real `userEvent` interactions.
 *
 * @see src/components/ui/RowActionsMenu.tsx
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu'

vi.mock('@/lib/utils', () => ({
  cn: (...args: (string | boolean | undefined | null)[]) =>
    args.filter(Boolean).join(' '),
}))

function makeActions(overrides: Partial<RowAction>[] = []): RowAction[] {
  const defaults: RowAction[] = [
    { id: 'rename', label: 'Rename', onClick: vi.fn() },
    { id: 'archive', label: 'Archive', onClick: vi.fn(), variant: 'destructive' },
  ]
  return defaults.map((action, i) => ({ ...action, ...overrides[i] }))
}

describe('RowActionsMenu', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  // ---------------------------------------------------------------------------
  // Rendering — children + trigger
  // ---------------------------------------------------------------------------

  it('renders the wrapped children', () => {
    render(
      <RowActionsMenu actions={makeActions()}>
        <span>Row content</span>
      </RowActionsMenu>,
    )
    expect(screen.getByText('Row content')).toBeInTheDocument()
  })

  it('renders the 3-dot trigger with an aria-label', () => {
    render(
      <RowActionsMenu actions={makeActions()}>
        <span>Row content</span>
      </RowActionsMenu>,
    )
    expect(
      screen.getByRole('button', { name: 'Row actions' }),
    ).toBeInTheDocument()
  })

  it('keeps the trigger in the DOM (opacity-0, not display:none) for focus preservation', () => {
    render(
      <RowActionsMenu actions={makeActions()}>
        <span>Row content</span>
      </RowActionsMenu>,
    )
    const trigger = screen.getByRole('button', { name: 'Row actions' })
    // The trigger lives inside a transition-opacity wrapper that toggles
    // opacity / pointer-events — it is never removed from the tree.
    const wrapper = trigger.parentElement
    expect(wrapper?.className).toContain('opacity-0')
    expect(wrapper?.className).toContain('transition-opacity')
    expect(wrapper?.className).not.toContain('hidden')
  })

  it('hover-reveal uses group-hover with an opacity transition', () => {
    render(
      <RowActionsMenu actions={makeActions()}>
        <span>Row content</span>
      </RowActionsMenu>,
    )
    const trigger = screen.getByRole('button', { name: 'Row actions' })
    const wrapper = trigger.parentElement
    expect(wrapper?.className).toContain('group-hover:opacity-100')
  })

  it('focus-within reveals the trigger for keyboard users', () => {
    render(
      <RowActionsMenu actions={makeActions()}>
        <span>Row content</span>
      </RowActionsMenu>,
    )
    const trigger = screen.getByRole('button', { name: 'Row actions' })
    const wrapper = trigger.parentElement
    // focus-within on the wrapper + focus-visible on the button both surface it.
    expect(wrapper?.className).toContain('focus-within:opacity-100')
    expect(trigger.className).toContain('focus-visible:opacity-100')
  })

  it('renders no trigger when there are no actions', () => {
    render(
      <RowActionsMenu actions={[]}>
        <span>Row content</span>
      </RowActionsMenu>,
    )
    expect(screen.getByText('Row content')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Row actions' }),
    ).not.toBeInTheDocument()
  })

  // ---------------------------------------------------------------------------
  // Open / Close + selection
  // ---------------------------------------------------------------------------

  it('menu is hidden until the trigger is clicked', () => {
    render(
      <RowActionsMenu actions={makeActions()}>
        <span>Row content</span>
      </RowActionsMenu>,
    )
    expect(screen.queryByText('Rename')).not.toBeInTheDocument()
    expect(screen.queryByText('Archive')).not.toBeInTheDocument()
  })

  it('clicking the trigger opens the menu and shows the actions', async () => {
    const user = userEvent.setup()
    render(
      <RowActionsMenu actions={makeActions()}>
        <span>Row content</span>
      </RowActionsMenu>,
    )

    await user.click(screen.getByRole('button', { name: 'Row actions' }))

    expect(screen.getByText('Rename')).toBeInTheDocument()
    expect(screen.getByText('Archive')).toBeInTheDocument()
  })

  it('calls action.onClick when a menu item is selected', async () => {
    const user = userEvent.setup()
    const renameFn = vi.fn()
    const actions = makeActions([{ onClick: renameFn }])

    render(
      <RowActionsMenu actions={actions}>
        <span>Row content</span>
      </RowActionsMenu>,
    )

    await user.click(screen.getByRole('button', { name: 'Row actions' }))
    await user.click(screen.getByText('Rename'))

    expect(renameFn).toHaveBeenCalledOnce()
  })

  // ---------------------------------------------------------------------------
  // Destructive variant
  // ---------------------------------------------------------------------------

  it('the destructive variant maps to the Orion error token', async () => {
    const user = userEvent.setup()
    render(
      <RowActionsMenu actions={makeActions()}>
        <span>Row content</span>
      </RowActionsMenu>,
    )

    await user.click(screen.getByRole('button', { name: 'Row actions' }))

    const destructiveItem = screen
      .getByText('Archive')
      .closest('[role="menuitem"]')
    expect(destructiveItem?.className).toContain('text-orion-error')
  })

  it('the default variant does NOT use the error token', async () => {
    const user = userEvent.setup()
    render(
      <RowActionsMenu actions={makeActions()}>
        <span>Row content</span>
      </RowActionsMenu>,
    )

    await user.click(screen.getByRole('button', { name: 'Row actions' }))

    const defaultItem = screen.getByText('Rename').closest('[role="menuitem"]')
    expect(defaultItem?.className).not.toContain('text-orion-error')
  })

  // ---------------------------------------------------------------------------
  // Disabled items
  // ---------------------------------------------------------------------------

  it('a disabled item does not fire its onClick when selected', async () => {
    const user = userEvent.setup()
    const disabledFn = vi.fn()
    const actions: RowAction[] = [
      { id: 'rename', label: 'Rename', onClick: vi.fn() },
      {
        id: 'archive',
        label: 'Archive',
        onClick: disabledFn,
        variant: 'destructive',
        disabled: true,
      },
    ]

    render(
      <RowActionsMenu actions={actions}>
        <span>Row content</span>
      </RowActionsMenu>,
    )

    await user.click(screen.getByRole('button', { name: 'Row actions' }))
    await user.click(screen.getByText('Archive'))

    expect(disabledFn).not.toHaveBeenCalled()
  })

  // ---------------------------------------------------------------------------
  // ARIA / icons
  // ---------------------------------------------------------------------------

  it('menu items expose role=menuitem', async () => {
    const user = userEvent.setup()
    render(
      <RowActionsMenu actions={makeActions()}>
        <span>Row content</span>
      </RowActionsMenu>,
    )

    await user.click(screen.getByRole('button', { name: 'Row actions' }))

    expect(screen.getAllByRole('menuitem')).toHaveLength(2)
  })

  it('renders an action icon when provided', async () => {
    const user = userEvent.setup()
    const actions: RowAction[] = [
      {
        id: 'rename',
        label: 'Rename',
        onClick: vi.fn(),
        icon: <svg data-testid="action-icon" />,
      },
    ]

    render(
      <RowActionsMenu actions={actions}>
        <span>Row content</span>
      </RowActionsMenu>,
    )

    await user.click(screen.getByRole('button', { name: 'Row actions' }))

    expect(screen.getByTestId('action-icon')).toBeInTheDocument()
  })
})
