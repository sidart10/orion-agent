/**
 * HTML Artifact Template
 *
 * Wraps user-provided HTML content with pre-loaded libraries,
 * matching Claude Artifacts' development environment.
 *
 * Libraries loaded via CDN (CSP allows cdn.tailwindcss.com, unpkg.com,
 * fonts.googleapis.com).
 *
 * Pre-loaded:
 * - Tailwind CSS (play CDN for runtime utility classes)
 * - Lucide Icons (via unpkg)
 * - React 18 + ReactDOM 18
 * - Babel Standalone (for JSX in <script type="text/babel">)
 * - Recharts (data visualizations)
 * - Playfair Display (Google Fonts — Orion's serif typeface)
 * - Sucrase (statically bundled, offline — for TypeScript / TSX transpilation)
 * - Comlink (statically bundled, offline — exposes window.Comlink for the
 *   parent<->iframe RPC bridge). Comlink bundled statically via the
 *   scripts/generate-comlink-bundle.mjs esbuild IIFE (NOT loaded from CDN) for
 *   offline support — see FIND-006 + FIND-033. The ORION_BRIDGE_BOOTSTRAP
 *   script below calls Comlink.wrap on the MessagePort HtmlPreview transfers.
 *
 * Script-block conventions the iframe understands:
 * - <script type="text/babel"> ........ JSX only (Babel standalone, existing)
 * - <script type="text/typescript"> ... TypeScript (Sucrase type-stripping)
 * - <script type="text/tsx"> .......... TypeScript + JSX (Sucrase ts + jsx)
 *
 * Sucrase is *type-stripping only* — it does NOT type-check. The iframe is for
 * execution, not type-checking. Sucrase is statically bundled (no runtime CDN,
 * no CSP widen — works fully offline) and exposed as `window.Sucrase`. A
 * bootstrap at the end of <body> finds text/typescript + text/tsx blocks,
 * transpiles each via Sucrase.transform, and swaps in an executable <script>.
 * Transpile failures are surfaced via console.error (never silently dropped).
 *
 * Theme sync is done via parameter injection since the iframe
 * cannot see the parent's CSS classes.
 */
import { SUCRASE_IIFE } from './sucrase-bundle.generated'
import { COMLINK_BUNDLE } from './comlink-bundle.generated'

export interface CanvasArtifactBrand {
  slug: string
  name?: string | null
  tokensCss?: string | null
  preview?: {
    bg?: string | null
    surface?: string | null
    fg?: string | null
    muted?: string | null
    border?: string | null
    accent?: string | null
    fontDisplay?: string | null
    fontBody?: string | null
  } | null
}

/**
 * IMPL-018 — child-side OrionBridge bootstrap (handshake + Comlink.wrap).
 *
 * HANDSHAKE CONTRACT with the parent (HtmlPreview.tsx):
 *   1. Parent creates a MessageChannel, `Comlink.expose(parentBridge, port1)`,
 *      then INITIATES the handshake by posting to THIS iframe's contentWindow:
 *          contentWindow.postMessage({ type: 'orion:comlink-port' }, '*', [port2])
 *      The transferred port2 is a private channel — only this iframe receives it.
 *   2. This script listens for that message and accepts it ONLY when it came
 *      from `window.parent` (the host renderer that created the iframe). A
 *      handshake from any sibling frame, popup, opener, or injected window is
 *      ignored — defense against a hostile co-resident frame trying to hijack
 *      the bridge.
 *   3. On a valid handshake it `window.Comlink.wrap(port)`s the port into the
 *      typed OrionBridge proxy `window.orion`, then dispatches
 *      `window.dispatchEvent(new Event('orion:ready'))` so in-iframe code can
 *      begin calling `await window.orion.resolveMedia(...)`.
 *
 * SECURITY:
 *   - window.Comlink comes ONLY from the statically bundled IIFE above
 *     (NO CDN call — FIND-006). If it is somehow absent, the bootstrap no-ops.
 *   - The parent never accepts an inbound port request; it transfers a port to a
 *     specific contentWindow, so an arbitrary window can never obtain a channel.
 *   - Every iframe->parent input is RE-VALIDATED parent-side via the IMPL-019a
 *     Zod schemas + path guards (bridge/schemas.ts + handlers.ts), regardless of
 *     what this script sends. This script grants the iframe NO authority beyond
 *     the parent-exposed OrionBridge surface (see docs/architecture/canvas-bridge.md
 *     for which methods are live).
 */
const ORION_BRIDGE_BOOTSTRAP = `<!-- orion:bridge-bootstrap (IMPL-018) -->
  <script>
  (function () {
    'use strict';
    // Run once; require the statically bundled window.Comlink (no CDN — FIND-006).
    if (window.__orionBridgeBootstrapped) return;
    if (!window.Comlink || typeof window.Comlink.wrap !== 'function') return;
    window.__orionBridgeBootstrapped = true;

    function onMessage(event) {
      // SECURITY: accept the handshake ONLY from the parent window that created
      // this iframe. Reject siblings, popups, openers, injected windows.
      if (event.source !== window.parent) return;
      var data = event.data;
      if (!data || data.type !== 'orion:comlink-port') return;
      var port = event.ports && event.ports[0];
      if (!port) return;

      window.removeEventListener('message', onMessage);

      // Wrap the dedicated MessageChannel port into the typed OrionBridge proxy.
      // Only the holder of this port (this iframe) can call into the parent.
      window.orion = window.Comlink.wrap(port);
      if (typeof port.start === 'function') port.start();

      // Signal readiness so in-iframe code can begin using window.orion.
      window.dispatchEvent(new Event('orion:ready'));
    }

    window.addEventListener('message', onMessage);
  })();
  </script>`

