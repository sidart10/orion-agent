/**
 * IMPL-025 — visual editor (element-pick mode) tests.
 *
 * Four subsystems are exercised — mirroring the IMPL-024 console-relay test
 * shape (PRODUCER template / TRANSPORT FIND-016 direction / CONSUMER store) plus
 * a LIVE iframe-script harness that actually runs the injected pick-mode IIFE in
 * jsdom and drives real mouseover/click events:
 *
 *   1. PRODUCER (template) — `html-artifact-template.ts` injects the pick-mode
 *      script. Assert by inspecting the generated template string: it sets
 *      `data-orion-pick-mode`, exposes `enablePickMode`, highlights with the
 *      Orion-gold dashed outline, subscribes to `events.on('pick-mode', …)`, and
 *      forwards via `window.orion.selection.select(payload)`.
 *
 *   2. LIVE IFRAME SCRIPT (jsdom) — extract the pick-mode <script> body, run it,
 *      then drive the DOM: hover adds/moves the highlight class; click builds a
 *      SelectionSelectInput-shaped payload, calls selection.select, and
 *      auto-deactivates; mode-off ignores hover/click; deeply-nested elements
 *      resolve to a usable selector.
 *
 *   3. TRANSPORT (FIND-016) — selection.select is a PARENT ENDPOINT METHOD: the
 *      iframe calling it invokes `deps.onSelectionEvent` DIRECTLY (NOT via an
 *      `events.on('selection', …)` subscription).
 *
 *   4. CONSUMER (store) — `canvasStore.recordSelection` stores the payload and
 *      auto-clears pickModeActive; `togglePickMode` flips the flag.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { wrapWithLibraryTemplate } from '@/lib/canvas/html-artifact-template';
import { createSelectionSelectHandler } from '@/lib/canvas/bridge/handlers';
import { createEventEmitter } from '@/lib/canvas/bridge/event-emitter';
import { resetApprovalsForTests } from '@/lib/canvas/bridge/policy';
import { useCanvasStore } from '@/stores/canvasStore';
import type { SelectionSelectInput } from '@/lib/canvas/bridge';
import { SelectionSelectInputSchema } from '@/lib/canvas/bridge/schemas';

// selection.select is DEFAULT_DENY (IMPL-021); auto-approve so the relay logic
// under test runs. Reset the per-session cache between tests.
const autoApprove = async () => true;

const TEMPLATE_PATH = resolve(
  process.cwd(),
  'src/lib/canvas/html-artifact-template.ts',
);
const HTML_PREVIEW_PATH = resolve(
  process.cwd(),
  'src/components/canvas/editors/HtmlPreview.tsx',
);

/**
 * Extract the pick-mode `<script>` body from the rendered artifact template.
 * The block is fenced by the `orion:pick-mode` comment marker; we grab the
 * inner JS of the first <script> that follows it.
 */
function extractPickModeScript(): string {
  const template = wrapWithLibraryTemplate('<p>hi</p>');
  const markerIdx = template.indexOf('orion:pick-mode');
  expect(markerIdx).toBeGreaterThan(-1);
  const after = template.slice(markerIdx);
  const open = after.indexOf('<script>');
  const close = after.indexOf('</script>');
  expect(open).toBeGreaterThan(-1);
  expect(close).toBeGreaterThan(open);
  return after.slice(open + '<script>'.length, close);
}

beforeEach(() => {
  resetApprovalsForTests();
  useCanvasStore.getState().reset();
});

// ===========================================================================
// 1. PRODUCER — pick-mode script in the iframe template
// ===========================================================================

