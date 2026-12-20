/**
 * entity-actions Tests
 *
 * Verifies the RowActionsMenu action factories. Only actions with REAL behavior
 * are emitted: Rename (when `onRename` is supplied) + Archive (always). Pin /
 * Share / Copy link were removed 2026-06-02 (unwired stubs / a dead `orion://`
 * link with no handler). NO destructive-removal ("Delete") action ever appears —
 * Archive replaces it.
 *
 * Test ID Convention: EA-{SEQ}
 */

import { describe, it, expect, vi } from 'vitest'
import {
  projectRowActions,
  sessionRowActions,
  contactRowActions,
  mediaRowActions,
  type EntityActionHandlers,
} from '@/lib/entity-actions'

function handlers(over: Partial<EntityActionHandlers> = {}): EntityActionHandlers {
  return { onArchive: vi.fn(), ...over }
}

describe('entity-actions factories', () => {
  const factories = [
    { name: 'projectRowActions', fn: projectRowActions },
    { name: 'sessionRowActions', fn: sessionRowActions },
    { name: 'contactRowActions', fn: contactRowActions },
    { name: 'mediaRowActions', fn: mediaRowActions },
  ] as const

  // EA-001: without onRename, the only action is Archive (no dead entries).
  it.each(factories)('EA-001: $name returns only Archive when onRename absent', ({ fn }) => {
    expect(fn(handlers()).map((a) => a.label)).toEqual(['Archive'])
  })

  // EA-002: with onRename, the list is exactly Rename then Archive.
  it.each(factories)('EA-002: $name returns Rename then Archive when onRename supplied', ({ fn }) => {
    expect(fn(handlers({ onRename: vi.fn() })).map((a) => a.label)).toEqual(['Rename', 'Archive'])
  })

  // EA-003: NO removed stub or destructive-removal action ever appears.
  it.each(factories)('EA-003: $name omits removed/stub + Delete actions', ({ fn }) => {
    const labels = fn(handlers({ onRename: vi.fn() })).map((a) => a.label)
    for (const banned of ['Delete', 'Remove', 'Trash', 'Pin', 'Share', 'Copy link']) {
      expect(labels).not.toContain(banned)
    }
  })

  // EA-004: the Archive action is destructive-styled and last in the list.
  it.each(factories)('EA-004: $name Archive action is destructive-variant and last', ({ fn }) => {
    const actions = fn(handlers({ onRename: vi.fn() }))
    const last = actions[actions.length - 1]
    expect(last.label).toBe('Archive')
    expect(last.variant).toBe('destructive')
  })

  // EA-005: clicking Archive invokes the supplied onArchive handler.
  it.each(factories)('EA-005: $name Archive onClick fires onArchive', ({ fn }) => {
    const onArchive = vi.fn()
    fn(handlers({ onArchive })).find((a) => a.label === 'Archive')!.onClick()
    expect(onArchive).toHaveBeenCalledTimes(1)
  })

  // EA-006: clicking Rename invokes the supplied onRename handler.
  it('EA-006: Rename onClick fires onRename', () => {
    const onRename = vi.fn()
    sessionRowActions(handlers({ onRename })).find((a) => a.label === 'Rename')!.onClick()
    expect(onRename).toHaveBeenCalledTimes(1)
  })

  // EA-006b: Rename is omitted entirely when onRename is absent (no dead entry).
  it('EA-006b: Rename is omitted when onRename absent', () => {
    expect(sessionRowActions(handlers()).map((a) => a.label)).not.toContain('Rename')
  })

  // EA-007: action ids are unique within a factory (safe React keys).
  it.each(factories)('EA-007: $name action ids are unique', ({ fn }) => {
    const ids = fn(handlers({ onRename: vi.fn() })).map((a) => a.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  // EA-008: every action carries an icon.
  it.each(factories)('EA-008: $name actions all have an icon', ({ fn }) => {
    for (const action of fn(handlers({ onRename: vi.fn() }))) {
      expect(action.icon).toBeDefined()
    }
  })
})
