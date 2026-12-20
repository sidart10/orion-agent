/**
 * Chat Subscription - WidgetRender IPC Event Tests (LEGACY — Story 4.7)
 *
 * Originally added under Story 4.7 (Widget Render Pipeline), this test
 * file once asserted that CHAT_EVENT_NAMES contained a WIDGET_RENDER
 * entry. Under ISS-20260419-010, the entry was removed as a dead
 * listener — there is no `SidecarEvent::WidgetRender` variant in
 * `events.rs` and no emit-side `window.emit("orion://widget/render")`
 * in `routing.rs`. Subscribing to a channel nothing emits is wasted
 * registration cost.
 *
 * The assertion is now inverted: it guards against accidentally
 * re-adding the dead entry. If a real widget-rendering pipeline lands
 * later, wire BOTH the emit side AND the listener AND update this test.
 *
 * Test ID Convention: 4.7-UNIT-{SEQ}
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

describe('WidgetRender IPC event (Story 4.7) — LEGACY GUARD (ISS-20260419-010)', () => {
  beforeEach(() => {
    vi.resetModules()

    vi.doMock('@tauri-apps/api/event', () => ({
      listen: vi.fn().mockResolvedValue(vi.fn()),
    }))

    vi.doMock('@tauri-apps/api/core', () => ({
      invoke: vi.fn().mockResolvedValue('mocked'),
    }))
  })

  it('4.7-UNIT-003: CHAT_EVENT_NAMES does NOT include WIDGET_RENDER (ISS-20260419-010 — dead listener removed)', async () => {
    const { CHAT_EVENT_NAMES } = await import('@/lib/ipc/chat-subscription')
    expect(CHAT_EVENT_NAMES).not.toHaveProperty('WIDGET_RENDER')
  })
})