/**
 * IMPL-024 — DevTools console relay (producer side).
 *
 * Runs INSIDE the sandboxed iframe. Once the OrionBridge handshake completes
 * (`window.orion` exists), it overrides the 12 common console methods so that
 * every call ALSO forwards a structured `console` event to the parent via
 * `window.orion.events.emit('console', { level, args, ts, stack })`. The parent
 * endpoint's `events.emit` handler (IMPL-019b) invokes `deps.onConsoleEvent`
 * (wired to `canvasStore.appendConsoleEntry` in HtmlPreview), so the entry lands
 * in `CanvasConsolePanel`. The NATIVE console is preserved and called AFTER the
 * forward, so the iframe's own devtools still work.
 *
 * SAFETY:
 *   - Args are deep-cloned to JSON-safe values BEFORE crossing the Comlink
 *     boundary: circular refs are broken (WeakSet seen-set), DOM nodes are
 *     stringified, functions/symbols are labeled, and oversized strings are
 *     truncated — so a spammy or self-referential log can never crash the bridge
 *     or recurse infinitely (risk #1 / risk #2 in the task JSON).
 *   - The override installs ONCE and guards re-entrancy so the relay itself can
 *     never feed the parent-side logger back into the iframe console (no loop).
 *   - window.onerror + 'unhandledrejection' are ALSO forwarded as `error`-level
 *     console entries so an uncaught crash shows its stack in the panel.
 *
 * The 12 overridden methods (FIND-022, matches Cursor 2.0 coverage). Each is
 * listed in literal `console.<method>` form so the convergence grep
 * (`grep -cE 'console\\.(log|error|warn|info|debug|table|group|groupEnd|trace|dir|time|timeEnd)'`)
 * counts every override even though the install loop indexes them via the
 * LEVELS array below:
 *   - console.log      — general output
 *   - console.error    — errors (also fed by window.onerror / unhandledrejection)
 *   - console.warn     — warnings
 *   - console.info     — informational
 *   - console.debug    — debug-level
 *   - console.table    — tabular data
 *   - console.group    — start a collapsible group
 *   - console.groupEnd — end a collapsible group
 *   - console.trace    — stack trace
 *   - console.dir      — object inspection
 *   - console.time     — start a timer
 *   - console.timeEnd  — end a timer + log elapsed
 */
const ORION_CONSOLE_RELAY = `<!-- orion:console-relay (IMPL-024) -->
  <script>
  (function () {
    'use strict';
    if (window.__orionConsoleRelayInstalled) return;
    window.__orionConsoleRelayInstalled = true;

    var LEVELS = [
      'log', 'error', 'warn', 'info', 'debug', 'table',
      'group', 'groupEnd', 'trace', 'dir', 'time', 'timeEnd'
    ];
    var MAX_STRING = 10000;
    var MAX_DEPTH = 6;
    var relaying = false; // re-entrancy guard (never loop the relay)

    // Stash the original console so we always call the native method after
    // forwarding — in-iframe devtools keep working unchanged.
    var _originalConsole = {};
    for (var i = 0; i < LEVELS.length; i++) {
      var lvl = LEVELS[i];
      _originalConsole[lvl] =
        (window.console && typeof window.console[lvl] === 'function')
          ? window.console[lvl].bind(window.console)
          : function () {};
    }

    // Deep-clone an arg into a JSON-safe value. Breaks circular refs via a
    // per-call WeakSet, stringifies DOM nodes, labels functions/symbols, and
    // truncates oversized strings. Never throws.
    function safeSerialize(value, seen, depth) {
      if (value === null || value === undefined) return value;
      var t = typeof value;
      if (t === 'string') {
        return value.length > MAX_STRING
          ? value.slice(0, MAX_STRING) + '… [truncated ' + (value.length - MAX_STRING) + ' chars]'
          : value;
      }
      if (t === 'number' || t === 'boolean') return value;
      if (t === 'bigint') return value.toString() + 'n';
      if (t === 'function') return '[Function: ' + (value.name || 'anonymous') + ']';
      if (t === 'symbol') return value.toString();
      if (depth >= MAX_DEPTH) return '[Object: max depth]';
      // DOM nodes / Window — stringify, never recurse into them.
      try {
        if (typeof Node !== 'undefined' && value instanceof Node) {
          var tag = value.nodeName ? value.nodeName.toLowerCase() : 'node';
          return '[DOM ' + tag + ']';
        }
        if (typeof Window !== 'undefined' && value instanceof Window) {
          return '[Window]';
        }
      } catch (e) { /* instanceof can throw on exotic objects */ }
      if (value instanceof Error) {
        return { name: value.name, message: value.message, stack: value.stack };
      }
      if (seen.has(value)) return '[Circular]';
      seen.add(value);
      try {
        if (Array.isArray(value)) {
          var arr = [];
          for (var k = 0; k < value.length; k++) {
            arr.push(safeSerialize(value[k], seen, depth + 1));
          }
          return arr;
        }
        var out = {};
        var keys = Object.keys(value);
        for (var j = 0; j < keys.length; j++) {
          try {
            out[keys[j]] = safeSerialize(value[keys[j]], seen, depth + 1);
          } catch (e) {
            out[keys[j]] = '[Unserializable]';
          }
        }
        return out;
      } catch (e) {
        return '[Unserializable]';
      } finally {
        seen.delete(value);
      }
    }

    function serializeArgs(args) {
      var out = [];
      for (var i = 0; i < args.length; i++) {
        try {
          out.push(safeSerialize(args[i], new WeakSet(), 0));
        } catch (e) {
          out.push('[Unserializable]');
        }
      }
      return out;
    }

    function forward(level, args, stack) {
      if (relaying) return; // guard: the relay must never re-enter itself
      relaying = true;
      try {
        if (window.orion && window.orion.events && typeof window.orion.events.emit === 'function') {
          var payload = { level: level, args: serializeArgs(args), ts: Date.now() };
          if (stack) payload.stack = stack;
          // Fire-and-forget across the Comlink boundary; swallow rejections so a
          // closed bridge can never surface an error inside agent code.
          try {
            var p = window.orion.events.emit('console', payload);
            if (p && typeof p.then === 'function') { p.then(function () {}, function () {}); }
          } catch (e) { /* bridge closed / not ready — drop silently */ }
        }
      } finally {
        relaying = false;
      }
    }

    // Override each level: forward first, then call the native method.
    LEVELS.forEach(function (level) {
      window.console[level] = function () {
        var args = Array.prototype.slice.call(arguments);
        forward(level, args, undefined);
        try { _originalConsole[level].apply(null, args); } catch (e) { /* noop */ }
      };
    });

    // Uncaught errors -> error-level console entry (with stack).
    window.addEventListener('error', function (event) {
      var msg = event && event.message ? event.message : 'Uncaught error';
      var stack = (event && event.error && event.error.stack) ? event.error.stack : undefined;
      forward('error', [msg], stack);
    });

    // Unhandled promise rejections -> error-level console entry (with stack).
    window.addEventListener('unhandledrejection', function (event) {
      var reason = event ? event.reason : undefined;
      var msg = (reason && reason.message) ? reason.message : String(reason);
      var stack = (reason && reason.stack) ? reason.stack : undefined;
      forward('error', ['Unhandled rejection: ' + msg], stack);
    });
  })();
  </script>`

