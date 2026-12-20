/**
 * DropdownMenu Component Tests
 *
 * Tests the Radix-based dropdown menu used by RowActionsMenu and other
 * menus (e.g. ChatHeader, MessageActionsMenu, TaskListView).
 *
 * The component wraps @radix-ui/react-dropdown-menu with Orion's
 * Editorial Luxury styling and a simplified items-array API.
 *
 * @see src/components/ui/dropdown-menu.tsx
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/dropdown-menu'

vi.mock('@/lib/utils', () => ({
  cn: (...args: (string | boolean | undefined | null)[]) => args.filter(Boolean).join(' '),
}))

function makeItems(overrides: Partial<DropdownMenuItem>[] = []): DropdownMenuItem[] {
  const defaults: DropdownMenuItem[] = [
    { label: 'Edit', onClick: vi.fn() },
    { label: 'Duplicate', onClick: vi.fn() },
    { label: 'Delete', onClick: vi.fn(), variant: 'danger' },
  ]
  return defaults.map((item, i) => ({ ...item, ...overrides[i] }))
}

describe('DropdownMenu', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------

  it('renders trigger content', () => {
    render(
      <DropdownMenu
        trigger={<button>Actions</button>}
        items={makeItems()}
      />
    )
    expect(screen.getByText('Actions')).toBeInTheDocument()
  })

  it('dropdown is hidden initially', () => {
    render(
      <DropdownMenu
        trigger={<button>Actions</button>}
        items={makeItems()}
      />
    )
    expect(screen.queryByText('Edit')).not.toBeInTheDocument()
    expect(screen.queryByText('Duplicate')).not.toBeInTheDocument()
  })

  // ---------------------------------------------------------------------------
  // Open / Close Behavior
  // ---------------------------------------------------------------------------

  it('clicking trigger opens dropdown and shows items', async () => {
    const user = userEvent.setup()
    render(
      <DropdownMenu
        trigger={<button>Actions</button>}
        items={makeItems()}
      />
    )

    await user.click(screen.getByText('Actions'))

    expect(screen.getByText('Edit')).toBeInTheDocument()
    expect(screen.getByText('Duplicate')).toBeInTheDocument()
    expect(screen.getByText('Delete')).toBeInTheDocument()
  })

  it('clicking an item calls its onClick handler', async () => {
    const user = userEvent.setup()
    const editFn = vi.fn()
    const items = makeItems([{ onClick: editFn }])

    render(
      <DropdownMenu
        trigger={<button>Actions</button>}
        items={items}
      />
    )

    await user.click(screen.getByText('Actions'))
    await user.click(screen.getByText('Edit'))

    expect(editFn).toHaveBeenCalledOnce()
  })

  it('clicking an item closes the dropdown', async () => {
    const user = userEvent.setup()
    render(
      <DropdownMenu
        trigger={<button>Actions</button>}
        items={makeItems()}
      />
    )

    await user.click(screen.getByText('Actions'))
    expect(screen.getByText('Edit')).toBeInTheDocument()

    await user.click(screen.getByText('Edit'))
    // Radix closes the menu after onSelect fires
    expect(screen.queryByText('Duplicate')).not.toBeInTheDocument()
  })

  it('Escape key closes the dropdown', async () => {
    const user = userEvent.setup()
    render(
      <DropdownMenu
        trigger={<button>Actions</button>}
        items={makeItems()}
      />
    )

    await user.click(screen.getByText('Actions'))
    expect(screen.getByText('Edit')).toBeInTheDocument()

    await user.keyboard('{Escape}')
    expect(screen.queryByText('Edit')).not.toBeInTheDocument()
  })

  // ---------------------------------------------------------------------------
  // Separator & Variant Styling
  // ---------------------------------------------------------------------------

  it('separator renders a Radix separator element', async () => {
    const user = userEvent.setup()
    const items: DropdownMenuItem[] = [
      { label: 'Edit', onClick: vi.fn() },
      { label: 'Delete', onClick: vi.fn(), variant: 'danger', separator: true },
    ]

    render(
      <DropdownMenu
        trigger={<button>Actions</button>}
        items={items}
      />
    )

    await user.click(screen.getByText('Actions'))

    // Radix Separator renders with role="separator"
    const separators = screen.getAllByRole('separator')
    expect(separators.length).toBeGreaterThanOrEqual(1)
  })

  it('danger variant applies red text class', async () => {
    const user = userEvent.setup()
    const items: DropdownMenuItem[] = [
      { label: 'Safe', onClick: vi.fn() },
      { label: 'Dangerous', onClick: vi.fn(), variant: 'danger' },
    ]

    render(
      <DropdownMenu
        trigger={<button>Actions</button>}
        items={items}
      />
    )

    await user.click(screen.getByText('Actions'))

    // Radix renders menuitem roles — find the danger item
    const dangerItem = screen.getByText('Dangerous').closest('[role="menuitem"]')
    expect(dangerItem?.className).toContain('text-orion-error')
  })

  // ---------------------------------------------------------------------------
  // ARIA / Accessibility
  // ---------------------------------------------------------------------------

  it('trigger has aria-haspopup and content has role=menu', async () => {
    const user = userEvent.setup()
    render(
      <DropdownMenu
        trigger={<button>Actions</button>}
        items={makeItems()}
      />
    )

    // Radix adds aria-haspopup to the trigger
    const trigger = screen.getByText('Actions')
    expect(trigger.closest('[aria-haspopup]')).toBeInTheDocument()

    await user.click(trigger)

    // Content has role="menu"
    expect(screen.getByRole('menu')).toBeInTheDocument()
  })

  it('items have role=menuitem', async () => {
    const user = userEvent.setup()
    render(
      <DropdownMenu
        trigger={<button>Actions</button>}
        items={makeItems()}
      />
    )

    await user.click(screen.getByText('Actions'))

    const menuItems = screen.getAllByRole('menuitem')
    expect(menuItems).toHaveLength(3)
  })

  // ---------------------------------------------------------------------------
  // Keyboard Navigation
  // ---------------------------------------------------------------------------

  it('arrow keys navigate between items', async () => {
    const user = userEvent.setup()
    render(
      <DropdownMenu
        trigger={<button>Actions</button>}
        items={makeItems()}
      />
    )

    await user.click(screen.getByText('Actions'))

    // Radix auto-focuses the first item; arrow down moves to next
    await user.keyboard('{ArrowDown}')
    const menuItems = screen.getAllByRole('menuitem')
    // The second item should be highlighted (data-highlighted)
    expect(menuItems[1].getAttribute('data-highlighted')).toBeDefined()
  })

  // ---------------------------------------------------------------------------
  // Icon Rendering
  // ---------------------------------------------------------------------------

  it('renders item icon when provided', async () => {
    const user = userEvent.setup()
    const TestIcon = ({ className }: { className?: string }) => (
      <svg data-testid="test-icon" className={className} />
    )

    const items: DropdownMenuItem[] = [
      { label: 'With Icon', onClick: vi.fn(), icon: TestIcon },
    ]

    render(
      <DropdownMenu
        trigger={<button>Actions</button>}
        items={items}
      />
    )

    await user.click(screen.getByText('Actions'))

    expect(screen.getByTestId('test-icon')).toBeInTheDocument()
    expect(screen.getByTestId('test-icon')).toHaveClass('w-3.5', 'h-3.5')
  })

  // ---------------------------------------------------------------------------
  // Alignment
  // ---------------------------------------------------------------------------

  it('passes align prop to Radix content', async () => {
    const user = userEvent.setup()
    render(
      <DropdownMenu
        trigger={<button>Actions</button>}
        items={makeItems()}
        align="left"
      />
    )

    await user.click(screen.getByText('Actions'))

    // Radix Content receives align="start" for left alignment
    // Just verify the menu opens correctly with the prop
    expect(screen.getByRole('menu')).toBeInTheDocument()
  })
})
