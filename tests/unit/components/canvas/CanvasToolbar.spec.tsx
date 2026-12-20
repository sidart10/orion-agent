/**
 * IMPL-025 — CanvasToolbar tests.
 *
 * The toolbar hosts the visual-editor element-pick toggle. It is intentionally
 * thin: it requests `canvasStore.togglePickMode`; the store gates that request
 * through the visual annotation state. The bridge plumbing (pushing the toggle
 * into the iframe + receiving the captured selection) lives in HtmlPreview and
 * is covered by visual-editor.spec.ts.
 */

import { render, screen } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { CanvasToolbar } from '@/components/canvas/CanvasToolbar';
import { useCanvasStore } from '@/stores/canvasStore';

beforeEach(() => {
  useCanvasStore.getState().reset();
});

function openHtmlPreview() {
  useCanvasStore.getState().openHtmlArtifact('<main>Preview</main>');
}

function expectUnavailable(control: HTMLElement) {
  expect(control).toHaveAttribute('aria-disabled', 'true');
  expect(control).toHaveAttribute('data-disabled', 'true');
}

function expectAvailable(control: HTMLElement) {
  expect(control).toHaveAttribute('aria-disabled', 'false');
  expect(control).toHaveAttribute('data-disabled', 'false');
}

describe('CanvasToolbar', () => {
  it('renders the pick-element toggle button', () => {
    render(<CanvasToolbar />);
    expect(screen.getByLabelText('Select')).toBeInTheDocument();
  });

  it('reflects the idle state with aria-pressed=false', () => {
    render(<CanvasToolbar />);
    const btn = screen.getByLabelText('Select');
    expect(btn).toHaveAttribute('aria-pressed', 'false');
    expect(btn).toHaveAttribute('data-active', 'false');
  });

  it('does not arm pick mode without an annotatable preview surface', async () => {
    const user = userEvent.setup();
    render(<CanvasToolbar />);
    expect(useCanvasStore.getState().pickModeActive).toBe(false);

    await user.click(screen.getByLabelText('Select'));
    expect(useCanvasStore.getState().pickModeActive).toBe(false);
  });

  it('clicking toggles canvasStore.pickModeActive on for htmlpreview', async () => {
    const user = userEvent.setup();
    openHtmlPreview();
    render(<CanvasToolbar />);
    expect(useCanvasStore.getState().pickModeActive).toBe(false);

    await user.click(screen.getByLabelText('Select'));
    expect(useCanvasStore.getState().pickModeActive).toBe(true);
  });

  it('clicking again toggles pick mode back off', async () => {
    const user = userEvent.setup();
    openHtmlPreview();
    render(<CanvasToolbar />);
    const btn = screen.getByLabelText('Select');

    await user.click(btn);
    expect(useCanvasStore.getState().pickModeActive).toBe(true);
    await user.click(btn);
    expect(useCanvasStore.getState().pickModeActive).toBe(false);
  });

  it('reflects active state (aria-pressed=true) when pick mode is on', () => {
    openHtmlPreview();
    useCanvasStore.getState().setPickMode(true);
    render(<CanvasToolbar />);
    const btn = screen.getByLabelText('Select');
    expect(btn).toHaveAttribute('aria-pressed', 'true');
    expect(btn).toHaveAttribute('data-active', 'true');
  });

  it('carries the pick-mode action data hook + advertises the shortcut', () => {
    openHtmlPreview();
    render(<CanvasToolbar />);
    const btn = screen.getByLabelText('Select');
    expect(btn).toHaveAttribute('data-canvas-action', 'select');
    expect(btn).toHaveAttribute('title', expect.stringContaining('Cmd+Shift+C'));
  });

  it('renders responsive preview viewport controls', () => {
    openHtmlPreview();
    render(<CanvasToolbar />);
    expect(screen.getByTestId('preview-viewport-controls')).toBeInTheDocument();
    expect(screen.getByLabelText('Desktop preview')).toBeInTheDocument();
    expect(screen.getByLabelText('Tablet preview')).toBeInTheDocument();
    expect(screen.getByLabelText('Mobile preview')).toBeInTheDocument();
    expect(screen.getByLabelText('Compare preview sizes')).toBeInTheDocument();
  });

  it('renders Open Design review controls without arming annotation on blank canvas', async () => {
    const user = userEvent.setup();
    render(<CanvasToolbar />);

    expect(screen.getByTestId('preview-annotation-tools')).toBeInTheDocument();
    expectUnavailable(screen.getByLabelText('Screenshot'));
    expectUnavailable(screen.getByLabelText('Comment'));
    expectUnavailable(screen.getByLabelText('Mark'));
    expectUnavailable(screen.getByLabelText('Edit'));
    expectUnavailable(screen.getByLabelText('Select'));
    expectUnavailable(screen.getByLabelText('Comments (0)'));
    expectUnavailable(screen.getByLabelText('100%'));
    expect(screen.queryByTestId('preview-viewport-controls')).toBeNull();

    await user.click(screen.getByLabelText('Mark'));
    expect(useCanvasStore.getState().visualAnnotation).toMatchObject({
      status: 'idle',
    });
  });

  it('uses Orion v3 pill chrome instead of square control groups', () => {
    openHtmlPreview();
    render(<CanvasToolbar />);

    expect(screen.getByTestId('preview-viewport-controls')).toHaveClass(
      'rounded-pill',
    );
    expect(screen.getByTestId('preview-annotation-tools')).toHaveClass(
      'rounded-pill',
    );
    expect(screen.getByLabelText('Desktop preview')).toHaveClass(
      'rounded-pill',
    );
    expect(screen.getByLabelText('Screenshot')).toHaveClass('rounded-pill');
  });

  it('enables screenshot capture when a host preview supplies the handler', async () => {
    const user = userEvent.setup();
    const onScreenshot = vi.fn();
    openHtmlPreview();
    render(<CanvasToolbar onScreenshot={onScreenshot} />);

    const screenshot = screen.getByLabelText('Screenshot');
    expectAvailable(screenshot);
    expect(screenshot).toHaveAttribute('title', 'Capture preview screenshot');

    await user.click(screenshot);
    expect(onScreenshot).toHaveBeenCalledTimes(1);
  });

  it('opens the annotation dock in box mode for html previews', async () => {
    const user = userEvent.setup();
    openHtmlPreview();
    render(<CanvasToolbar />);

    await user.click(screen.getByLabelText('Mark'));

    expect(useCanvasStore.getState().visualAnnotation).toMatchObject({
      status: 'active',
      markKind: 'box',
      intent: 'stage',
    });
    expect(screen.getByLabelText('Mark')).toHaveAttribute(
      'data-active',
      'true',
    );
  });

  it('opens the annotation dock in note mode for comments', async () => {
    const user = userEvent.setup();
    openHtmlPreview();
    render(<CanvasToolbar />);

    await user.click(screen.getByLabelText('Comment'));

    expect(useCanvasStore.getState().visualAnnotation).toMatchObject({
      status: 'active',
      markKind: 'note',
      intent: 'stage',
    });
    expect(screen.getByLabelText('Comment')).toHaveAttribute(
      'data-active',
      'true',
    );
  });

  it('opens the annotation dock in pen mode for edits', async () => {
    const user = userEvent.setup();
    openHtmlPreview();
    render(<CanvasToolbar />);

    await user.click(screen.getByLabelText('Edit'));

    expect(useCanvasStore.getState().visualAnnotation).toMatchObject({
      status: 'active',
      markKind: 'pen',
      intent: 'stage',
    });
    expect(screen.getByLabelText('Edit')).toHaveAttribute(
      'data-active',
      'true',
    );
  });

  it('selects a persisted mobile preview viewport', async () => {
    const user = userEvent.setup();
    openHtmlPreview();
    render(<CanvasToolbar />);

    await user.click(screen.getByLabelText('Mobile preview'));

    expect(useCanvasStore.getState().htmlPreviewViewportMode).toBe('mobile');
    expect(screen.getByLabelText('Mobile preview')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('toggles compare mode without clearing the selected viewport', async () => {
    const user = userEvent.setup();
    openHtmlPreview();
    render(<CanvasToolbar />);

    await user.click(screen.getByLabelText('Tablet preview'));
    await user.click(screen.getByLabelText('Compare preview sizes'));

    expect(useCanvasStore.getState().htmlPreviewViewportMode).toBe('tablet');
    expect(useCanvasStore.getState().htmlPreviewCompareMode).toBe(true);
    expect(screen.getByLabelText('Tablet preview')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByLabelText('Compare preview sizes')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('uses the design-system Button (no raw <button> with raw colors)', () => {
    const { container } = render(<CanvasToolbar />);
    // The Button renders an actual <button>, but it must carry orion-token
    // classes (gold focus ring / token-based variants) — never raw Tailwind
    // colors. Assert no raw gray/blue/white color utilities leaked in.
    const html = container.innerHTML;
    expect(html).not.toMatch(/text-gray-|bg-gray-|text-blue-|bg-blue-|text-white\b/);
  });

  it('shows image review tools without HTML viewport or DOM select', async () => {
    const user = userEvent.setup();
    const onZoom = vi.fn();
    useCanvasStore.getState().openFile('/tmp/reference.png', 'fallback');

    render(<CanvasToolbar onZoom={onZoom} zoomLabel="Fit" />);

    expect(screen.queryByTestId('preview-viewport-controls')).toBeNull();
    expectAvailable(screen.getByLabelText('Comment'));
    expectAvailable(screen.getByLabelText('Mark'));
    expectAvailable(screen.getByLabelText('Edit'));
    expectUnavailable(screen.getByLabelText('Select'));
    expectAvailable(screen.getByLabelText('Fit'));

    await user.click(screen.getByLabelText('Mark'));
    expect(useCanvasStore.getState().visualAnnotation).toMatchObject({
      status: 'active',
      markKind: 'box',
    });

    await user.click(screen.getByLabelText('Fit'));
    expect(onZoom).toHaveBeenCalledTimes(1);
  });

  it('disables audio screenshot and mark controls with clear titles', () => {
    useCanvasStore.getState().openFile('/tmp/song.mp3', 'fallback');

    render(<CanvasToolbar />);

    expectUnavailable(screen.getByLabelText('Screenshot'));
    expect(screen.getByLabelText('Screenshot')).toHaveAttribute(
      'title',
      expect.stringContaining('Audio files have no visual frame'),
    );
    expectUnavailable(screen.getByLabelText('Mark'));
    expectUnavailable(screen.getByLabelText('Select'));
  });
});