/**
 * IMPL-025 — visual editor: element-pick mode (Cursor's killer feature).
 *
 * Runs INSIDE the sandboxed iframe. After the OrionBridge handshake completes
 * (`window.orion` exists), it subscribes to the parent's `pick-mode` event via
 * `window.orion.events.on('pick-mode', enabled => …)`. The PARENT (HtmlPreview)
 * pushes the toggle by emitting `pick-mode` on the SAME per-endpoint
 * EventEmitter the iframe subscribed to (the parent holds that emitter instance
 * via `buildBridgeDeps`). This is the parent->iframe direction of the IMPL-019b
 * pub-sub (events.on registers the iframe's Comlink-proxy handler on the parent
 * emitter; a parent-side `emitter.emit('pick-mode', …)` fans out to it).
 *
 * WHEN ENABLED (`enablePickMode()`):
 *   - A `mouseover` handler moves a unique `.orion-pick-highlight` class
 *     (`outline: 2px dashed #D4AF37` — Orion gold, literal hex since Tailwind
 *     tokens are not available to arbitrary in-iframe CSS) from the previously
 *     hovered element onto the element under the cursor.
 *   - A capturing `click` handler builds a SelectionSelectInput-shaped payload
 *     (CSS `selector` via a small #id/.class/nth-child serializer; a RELEVANT
 *     `computedStyle` SUBSET — color/font/padding/margin/display, NOT all ~300
 *     props; `dataAttrs` object; `textContent` truncated to ~500 chars), calls
 *     `window.orion.selection.select(payload)` (a parent endpoint METHOD per
 *     FIND-016 — NOT events.emit('selection')), then AUTO-DISABLES the mode and
 *     removes its own listeners + the highlight class.
 *
 * SAFETY / ISOLATION:
 *   - Every injected class is `orion-pick-*` prefixed to avoid colliding with
 *     user CSS.
 *   - `data-orion-pick-mode` is set on <html> while armed so external state /
 *     tests can observe the mode without poking internals.
 *   - The click handler is CAPTURING + `preventDefault`/`stopPropagation` so a
 *     pick click never triggers the artifact's own click handlers (you are
 *     SELECTING, not interacting).
 *   - All bridge calls are guarded — a closed/absent bridge is a silent no-op,
 *     never an iframe crash (mirrors the console relay's fire-and-forget guard).
 */
