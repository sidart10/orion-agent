/**
 * Tests for parent-watch.mjs (IMPL-001, WFS-bg-services-consolidation-2026-05-01).
 *
 * Verifies the sidecar's parent-PID watchdog:
 *   1. Parent alive → no exit, polls continue.
 *   2. Parent gone (ESRCH) → process.exit(0) within one interval.
 *   3. Invalid pid (NaN, 0, negative, undefined) → no-op + warn, no timer armed.
 *   4. EPERM / other errors → keep watching, do NOT exit.
 *
 * @see src-tauri/sidecar/lib/parent-watch.mjs
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { startParentWatch } from '../../../src-tauri/sidecar/lib/parent-watch.mjs';

describe('parent-watch.mjs — sidecar self-termination on parent death', () => {
  let killSpy: ReturnType<typeof vi.spyOn>;
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    // process.exit must be stubbed BEFORE the watch fires — let it return
    // instead of actually exiting the test runner.
    exitSpy = vi
      .spyOn(process, 'exit')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .mockImplementation(((_code?: number) => undefined as never) as any);
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('(a) parent alive → does NOT call process.exit; keeps polling', () => {
    // process.kill(pid, 0) returns true silently when target exists.
    killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);

    const handle = startParentWatch(99999, 5000);

    // Advance through 3 intervals — still alive, still polling.
    vi.advanceTimersByTime(15000);

    expect(killSpy).toHaveBeenCalledTimes(3);
    expect(killSpy).toHaveBeenCalledWith(99999, 0);
    expect(exitSpy).not.toHaveBeenCalled();

    handle.stop();
  });

  it('(b) parent goes away (ESRCH) → calls process.exit(0) within intervalMs', () => {
    let tickCount = 0;
    killSpy = vi.spyOn(process, 'kill').mockImplementation(() => {
      tickCount += 1;
      // First two ticks succeed; third tick: parent gone.
      if (tickCount >= 3) {
        const err = new Error('kill ESRCH') as NodeJS.ErrnoException;
        err.code = 'ESRCH';
        throw err;
      }
      return true;
    });

    startParentWatch(12345, 5000);

    // First two intervals — parent still alive.
    vi.advanceTimersByTime(10000);
    expect(exitSpy).not.toHaveBeenCalled();

    // Third interval — parent dies, sidecar exits.
    vi.advanceTimersByTime(5000);
    expect(killSpy).toHaveBeenCalledTimes(3);
    expect(exitSpy).toHaveBeenCalledTimes(1);
    expect(exitSpy).toHaveBeenCalledWith(0);

    // Subsequent ticks must NOT happen (timer was cleared on exit).
    vi.advanceTimersByTime(20000);
    expect(killSpy).toHaveBeenCalledTimes(3);
  });

  it('(c) invalid pid (NaN) → no-op + warn, no timer armed', () => {
    killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);

    const handle = startParentWatch('not-a-number', 5000);

    vi.advanceTimersByTime(60000);

    expect(killSpy).not.toHaveBeenCalled();
    expect(exitSpy).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('invalid parent pid'),
    );
    // stop() handle is callable even when watch was never armed.
    expect(() => handle.stop()).not.toThrow();
  });

  it('(c2) zero pid → no-op + warn (0 means current process group on Unix; wrong semantics)', () => {
    killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);

    startParentWatch(0, 5000);
    vi.advanceTimersByTime(60000);

    expect(killSpy).not.toHaveBeenCalled();
    expect(exitSpy).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('invalid parent pid'));
  });

  it('(c3) negative pid → no-op + warn', () => {
    killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);

    startParentWatch(-1, 5000);
    vi.advanceTimersByTime(60000);

    expect(killSpy).not.toHaveBeenCalled();
    expect(exitSpy).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('invalid parent pid'));
  });

  it('(d) string pid (env vars arrive as strings) is coerced via parseInt', () => {
    killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);

    startParentWatch('42', 5000);

    vi.advanceTimersByTime(5000);
    expect(killSpy).toHaveBeenCalledWith(42, 0);
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('(e) EPERM error → keep watching, do NOT exit', () => {
    killSpy = vi.spyOn(process, 'kill').mockImplementation(() => {
      const err = new Error('kill EPERM') as NodeJS.ErrnoException;
      err.code = 'EPERM';
      throw err;
    });

    startParentWatch(7777, 5000);

    vi.advanceTimersByTime(15000);

    expect(killSpy).toHaveBeenCalledTimes(3);
    expect(exitSpy).not.toHaveBeenCalled();
    // Each EPERM gets logged as unexpected.
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('unexpected error'));
  });

  it('(f) stop() handle clears the interval — no further polls', () => {
    killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);

    const handle = startParentWatch(12345, 5000);

    vi.advanceTimersByTime(5000);
    expect(killSpy).toHaveBeenCalledTimes(1);

    handle.stop();

    vi.advanceTimersByTime(60000);
    // No additional polls after stop().
    expect(killSpy).toHaveBeenCalledTimes(1);
  });
});