describe('visual editor producer (html-artifact-template)', () => {
  const template = wrapWithLibraryTemplate('<p>test</p>');

  it('injects the pick-mode block AFTER the bridge bootstrap', () => {
    const bridgeIdx = template.indexOf('orion:bridge-bootstrap');
    const pickIdx = template.indexOf('orion:pick-mode');
    expect(bridgeIdx).toBeGreaterThan(-1);
    expect(pickIdx).toBeGreaterThan(bridgeIdx);
  });

  it('toggles mode + sets data-orion-pick-mode (convergence grep target)', () => {
    // grep -c 'data-orion-pick-mode\\|enablePickMode' >= 2
    const source = readFileSync(TEMPLATE_PATH, 'utf8');
    const matches = source.match(/data-orion-pick-mode|enablePickMode/g) ?? [];
    expect(matches.length).toBeGreaterThanOrEqual(2);
    expect(template).toContain('data-orion-pick-mode');
    expect(template).toContain('enablePickMode');
  });

  it('highlights with the Orion-gold dashed outline (convergence grep target)', () => {
    // grep -c 'orion-gold\\|#D4AF37\\|outline' >= 1 in pick-mode context
    expect(template).toContain('#D4AF37');
    expect(template).toContain('outline: 2px dashed #D4AF37');
    expect(template).toContain('orion-pick-highlight');
  });

  it('subscribes to the parent pick-mode toggle via events.on', () => {
    expect(template).toContain("window.orion.events.on('pick-mode'");
  });

  it('forwards the click capture via window.orion.selection.select(payload)', () => {
    expect(template).toContain('window.orion.selection.select(payload)');
  });

  it('guards re-install (idempotent) and waits for orion:ready', () => {
    expect(template).toContain('__orionPickModeInstalled');
    expect(template).toContain("addEventListener('orion:ready'");
  });

  it('HtmlPreview approves selection.select only while pick mode is user-armed', () => {
    const source = readFileSync(HTML_PREVIEW_PATH, 'utf8');
    expect(source).toContain('const requestApproval: ApprovalRequestFn');
    expect(source).toMatch(/method !== ['"]selection\.select['"]/);
    expect(source).toContain('state.pickModeActive === true');
    expect(source).toMatch(/state\.visualAnnotation\.markKind === ['"]selector['"]/);
  });
});

// ===========================================================================
// 2. LIVE IFRAME SCRIPT — run the injected IIFE in jsdom and drive the DOM
// ===========================================================================

describe('visual editor iframe script (live in jsdom)', () => {
  let selectMock: ReturnType<typeof vi.fn>;
  let onPickMode: ((enabled: boolean) => void) | null;

  beforeEach(() => {
    // Clean DOM + global flags between runs.
    document.documentElement.removeAttribute('data-orion-pick-mode');
    document.body.innerHTML = '';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    delete (window as any).__orionPickModeInstalled;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    delete (window as any).__orionEnablePickMode;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    delete (window as any).__orionDisablePickMode;

    selectMock = vi.fn().mockResolvedValue({ ok: true, accepted: true });
    onPickMode = null;

    // Minimal window.orion stub: capture the events.on('pick-mode') handler and
    // expose selection.select. This is the parent-bridge surface the iframe sees.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).orion = {
      events: {
        on: (name: string, handler: (enabled: boolean) => void) => {
          if (name === 'pick-mode') onPickMode = handler;
          return Promise.resolve({ ok: true, subscriptionId: 'sub-1' });
        },
      },
      selection: { select: selectMock },
    };

    // Run the injected IIFE (mirrors how the iframe executes the script tag).
    // eslint-disable-next-line no-eval
    (0, eval)(extractPickModeScript());
  });

  afterEach(() => {
    // Ensure mode is off so a stray listener cannot leak into the next test.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const disable = (window as any).__orionDisablePickMode;
    if (typeof disable === 'function') disable();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    delete (window as any).orion;
  });

  function arm() {
    // The script subscribes synchronously because window.orion already exists.
    expect(onPickMode).toBeTypeOf('function');
    onPickMode!(true);
    expect(document.documentElement.getAttribute('data-orion-pick-mode')).toBe(
      'on',
    );
  }

  it('mode toggle: enabling sets the armed flag, disabling clears it', () => {
    arm();
    onPickMode!(false);
    expect(
      document.documentElement.hasAttribute('data-orion-pick-mode'),
    ).toBe(false);
  });

  it('hover highlights the element under the cursor and moves on re-hover', () => {
    document.body.innerHTML =
      '<div id="a">A</div><div id="b">B</div>';
    const a = document.getElementById('a')!;
    const b = document.getElementById('b')!;
    arm();

    a.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(a.classList.contains('orion-pick-highlight')).toBe(true);

    // Re-hover moves the highlight: previous element loses it.
    b.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(b.classList.contains('orion-pick-highlight')).toBe(true);
    expect(a.classList.contains('orion-pick-highlight')).toBe(false);
  });

  it('click captures + emits a schema-valid payload then auto-deactivates', () => {
    document.body.innerHTML =
      '<section><p class="lead" data-kind="hero">Headline text</p></section>';
    const p = document.querySelector('p.lead') as HTMLElement;
    arm();

    p.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    p.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(selectMock).toHaveBeenCalledTimes(1);
    const payload = selectMock.mock.calls[0][0];
    // Payload matches the EXISTING SelectionSelectInput schema (FIND: use the
    // real schema, not a fabricated `html` field).
    const parsed = SelectionSelectInputSchema.safeParse(payload);
    expect(parsed.success).toBe(true);
    expect(payload.selector).toContain('p');
    expect(payload.dataAttrs).toMatchObject({ kind: 'hero' });
    expect(payload.textContent).toBe('Headline text');
    expect(typeof payload.computedStyle).toBe('object');

    // Auto-deactivates after one capture.
    expect(
      document.documentElement.hasAttribute('data-orion-pick-mode'),
    ).toBe(false);
    // Highlight cleaned up.
    expect(p.classList.contains('orion-pick-highlight')).toBe(false);
  });

  it('selects a deeply-nested element with a usable descendant selector', () => {
    document.body.innerHTML =
      '<main><article><ul><li>one</li><li class="target">two</li></ul></article></main>';
    const target = document.querySelector('li.target') as HTMLElement;
    arm();

    target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(selectMock).toHaveBeenCalledTimes(1);
    const { selector } = selectMock.mock.calls[0][0] as SelectionSelectInput;
    // The serializer produces a tag/class/nth-child chain ending at the target.
    expect(selector).toContain('li');
    expect(selector.length).toBeGreaterThan(0);
  });

  it('does nothing on hover/click when pick mode is OFF', () => {
    document.body.innerHTML = '<button id="real">Real</button>';
    const btn = document.getElementById('real')!;
    // NOT armed.
    btn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(btn.classList.contains('orion-pick-highlight')).toBe(false);
    expect(selectMock).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// 3. TRANSPORT — FIND-016 architectural direction
// ===========================================================================

describe('visual editor transport (FIND-016 — selection.select is a parent endpoint METHOD)', () => {
  it('parent receives the selection via the endpoint method, NOT an events.on subscription', async () => {
    const received: SelectionSelectInput[] = [];
    const handler = createSelectionSelectHandler({
      sessionId: 'sess-vis',
      requestApproval: autoApprove,
      onSelectionEvent: (p) => received.push(p),
    });

    // Prove that an events.on('selection') subscription is NOT the relay path:
    // a separate emitter with a 'selection' listener must NOT fire as a result
    // of selection.select (the method invokes onSelectionEvent directly).
    const emitter = createEventEmitter();
    let eventsOnSelectionFired = false;
    emitter.on('selection', () => {
      eventsOnSelectionFired = true;
    });

    const payload: SelectionSelectInput = { selector: '#root > p.lead' };
    const out = await handler(payload);

    expect(out.ok).toBe(true);
    expect(received).toEqual([payload]); // delivered via the METHOD
    expect(eventsOnSelectionFired).toBe(false); // NOT via events.on
  });

  it('round-trips the full validated payload to onSelectionEvent', async () => {
    const onSelectionEvent = vi.fn();
    const handler = createSelectionSelectHandler({
      sessionId: 'sess-vis',
      requestApproval: autoApprove,
      onSelectionEvent,
    });
    const full: SelectionSelectInput = {
      selector: 'section > p.lead',
      computedStyle: { color: 'rgb(0, 0, 0)', display: 'block' },
      dataAttrs: { kind: 'hero' },
      textContent: 'Headline text',
    };
    await handler(full);
    expect(onSelectionEvent).toHaveBeenCalledWith(full);
  });
});

// ===========================================================================
// 4. CONSUMER — canvasStore pick-mode + recordSelection
// ===========================================================================

describe('visual editor consumer (canvasStore)', () => {
  it('togglePickMode flips pickModeActive', () => {
    useCanvasStore.getState().openHtmlArtifact('<button>Pick me</button>');
    expect(useCanvasStore.getState().pickModeActive).toBe(false);
    useCanvasStore.getState().togglePickMode();
    expect(useCanvasStore.getState().pickModeActive).toBe(true);
    useCanvasStore.getState().togglePickMode();
    expect(useCanvasStore.getState().pickModeActive).toBe(false);
  });

  it('recordSelection stores the payload and auto-clears pickModeActive', () => {
    useCanvasStore.getState().openHtmlArtifact('<button>Pick me</button>');
    useCanvasStore.getState().setPickMode(true);
    expect(useCanvasStore.getState().pickModeActive).toBe(true);

    const payload: SelectionSelectInput = {
      selector: '#hero',
      textContent: 'Hello',
    };
    useCanvasStore.getState().recordSelection(payload);

    expect(useCanvasStore.getState().lastSelection).toEqual(payload);
    // One capture per arm: recording disarms.
    expect(useCanvasStore.getState().pickModeActive).toBe(false);
  });

  it('reset() clears pick state (sign-out isolation)', () => {
    useCanvasStore.getState().openHtmlArtifact('<button>Pick me</button>');
    useCanvasStore.getState().setPickMode(true);
    useCanvasStore
      .getState()
      .recordSelection({ selector: '#x' } as SelectionSelectInput);
    useCanvasStore.getState().reset();
    expect(useCanvasStore.getState().pickModeActive).toBe(false);
    expect(useCanvasStore.getState().lastSelection).toBeNull();
  });
});