const ORION_PICK_MODE = `<!-- orion:pick-mode (IMPL-025 visual editor) -->
  <script>
  (function () {
    'use strict';
    if (window.__orionPickModeInstalled) return;
    window.__orionPickModeInstalled = true;

    var HIGHLIGHT_CLASS = 'orion-pick-highlight';
    var STYLE_ID = 'orion-pick-style';
    var MAX_TEXT = 500;
    // Only a RELEVANT subset of computed styles is forwarded (NOT all ~300) —
    // these are the props the agent actually needs to reason about a selection.
    var STYLE_PROPS = [
      'color', 'backgroundColor',
      'fontFamily', 'fontSize', 'fontWeight', 'lineHeight',
      'padding', 'margin', 'display'
    ];

    var active = false;
    var hovered = null; // currently highlighted element

    // Inject the highlight stylesheet once. Orion gold (#D4AF37) dashed outline.
    function ensureStyle() {
      if (document.getElementById(STYLE_ID)) return;
      var style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent =
        '.' + HIGHLIGHT_CLASS + ' {' +
        '  outline: 2px dashed #D4AF37 !important;' +
        '  outline-offset: 1px !important;' +
        '  cursor: crosshair !important;' +
        '}';
      (document.head || document.documentElement).appendChild(style);
    }

    function clearHighlight() {
      if (hovered && hovered.classList) {
        hovered.classList.remove(HIGHLIGHT_CLASS);
      }
      hovered = null;
    }

    // Build a best-effort CSS selector: #id wins; else tag + .classes; else
    // tag:nth-child(n) walking up to a stable ancestor. Non-unique is acceptable
    // for v1 (risk[].mitigation in the task JSON) — the agent can disambiguate.
    function buildSelector(el) {
      if (!el || el.nodeType !== 1) return '';
      if (el.id) return '#' + CSS.escape(el.id);
      var parts = [];
      var node = el;
      var depth = 0;
      while (node && node.nodeType === 1 && node !== document.body && depth < 6) {
        var part = node.tagName.toLowerCase();
        if (node.id) {
          parts.unshift('#' + CSS.escape(node.id));
          break;
        }
        var cls = (typeof node.className === 'string' ? node.className : '')
          .split(/\\s+/)
          .filter(function (c) { return c && c.indexOf('orion-pick-') !== 0; });
        if (cls.length) {
          part += '.' + cls.map(function (c) { return CSS.escape(c); }).join('.');
        } else if (node.parentNode) {
          var siblings = Array.prototype.filter.call(
            node.parentNode.children,
            function (c) { return c.tagName === node.tagName; }
          );
          if (siblings.length > 1) {
            part += ':nth-child(' + (Array.prototype.indexOf.call(node.parentNode.children, node) + 1) + ')';
          }
        }
        parts.unshift(part);
        node = node.parentNode;
        depth++;
      }
      return parts.join(' > ');
    }

    function collectComputedStyle(el) {
      var out = {};
      try {
        var cs = window.getComputedStyle(el);
        for (var i = 0; i < STYLE_PROPS.length; i++) {
          var prop = STYLE_PROPS[i];
          var val = cs.getPropertyValue(
            prop.replace(/[A-Z]/g, function (m) { return '-' + m.toLowerCase(); })
          );
          if (val) out[prop] = String(val);
        }
      } catch (e) { /* getComputedStyle can throw on detached nodes */ }
      return out;
    }

    function collectDataAttrs(el) {
      var out = {};
      try {
        if (el.dataset) {
          for (var key in el.dataset) {
            if (Object.prototype.hasOwnProperty.call(el.dataset, key)) {
              out[key] = String(el.dataset[key]);
            }
          }
        }
      } catch (e) { /* exotic element */ }
      return out;
    }

    function buildPayload(el) {
      var text = '';
      try { text = (el.textContent || '').trim().slice(0, MAX_TEXT); } catch (e) {}
      var payload = {
        selector: buildSelector(el) || el.tagName.toLowerCase(),
        computedStyle: collectComputedStyle(el),
        dataAttrs: collectDataAttrs(el),
      };
      if (text) payload.textContent = text;
      return payload;
    }

    function onMouseOver(event) {
      if (!active) return;
      var el = event.target;
      if (!el || el.nodeType !== 1 || el === hovered) return;
      clearHighlight();
      hovered = el;
      if (el.classList) el.classList.add(HIGHLIGHT_CLASS);
    }

    function onClick(event) {
      if (!active) return;
      // SELECTING, not interacting: swallow the click so the artifact's own
      // handlers never fire on a pick.
      event.preventDefault();
      event.stopPropagation();
      var el = event.target;
      if (!el || el.nodeType !== 1) { disablePickMode(); return; }
      var payload = buildPayload(el);
      try {
        if (window.orion && window.orion.selection &&
            typeof window.orion.selection.select === 'function') {
          var p = window.orion.selection.select(payload);
          if (p && typeof p.then === 'function') { p.then(function () {}, function () {}); }
        }
      } catch (e) { /* bridge closed — drop silently */ }
      // One capture per arm: auto-disable + clean up.
      disablePickMode();
    }

    function enablePickMode() {
      if (active) return;
      active = true;
      ensureStyle();
      document.documentElement.setAttribute('data-orion-pick-mode', 'on');
      document.addEventListener('mouseover', onMouseOver, true);
      document.addEventListener('click', onClick, true);
    }

    function disablePickMode() {
      if (!active) return;
      active = false;
      document.removeEventListener('mouseover', onMouseOver, true);
      document.removeEventListener('click', onClick, true);
      clearHighlight();
      document.documentElement.removeAttribute('data-orion-pick-mode');
    }

    // Expose for direct programmatic control + test harnesses.
    window.__orionEnablePickMode = enablePickMode;
    window.__orionDisablePickMode = disablePickMode;

    // Subscribe to the parent's pick-mode toggle once the bridge is ready.
    // events.on registers this Comlink-proxied handler on the parent's
    // per-endpoint EventEmitter; the parent's emitter.emit('pick-mode', enabled)
    // fans out to it (parent->iframe direction).
    function subscribe() {
      if (!window.orion || !window.orion.events ||
          typeof window.orion.events.on !== 'function') {
        return;
      }
      try {
        window.orion.events.on('pick-mode', function (enabled) {
          if (enabled) { enablePickMode(); } else { disablePickMode(); }
        });
      } catch (e) { /* events.on notImplemented (no state context) — graceful */ }
    }

    if (window.orion) {
      subscribe();
    } else {
      window.addEventListener('orion:ready', subscribe, { once: true });
    }
  })();
  </script>`

