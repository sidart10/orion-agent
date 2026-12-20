/**
 * Regression guard for the multi-day "wrong canvas on Explore" bug.
 *
 * Root cause: the "is this a full-page view (hide the chat canvas)?" concept was
 * hand-copied into 3 places (layoutStore, canvasStore.switchCanvasSession,
 * AppShell) and the copies DRIFTED — `explore` (and `studio`) were missing from
 * two of them, so a stale canvas from another session leaked onto the Explore
 * page. The fix consolidates everything onto `FULL_PAGE_VIEWS` +
 * `isCanvasSuppressedView`. This test fails if either drifts again.
 */

import { describe, it, expect } from 'vitest';
import { FULL_PAGE_VIEWS, isCanvasSuppressedView, type ViewMode } from '@/stores/layoutStore';

describe('canvas suppression on full-page views (anti-drift guard)', () => {
  it('suppresses the chat canvas on every full-page view that is NOT canvas-app', () => {
    // The exact views that bit us. Explore is the headline regression.
    for (const view of [
      'explore',
      'studio',
      'gallery',
      'marketplace',
      'automations',
    ] as ViewMode[]) {
      expect(isCanvasSuppressedView(view)).toBe(true);
    }
  });

  it('NEVER suppresses canvas-app — it IS the full-canvas viewer', () => {
    expect(isCanvasSuppressedView('canvas-app')).toBe(false);
  });

  it('does NOT suppress the canvas on views that coexist with it (chat, resources)', () => {
    expect(isCanvasSuppressedView('chat')).toBe(false);
    expect(isCanvasSuppressedView('resources')).toBe(false);
  });

  it('stays consistent with FULL_PAGE_VIEWS: every full-page view except canvas-app is suppressed', () => {
    // If a future view is added to FULL_PAGE_VIEWS, it is automatically covered
    // by the canvas render gate — no hand-maintained second list to forget.
    for (const view of FULL_PAGE_VIEWS) {
      const expected = view !== 'canvas-app';
      expect(isCanvasSuppressedView(view)).toBe(expected);
    }
  });

  it('explore is in the canonical FULL_PAGE_VIEWS set (the field that was missing)', () => {
    expect(FULL_PAGE_VIEWS.has('explore')).toBe(true);
    expect(FULL_PAGE_VIEWS.has('studio')).toBe(true);
  });
});
