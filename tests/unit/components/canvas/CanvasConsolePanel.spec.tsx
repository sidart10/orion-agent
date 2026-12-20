/**
 * IMPL-024 — CanvasConsolePanel tests.
 *
 * The panel is the CONSUMER UI for the DevTools console relay. It subscribes to
 * `canvasStore.consoleBuffer` and renders each entry with a level color (orion
 * tokens), a timestamp (Inter, no italic), and an expandable stack. Toggled with
 * Cmd+Shift+J. These tests render with `forceOpen` so the list is assertable
 * without dispatching the shortcut.
 */

import { render, screen, within } from '@testing-library/react';
import { describe, it, expect, beforeEach } from 'vitest';
import userEvent from '@testing-library/user-event';
import { CanvasConsolePanel } from '@/components/canvas/CanvasConsolePanel';
import { useCanvasStore, type ConsoleEntry } from '@/stores/canvasStore';

function entry(
  level: ConsoleEntry['level'],
  args: unknown[],
  stack?: string,
): ConsoleEntry {
  return { level, args, ts: Date.now(), stack };
}

beforeEach(() => {
  useCanvasStore.getState().clearConsoleBuffer();
});

describe('CanvasConsolePanel', () => {
  it('renders an empty state when the buffer is empty', () => {
    render(<CanvasConsolePanel forceOpen />);
    expect(screen.getByTestId('canvas-console-panel')).toBeInTheDocument();
    expect(screen.getByText(/No console output yet/i)).toBeInTheDocument();
  });

  it('renders relayed entries with their message text', () => {
    useCanvasStore.getState().appendConsoleEntry(entry('error', ['boom 42']));
    useCanvasStore.getState().appendConsoleEntry(entry('warn', ['heads up']));
    render(<CanvasConsolePanel forceOpen />);
    expect(screen.getByText(/boom 42/)).toBeInTheDocument();
    expect(screen.getByText(/heads up/)).toBeInTheDocument();
  });

  it('applies orion level tokens (error / warning) to entries', () => {
    useCanvasStore.getState().appendConsoleEntry(entry('error', ['err line']));
    useCanvasStore.getState().appendConsoleEntry(entry('warn', ['warn line']));
    render(<CanvasConsolePanel forceOpen />);

    const errLine = screen.getByText(/err line/);
    expect(errLine.className).toContain('text-orion-error');
    const warnLine = screen.getByText(/warn line/);
    expect(warnLine.className).toContain('text-orion-warning');
  });

  it('expands a stack trace on click when one is present', async () => {
    const user = userEvent.setup();
    useCanvasStore
      .getState()
      .appendConsoleEntry(
        entry('error', ['crash'], 'Error: crash\n  at foo (canvas.html:12:5)'),
      );
    render(<CanvasConsolePanel forceOpen />);

    // Stack hidden initially.
    expect(screen.queryByTestId('console-stack-0')).not.toBeInTheDocument();

    await user.click(screen.getByLabelText('Expand stack'));
    const stack = screen.getByTestId('console-stack-0');
    expect(within(stack).getByText(/at foo \(canvas\.html:12:5\)/)).toBeInTheDocument();
  });

  it('clears the buffer via the clear button', async () => {
    const user = userEvent.setup();
    useCanvasStore.getState().appendConsoleEntry(entry('log', ['hello']));
    render(<CanvasConsolePanel forceOpen />);
    expect(screen.getByText(/hello/)).toBeInTheDocument();

    await user.click(screen.getByLabelText('Clear console'));
    expect(useCanvasStore.getState().consoleBuffer).toHaveLength(0);
    expect(screen.getByText(/No console output yet/i)).toBeInTheDocument();
  });

  it('shows the entry count in the header', () => {
    useCanvasStore.getState().appendConsoleEntry(entry('log', ['a']));
    useCanvasStore.getState().appendConsoleEntry(entry('log', ['b']));
    useCanvasStore.getState().appendConsoleEntry(entry('log', ['c']));
    render(<CanvasConsolePanel forceOpen />);
    const panel = screen.getByTestId('canvas-console-panel');
    expect(within(panel).getByText('3')).toBeInTheDocument();
  });
});