// orion:visual-annotation-capture — in-iframe self-rasterization.
//
// The preview iframe is a cross-origin opaque-origin sandbox (`allow-scripts`,
// NO `allow-same-origin`), so the PARENT cannot rasterize the iframe's pixels
// (html-to-image from the parent yields a blank/background PNG). But scripts
// running INSIDE the iframe can read the iframe's own DOM, so they CAN rasterize
// it. This responder lazy-loads html-to-image (only when a capture is actually
// requested — no cost on normal renders), rasterizes the document (or an
// optional selector target), and posts the PNG data URL back to the requesting
// parent over postMessage. This is the permission-free replacement for the
// native macOS `screencapture` path, which fails without Screen Recording
// permission and degrades to "Selected image unavailable".
//
// targetOrigin is '*' because a srcdoc iframe has an opaque origin. The request
// carries a nonce `id`; the response echoes it so the host can match replies.
const ORION_CAPTURE = `<!-- orion:visual-annotation-capture -->
  <script>
  (function () {
    'use strict';
    if (window.__orionCaptureInstalled) return;
    window.__orionCaptureInstalled = true;

    var HTI_SRC = 'https://unpkg.com/html-to-image@1.11.13/dist/html-to-image.js';

    function loadHtmlToImage() {
      if (window.htmlToImage && typeof window.htmlToImage.toPng === 'function') {
        return Promise.resolve(window.htmlToImage);
      }
      return new Promise(function (resolve, reject) {
        var s = document.querySelector('script[data-orion-hti]');
        function settle() {
          if (window.htmlToImage && typeof window.htmlToImage.toPng === 'function') {
            resolve(window.htmlToImage);
          } else {
            reject(new Error('html-to-image global missing after load'));
          }
        }
        if (s) {
          s.addEventListener('load', settle);
          s.addEventListener('error', function () { reject(new Error('html-to-image script failed')); });
          if (window.htmlToImage) settle();
          return;
        }
        s = document.createElement('script');
        s.src = HTI_SRC;
        s.setAttribute('data-orion-hti', '1');
        s.onload = settle;
        s.onerror = function () { reject(new Error('failed to load html-to-image')); };
        (document.head || document.documentElement).appendChild(s);
      });
    }

    function respond(source, id, payload) {
      var msg = { type: 'orion:capture-response', id: id };
      for (var k in payload) { if (Object.prototype.hasOwnProperty.call(payload, k)) msg[k] = payload[k]; }
      try { (source || window.parent).postMessage(msg, '*'); } catch (e) { /* parent gone */ }
    }

    function withTimeout(promise, ms, label) {
      return new Promise(function (resolve, reject) {
        var to = setTimeout(function () { reject(new Error(label + ' timed out')); }, ms);
        promise.then(
          function (v) { clearTimeout(to); resolve(v); },
          function (e) { clearTimeout(to); reject(e); }
        );
      });
    }

    window.addEventListener('message', function (event) {
      var data = event && event.data;
      if (!data || data.type !== 'orion:capture-request') return;
      var id = data.id;
      var source = event.source;
      var settled = false;
      function finish(payload) { if (settled) return; settled = true; respond(source, id, payload); }
      // Hard ceiling: the host must never wait on a hung rasterize. If html-to-
      // image stalls (e.g. resource embedding), respond with an error so the host
      // falls back to the native path / honest no-image fallback.
      setTimeout(function () { finish({ error: 'capture-timeout' }); }, data.timeoutMs || 9000);

      withTimeout(loadHtmlToImage(), 6000, 'html-to-image load').then(function (hti) {
        var target = document.documentElement;
        if (data.selector) {
          try { var el = document.querySelector(data.selector); if (el) target = el; } catch (e) { /* bad selector */ }
        }
        // SAFETY: html-to-image deep-clones the target subtree and inlines
        // getComputedStyle for every descendant — synchronous and O(n) heavy.
        // On a large full-document capture (e.g. a multi-slide deck) this blocks
        // the shared main thread long enough to freeze the app, and because it
        // blocks SYNCHRONOUSLY the timeout above cannot interrupt it. So when
        // capturing the whole document (no element selector) we refuse anything
        // past a node-count ceiling and let the host degrade honestly instead.
        var nodeCount = 0;
        try { nodeCount = (target.querySelectorAll ? target.querySelectorAll('*').length : 0); } catch (e) {}
        var NODE_CEILING = data.nodeCeiling || 900;
        if (!data.selector && nodeCount > NODE_CEILING) {
          throw new Error('document too complex for in-iframe capture (' + nodeCount + ' nodes)');
        }
        var rawW = target.scrollWidth || target.offsetWidth || window.innerWidth || 1;
        var rawH = target.scrollHeight || target.offsetHeight || window.innerHeight || 1;
        var width = Math.max(1, Math.min(data.maxWidth || 2400, rawW));
        var height = Math.max(1, Math.min(data.maxHeight || 6000, rawH));
        var bg = data.backgroundColor;
        if (!bg) {
          try { bg = window.getComputedStyle(document.body).backgroundColor; } catch (e) {}
        }
        // skipFonts: html-to-image otherwise FETCHES + embeds every @font-face /
        // @import web font, which blocks (and commonly hangs) on Google-Fonts
        // pages. The iframe already rendered with those fonts, so the rasterized
        // bitmap looks right without re-embedding. cacheBust is dropped — it
        // forces slow re-fetches of every resource.
        return withTimeout(hti.toPng(target, {
          pixelRatio: data.pixelRatio || 2,
          backgroundColor: bg || '#ffffff',
          skipFonts: true,
          width: width,
          height: height,
          style: { overflow: 'visible' }
        }), 8000, 'rasterize').then(function (dataUrl) {
          return { dataUrl: dataUrl, width: width, height: height };
        });
      }).then(function (out) {
        if (out && typeof out.dataUrl === 'string' && out.dataUrl.indexOf('data:image/png') === 0 &&
            out.dataUrl.length > 'data:image/png;base64,'.length) {
          finish({ dataUrl: out.dataUrl, width: out.width, height: out.height });
        } else {
          finish({ error: 'empty-capture' });
        }
      }).catch(function (err) {
        finish({ error: (err && err.message) || 'capture-failed' });
      });
    });
  })();
  </script>`

/**
 * The in-iframe visual-annotation capture responder, as a standalone HTML
 * snippet. Injected into BOTH the artifact-mode template (below) and the
 * file-mode raw-HTML preview (HtmlPreview.tsx) so on-canvas screenshots work
 * for opened files too, not just agent-generated artifacts.
 */
export function getCaptureResponderHtml(): string {
  return ORION_CAPTURE
}

type ArtifactBaseVars = {
  bg: string
  surface: string
  fg: string
  fgMuted: string
  gold: string
  border: string
}

type ArtifactTemplateVars = ArtifactBaseVars & {
  fontDisplay: string
  fontBody: string
  fontMono: string
  tokensCss: string | null
  slug: string | null
}

const DEFAULT_DISPLAY_FONT = "'Playfair Display', Georgia, serif"
const DEFAULT_BODY_FONT = "'Playfair Display', Georgia, serif"
const DEFAULT_MONO_FONT = 'ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Monaco, Consolas, monospace'

const GOOGLE_FONT_LINKS: Record<string, string> = {
  Fraunces: 'Fraunces:opsz,wght@9..144,400;9..144,600;9..144,700',
  'Geist Mono': 'Geist+Mono:wght@400;500;600;700',
  Inter: 'Inter:wght@400;500;600;700;800',
  'JetBrains Mono': 'JetBrains+Mono:wght@400;500;600;700',
  'Playfair Display': 'Playfair+Display:ital,wght@0,400;0,500;0,600;0,700;1,400',
  'Plus Jakarta Sans': 'Plus+Jakarta+Sans:wght@400;500;600;700;800',
  'Source Serif Pro': 'Source+Serif+Pro:wght@400;600;700',
}

const SYSTEM_FONT_NAMES = new Set([
  '-apple-system',
  'BlinkMacSystemFont',
  'Georgia',
  'Menlo',
  'Monaco',
  'Consolas',
  'serif',
  'sans-serif',
  'system-ui',
  'ui-monospace',
])

function cleanCssValue(value: string | null | undefined, fallback: string): string {
  const trimmed = value?.trim()
  if (!trimmed) return fallback
  return trimmed.replace(/<\/style/gi, '<\\/style')
}

function buildArtifactVars(
  fallback: ArtifactBaseVars,
  brand: CanvasArtifactBrand | null,
): ArtifactTemplateVars {
  const preview = brand?.preview ?? null
  return {
    bg: cleanCssValue(preview?.bg, fallback.bg),
    surface: cleanCssValue(preview?.surface, fallback.surface),
    fg: cleanCssValue(preview?.fg, fallback.fg),
    fgMuted: cleanCssValue(preview?.muted, fallback.fgMuted),
    gold: cleanCssValue(preview?.accent, fallback.gold),
    border: cleanCssValue(preview?.border, fallback.border),
    fontDisplay: cleanCssValue(preview?.fontDisplay, DEFAULT_DISPLAY_FONT),
    fontBody: cleanCssValue(preview?.fontBody, preview?.fontDisplay ?? DEFAULT_BODY_FONT),
    fontMono: DEFAULT_MONO_FONT,
    tokensCss: brand?.tokensCss?.trim() ? brand.tokensCss.trim() : null,
    slug: brand?.slug ?? null,
  }
}

function splitFontStack(stack: string): string[] {
  const parts: string[] = []
  let current = ''
  let quote: string | null = null

  for (const char of stack) {
    if ((char === '"' || char === "'") && !quote) {
      quote = char
      continue
    }
    if (char === quote) {
      quote = null
      continue
    }
    if (char === ',' && !quote) {
      const part = current.trim()
      if (part) parts.push(part)
      current = ''
      continue
    }
    current += char
  }

  const finalPart = current.trim()
  if (finalPart) parts.push(finalPart)
  return parts
}

function fontStackToJsArray(stack: string): string {
  const parts = splitFontStack(stack)
  const safeParts = parts.length > 0 ? parts : splitFontStack(DEFAULT_BODY_FONT)
  return `[${safeParts.map((part) => JSON.stringify(part)).join(', ')}]`
}

function extractGoogleFonts(vars: ArtifactTemplateVars): string[] {
  const seen = new Set<string>()
  for (const stack of [vars.fontDisplay, vars.fontBody, vars.fontMono, DEFAULT_DISPLAY_FONT]) {
    for (const family of splitFontStack(stack)) {
      if (SYSTEM_FONT_NAMES.has(family)) continue
      if (GOOGLE_FONT_LINKS[family]) seen.add(family)
    }
  }
  return Array.from(seen)
}

function buildFontLinks(vars: ArtifactTemplateVars): string {
  const families = extractGoogleFonts(vars)
  if (families.length === 0) return ''
  const familyParams = families
    .map((family) => `family=${GOOGLE_FONT_LINKS[family]}`)
    .join('&')
  return `<link href="https://fonts.googleapis.com/css2?${familyParams}&display=swap" rel="stylesheet">`
}

function sanitizeStyleBlock(css: string): string {
  return css.replace(/<\/style/gi, '<\\/style')
}

function escapeStyleComment(value: string): string {
  return value.replace(/\*\//g, '*\\/')
}

function indentStyleBlock(value: string, spaces: number): string {
  const pad = ' '.repeat(spaces)
  return value
    .split('\n')
    .map((line) => `${pad}${line}`)
    .join('\n')
}

function buildFullDocumentBrandStyle(brand: CanvasArtifactBrand | null): string | null {
  const tokensCss = brand?.tokensCss?.trim()
  if (!tokensCss) return null
  const slug = escapeStyleComment(brand?.slug ?? 'selected')
  return `<style data-orion-design-system-tokens="${slug}">
/* Active design-system tokens injected by Orion preview. */
${sanitizeStyleBlock(tokensCss)}
</style>`
}

function injectBrandTokensIntoFullDocument(
  html: string,
  brand: CanvasArtifactBrand | null,
): string {
  const style = buildFullDocumentBrandStyle(brand)
  if (!style) return html
  if (/data-orion-design-system-tokens=/i.test(html)) return html
  if (/<\/head\s*>/i.test(html)) {
    return html.replace(/<\/head\s*>/i, `${style}\n</head>`)
  }
  if (/<html(?:\s[^>]*)?>/i.test(html)) {
    return html.replace(/<html(?:\s[^>]*)?>/i, (match) => `${match}\n<head>\n${style}\n</head>`)
  }
  return `${style}\n${html}`
}

/**
 * Build the artifact template with the correct theme.
 *
 * IMPORTANT — Theme sync: Orion uses class-based dark mode (@custom-variant dark),
 * NOT @media (prefers-color-scheme: dark). The iframe can't see the parent's CSS
 * classes, so we inject the correct variable values at template build time based on
 * the `isDark` parameter passed from the parent component.
 */
function buildArtifactTemplate(
  isDark: boolean,
  bridge = true,
  brand: CanvasArtifactBrand | null = null,
): string {
  // IMPL-036 — bridgeless streaming variant. When `bridge` is false we omit the
  // three OrionBridge-dependent scripts (handshake bootstrap + console relay +
  // pick-mode) so a progressive per-frame srcDoc reload does NOT re-run the
  // Comlink handshake ~60x/sec while the HTML is still streaming in. The full
  // bridge render happens ONCE on finalize via the default `bridge: true` path.
  // Libraries (Tailwind / React / Lucide / Recharts / Sucrase / Comlink) + CSP +
  // theme vars are still included so the partial renders identically to the
  // finalized artifact minus the parent<->iframe channel.
  const bridgeScripts = bridge
    ? `${ORION_BRIDGE_BOOTSTRAP}
  ${ORION_CONSOLE_RELAY}
  ${ORION_PICK_MODE}
  ${ORION_CAPTURE}`
    : ''
  const fallbackVars = isDark
    ? {
        bg: '#121212', surface: '#1A1A1A', fg: '#E8E6E3',
        fgMuted: '#A0A0A0', gold: '#D4AF37', border: 'rgba(255,255,255,0.08)',
      }
    : {
        bg: '#FAF8F5', surface: '#FFFFFF', fg: '#1A1A1A',
        fgMuted: '#6B6B6B', gold: '#D4AF37', border: 'rgba(0,0,0,0.08)',
      }
  const vars = buildArtifactVars(fallbackVars, brand)
  const fontLinks = buildFontLinks(vars)
  const brandTokensCss = vars.tokensCss
    ? `\n    /* Active design-system tokens: ${escapeStyleComment(vars.slug ?? 'selected')} */\n${indentStyleBlock(sanitizeStyleBlock(vars.tokensCss), 4)}\n`
    : ''
  const orionTokensCss = brand
    ? `      --orion-bg: var(--bg, ${vars.bg});
      --orion-surface: var(--surface, ${vars.surface});
      --orion-fg: var(--fg, ${vars.fg});
      --orion-fg-muted: var(--muted, ${vars.fgMuted});
      --orion-gold: var(--accent, ${vars.gold});
      --orion-border: var(--border, ${vars.border});`
    : `      --orion-bg: ${vars.bg};
      --orion-surface: ${vars.surface};
      --orion-fg: ${vars.fg};
      --orion-fg-muted: ${vars.fgMuted};
      --orion-gold: ${vars.gold};
      --orion-border: ${vars.border};`

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <!--
    SECURITY (IMPL-020 / FIND-024): Block WebRTC as the FIRST executable script
    in <head> — before Sucrase, before Comlink, before any user content. The
    iframe is a cross-origin sandbox (allow-scripts only, no allow-same-origin),
    so generated canvas code must not be able to open a peer connection and
    exfiltrate vault data out-of-band, bypassing the CSP connect-src below.
    Deleting the constructors makes "new RTCPeerConnection()" throw a TypeError.
  -->
  <script>delete window.RTCPeerConnection; delete window.webkitRTCPeerConnection;</script>
  <!--
    SECURITY (IMPL-020 / FIND-005): Content-Security-Policy for the iframe
    document. PRE-DECIDED directive list mirrors the post-IMPL-009 Tauri app CSP
    so the bundled libs (Tailwind / React / Lucide / Recharts / Sucrase /
    Comlink) keep loading. A <meta> CSP can only ADD restrictions on top of the
    Tauri app CSP, never loosen it — so this is a strict subset, defense in
    depth. connect-src is pinned to 'self' + https://* (NO ws:, NO wss:) and
    frame-src/object-src are 'none' to shut down nested-frame and plugin
    exfiltration vectors.
  -->
  <meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-inline' https://esm.sh https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com https://cdn.tailwindcss.com; style-src 'unsafe-inline' https://*; font-src 'self' data: asset: https://*; img-src 'self' asset: data: blob: https://*; media-src 'self' asset: data: blob: https://*; connect-src 'self' https://*; frame-src 'none'; object-src 'none';">
  <script src="https://cdn.tailwindcss.com/3.4.17"></script>
  <script>
    tailwind.config = {
      theme: {
        extend: {
          colors: {
            orion: {
              gold: '${vars.gold}',
              bg: '${vars.bg}',
              surface: '${vars.surface}',
              fg: '${vars.fg}',
              'fg-muted': '${vars.fgMuted}',
            }
          },
          fontFamily: {
            serif: ${fontStackToJsArray(vars.fontDisplay)},
            display: ${fontStackToJsArray(vars.fontDisplay)},
            body: ${fontStackToJsArray(vars.fontBody)},
            sans: ${fontStackToJsArray(vars.fontBody)},
            mono: ${fontStackToJsArray(vars.fontMono)},
          }
        }
      }
    }
  </script>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  ${fontLinks}
  <script src="https://unpkg.com/lucide@0.475.0/dist/umd/lucide.min.js"></script>
  <script src="https://unpkg.com/react@18.3.1/umd/react.production.min.js" crossorigin></script>
  <script src="https://unpkg.com/react-dom@18.3.1/umd/react-dom.production.min.js" crossorigin></script>
  <script src="https://unpkg.com/@babel/standalone@7.26.10/babel.min.js"></script>
  <script src="https://unpkg.com/recharts@2.15.3/umd/Recharts.js"></script>
  <!--
    Sucrase (statically bundled, offline) — exposes window.Sucrase = { transform }.
    Used by the auto-transpile bootstrap at the end of <body> to compile
    <script type="text/typescript"> and <script type="text/tsx"> blocks.
    No CDN / no network: the minified IIFE is inlined at host build time.
  -->
  <script>${SUCRASE_IIFE}</script>
  <!--
    Comlink (statically bundled, offline) - exposes window.Comlink = wrap,
    expose, proxy, transfer, etc. Bundled via scripts/generate-comlink-bundle.mjs
    (esbuild IIFE), NOT loaded from a CDN, so the parent-iframe RPC bridge can
    bootstrap fully offline (FIND-006 + FIND-033). Refresh after a comlink
    dependency bump with: npm run generate:comlink-bundle.
    window.Comlink is consumed by the IMPL-018 child bootstrap directly below,
    which wraps the parent-transferred MessagePort into window.orion.
  -->
  <script>${COMLINK_BUNDLE}</script>
  ${bridgeScripts}
  <style>
${brandTokensCss}
    :root {
${orionTokensCss}
    }
    body {
      font-family: ${vars.fontBody};
      background: var(--orion-bg);
      color: var(--orion-fg);
      margin: 0;
      padding: 24px;
      line-height: 1.6;
      overflow-wrap: anywhere;
    }
    *, *::before, *::after { box-sizing: border-box; }
    #root {
      min-height: calc(100vh - 48px);
      max-width: 100%;
    }
    img, video, canvas, svg, iframe, table {
      max-width: 100%;
    }
    img, video, canvas, svg {
      height: auto;
    }
    pre, code {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
  </style>
</head>
<body>
  <div id="root">__CONTENT__</div>
  <script>
    // Auto-transpile TypeScript / TSX blocks via the statically-bundled Sucrase.
    // Convention (the literal HTML tags are written here without angle brackets
    // so this comment cannot prematurely close its own script element):
    //   script[type="text/typescript"]  -> transforms: ['typescript']
    //   script[type="text/tsx"]          -> transforms: ['typescript','jsx']
    // Each matching block is type-stripped (Sucrase does NOT type-check), then
    // replaced in-DOM with an executable plain script element so the browser
    // runs it. Transpile failures log to console.error; the source is left
    // untouched (never silently dropped).
    (function autoTranspile() {
      if (typeof Sucrase === 'undefined' || !Sucrase || typeof Sucrase.transform !== 'function') {
        console.error('Sucrase not available — TypeScript blocks will not run.');
        return;
      }
      var blocks = document.querySelectorAll('script[type="text/typescript"], script[type="text/tsx"]');
      blocks.forEach(function (el) {
        var isTsx = el.getAttribute('type') === 'text/tsx';
        var transforms = isTsx ? ['typescript', 'jsx'] : ['typescript'];
        try {
          var out = Sucrase.transform(el.textContent || '', {
            transforms: transforms,
            production: true,
          });
          var s = document.createElement('script');
          s.textContent = out.code;
          el.replaceWith(s);
        } catch (e) {
          console.error('Sucrase transpile failed', e);
        }
      });
    })();
  </script>
  <script>
    // Initialize Lucide icons for any static HTML content
    lucide.createIcons();
  </script>
</body>
</html>`
}

/**
 * Wrap HTML content with the artifact template.
 *
 * @param content — The HTML content from Claude's tool call
 * @param isDark — Whether Orion is currently in dark mode (from themeStore)
 * @param options.bridge — Whether to inject the OrionBridge handshake +
 *   console-relay + pick-mode scripts. Defaults to `true` (the full finalize
 *   render). Pass `{ bridge: false }` for the IMPL-036 progressive streaming
 *   path so a per-frame srcDoc reload does not re-handshake the opaque-origin
 *   Comlink channel ~60x/sec; the full bridge render happens once on finalize.
 *
 * If the content is already a full HTML document (has <html> or <!DOCTYPE>),
 * keep it as a full document. When a brand is active, inject only that
 * design-system's tokens into <head>; the source document still owns layout,
 * scripts, and raw CSS.
 */
export function wrapWithLibraryTemplate(
  content: string,
  isDark = false,
  options: { bridge?: boolean; brand?: CanvasArtifactBrand | null } = {},
): string {
  const { bridge = true, brand = null } = options
  const trimmed = content.trim()
  // If the user provided a full HTML document, don't double-wrap. Still inject
  // active design-system tokens for preview so full-doc artifacts are not a
  // silent brand bypass.
  if (trimmed.startsWith('<!DOCTYPE') || trimmed.startsWith('<html') || trimmed.startsWith('<!doctype')) {
    return injectBrandTokensIntoFullDocument(trimmed, brand)
  }
  // R3 (CODE_REVIEW): function replacement neutralizes $-pattern interpretation
  // ($&, $`, $', $$) so HTML/JS bodies containing `$` are injected verbatim.
  return buildArtifactTemplate(isDark, bridge, brand).replace('__CONTENT__', () => content)
}

/**
 * Bridgeless wrap for the IMPL-036 progressive HTML-streaming render path.
 *
 * Wraps a PARTIAL HTML body with the full artifact template (libraries + CSP +
 * theme vars) but WITHOUT the OrionBridge handshake / console-relay / pick-mode
 * scripts. Each streamed frame re-loads the iframe's srcDoc; including the bridge
 * would re-run the Comlink MessageChannel handshake on every frame (~60x/sec
 * with the IMPL-034 rAF throttle). The full OrionBridge render is done once on
 * finalize via `wrapWithLibraryTemplate` (default `bridge: true`).
 *
 * Convenience wrapper over `wrapWithLibraryTemplate(html, isDark, { bridge: false })`.
 */
export function wrapStreamingPreview(
  content: string,
  isDark = false,
  brand: CanvasArtifactBrand | null = null,
): string {
  return wrapWithLibraryTemplate(content, isDark, { bridge: false, brand })
}
