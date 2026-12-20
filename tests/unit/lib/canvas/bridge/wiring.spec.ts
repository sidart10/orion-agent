/**
 * OrionBridge wiring tests (IMPL-018 — P7b)
 *
 * Validates the LIVE parent<->iframe Comlink wiring:
 *   1. createParentEndpoint(deps) exposed over a MessageChannel port can be
 *      Comlink.wrap()'d on the other end and called end-to-end (the roundtrip
 *      the child bootstrap performs via window.Comlink.wrap).
 *   2. The read-only resolveMedia handler returns a real asset URL over the
 *      live channel (proves the wiring carries IMPL-019a handlers, not stubs).
 *   3. The still-stubbed write/state/tools.invoke methods return the
 *      `notImplemented` BridgeError over the live channel (proves this task did
 *      NOT implement them — that is IMPL-019b/c).
 *   4. The html-artifact-template child bootstrap (a) uses window.Comlink (NOT a
 *      CDN), (b) accepts the handshake ONLY from window.parent, and (c) sets up
 *      window.orion + dispatches orion:ready after a valid handshake — while
 *      REJECTING a handshake from a non-parent (unauthorized) window.
 *   5. Endpoint teardown: closing the parent port severs the channel.
 *
 * SECURITY (sdk-sandbox-and-permissions.md): the child bootstrap validates the
 * postMessage source (`event.source === window.parent`) so a sibling/popup/
 * injected window cannot hijack the bridge. Parent-side, every input is still
 * re-validated by the IMPL-019a Zod schemas + path guards.
 *
 * Environment: vitest runs this file under the `jsdom` environment, so `window`,
 * `MessageChannel`, and `MessageEvent` are globals (no `jsdom` package import
 * needed). At the jsdom top level, `window.parent === window`, which lets us
 * exercise the parent-source-validation guard directly.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as Comlink from "comlink";
import { createParentEndpoint } from "@/lib/canvas/bridge";
import type {
  OrionBridge,
  OrionBridgeTools,
  OrionBridgeState,
  OrionBridgeEvents,
  OrionBridgeSelection,
  ReadOnlyHandlerDeps,
} from "@/lib/canvas/bridge";
import { wrapWithLibraryTemplate } from "@/lib/canvas/html-artifact-template";

// A vault root for resolveMedia byte-identity. resolveMedia resolves a
// vault-relative media path under <vaultRoot>/Resources/media.
const VAULT_ROOT = "/Users/test/Orion/vaults/uid123";

function readOnlyDeps(): ReadOnlyHandlerDeps {
  return {
    vaultRoot: VAULT_ROOT,
    // No per-directory enumeration IPC in this context — empty list (no fabrication).
    listMedia: async () => [],
  };
}

describe("OrionBridge wiring (IMPL-018)", () => {
  describe("Comlink expose/wrap roundtrip over a MessageChannel", () => {
    let channel: MessageChannel;
    let proxy: Comlink.Remote<OrionBridge>;

    beforeEach(() => {
      channel = new MessageChannel();
      // Parent serves the live bridge on port1 (what HtmlPreview.tsx does).
      Comlink.expose(createParentEndpoint(readOnlyDeps()), channel.port1);
      // Child wraps port2 into the typed proxy (what the template bootstrap does
      // via window.Comlink.wrap(port)).
      proxy = Comlink.wrap<OrionBridge>(channel.port2);
    });

    afterEach(() => {
      channel.port1.close();
      channel.port2.close();
    });

    it("resolveMedia round-trips a real asset URL over the live channel", async () => {
      // Proves the endpoint exposes the IMPL-019a read-only handler (not a stub)
      // AND that the Comlink channel carries the call+result both ways.
      const result = await proxy.resolveMedia({ path: "images/logo.png" });
      expect(result.ok).toBe(true);
      if (result.ok) {
        // Byte-identical to buildAssetUrl(<vaultRoot>/Resources/media/images/logo.png)
        expect(result.assetUrl).toBe(
          "http://asset.localhost/" +
            encodeURIComponent(
              `${VAULT_ROOT}/Resources/media/images/logo.png`,
            ),
        );
      }
    });

    it("resolveMedia rejects a traversal path over the live channel (Zod gate intact)", async () => {
      // The parent-side Zod schema + path guard still run for inputs arriving
      // across the live bridge — wiring does not bypass validation.
      const result = await proxy.resolveMedia({ path: "../../etc/passwd" });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("invalidInput");
    });

    it("tools.invoke still returns notImplemented over the live channel", async () => {
      // Comlink Remote types a nested namespace as a chained sub-proxy; cast to
      // the namespace's Remote form so the proxy chain is type-honest.
      const tools = proxy.tools as unknown as Comlink.Remote<OrionBridgeTools>;
      const result = await tools.invoke({ name: "mcp__canvas__canvas", args: {} });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("notImplemented");
    });

    it("state.save + state.load still return notImplemented over the live channel", async () => {
      const state = proxy.state as unknown as Comlink.Remote<OrionBridgeState>;
      const saved = await state.save({ key: "draft", value: { a: 1 } });
      expect(saved.ok).toBe(false);
      if (!saved.ok) expect(saved.error.code).toBe("notImplemented");

      const loaded = await state.load({ key: "draft" });
      expect(loaded.ok).toBe(false);
      if (!loaded.ok) expect(loaded.error.code).toBe("notImplemented");
    });

    it("events.emit + selection.select still return notImplemented over the live channel", async () => {
      const events = proxy.events as unknown as Comlink.Remote<OrionBridgeEvents>;
      const emitted = await events.emit({ name: "formSubmit", payload: {} });
      expect(emitted.ok).toBe(false);
      if (!emitted.ok) expect(emitted.error.code).toBe("notImplemented");

      const selection =
        proxy.selection as unknown as Comlink.Remote<OrionBridgeSelection>;
      const selected = await selection.select({ selector: "#root > p" });
      expect(selected.ok).toBe(false);
      if (!selected.ok) expect(selected.error.code).toBe("notImplemented");
    });
  });

  describe("endpoint teardown", () => {
    it("closing the parent port severs the channel (no resolution after close)", async () => {
      const channel = new MessageChannel();
      Comlink.expose(createParentEndpoint(readOnlyDeps()), channel.port1);
      const proxy = Comlink.wrap<OrionBridge>(channel.port2);

      // Works before teardown.
      const before = await proxy.resolveMedia({ path: "images/a.png" });
      expect(before.ok).toBe(true);

      // Teardown — closing port1 is what teardownBridge() does on unmount.
      channel.port1.close();
      channel.port2.close();

      // After close, a call never resolves. Race it against a short timeout.
      const after = await Promise.race([
        proxy.resolveMedia({ path: "images/b.png" }).then(() => "resolved"),
        new Promise<string>((r) => setTimeout(() => r("timeout"), 150)),
      ]);
      expect(after).toBe("timeout");
    });
  });

  describe("html-artifact-template child bootstrap", () => {
    // Restore the global window's pristine bridge state between bootstrap tests.
    afterEach(() => {
      delete (window as unknown as { __orionBridgeBootstrapped?: boolean })
        .__orionBridgeBootstrapped;
      delete (window as unknown as { orion?: unknown }).orion;
      delete (window as unknown as { Comlink?: unknown }).Comlink;
    });

    it("injects the IMPL-018 bootstrap that uses window.Comlink, NOT a CDN", () => {
      const doc = wrapWithLibraryTemplate("<p>hello</p>", false);
      // Uses the statically bundled window.Comlink + sets window.orion.
      expect(doc).toContain("window.Comlink.wrap");
      expect(doc).toContain("window.orion");
      // Dispatches the ready signal.
      expect(doc).toContain("orion:ready");
      // Validates the handshake source.
      expect(doc).toContain("window.parent");
      // FIND-006: NO esm.sh / CDN comlink import.
      expect(doc).not.toMatch(/esm\.sh\/comlink/);
      expect(doc).not.toMatch(/unpkg\.com\/comlink/);
      expect(doc).not.toMatch(/cdn\.jsdelivr\.net\/npm\/comlink/);
    });

    it("a valid handshake from window.parent wires window.orion + fires orion:ready", async () => {
      // vitest jsdom env: window.parent === window at the top level, so `window`
      // acts as both the iframe AND its parent for the handshake.
      installComlinkOnWindow();
      runBootstrapOnWindow();

      let ready = false;
      const onReady = () => {
        ready = true;
      };
      window.addEventListener("orion:ready", onReady);

      // Parent side: expose a bridge on port1, transfer port2 in the handshake.
      const channel = new MessageChannel();
      Comlink.expose(createParentEndpoint(readOnlyDeps()), channel.port1);

      // Deliver the handshake as if posted by window.parent (source === parent).
      dispatchHandshake(window.parent, channel.port2);

      await flush();
      window.removeEventListener("orion:ready", onReady);

      expect(ready).toBe(true);
      expect((window as unknown as { orion?: unknown }).orion).toBeDefined();

      channel.port1.close();
      channel.port2.close();
    });

    it("rejects a handshake from a NON-parent (unauthorized) window", async () => {
      installComlinkOnWindow();
      runBootstrapOnWindow();

      let ready = false;
      const onReady = () => {
        ready = true;
      };
      window.addEventListener("orion:ready", onReady);

      const channel = new MessageChannel();

      // Hostile source: an object that is NOT window.parent.
      const hostileSource = {} as Window;
      dispatchHandshake(hostileSource, channel.port2);

      await flush();
      window.removeEventListener("orion:ready", onReady);

      // The bootstrap must IGNORE the handshake: no window.orion, no ready event.
      expect(ready).toBe(false);
      expect((window as unknown as { orion?: unknown }).orion).toBeUndefined();

      channel.port1.close();
      channel.port2.close();
    });
  });
});

// ── Test helpers ────────────────────────────────────────────────────────────

/**
 * Install the npm Comlink as window.Comlink — stands in for the statically
 * bundled IIFE (which assigns globalThis.Comlink) so the bootstrap can run in
 * the jsdom env.
 */
function installComlinkOnWindow(): void {
  (window as unknown as { Comlink: typeof Comlink }).Comlink = Comlink;
}

/**
 * Extract the IMPL-018 child bootstrap <script> body from the full template and
 * execute it inside the global window scope (mirrors how the iframe runs it).
 */
function runBootstrapOnWindow(): void {
  const template = wrapWithLibraryTemplate("<p>x</p>", false);
  const marker = "orion:bridge-bootstrap";
  const markerIdx = template.indexOf(marker);
  expect(markerIdx).toBeGreaterThan(-1);
  const scriptOpen = template.indexOf("<script>", markerIdx);
  const scriptClose = template.indexOf("</script>", scriptOpen);
  expect(scriptOpen).toBeGreaterThan(-1);
  expect(scriptClose).toBeGreaterThan(scriptOpen);
  const body = template.slice(scriptOpen + "<script>".length, scriptClose);
  const fn = new Function(body);
  fn.call(window);
}

/**
 * Dispatch the bridge handshake MessageEvent into the global window, controlling
 * event.source (to exercise the source-validation guard) and transferring a port.
 */
function dispatchHandshake(source: Window | null, port: MessagePort): void {
  const event = new MessageEvent("message", {
    data: { type: "orion:comlink-port" },
    source,
    ports: [port],
  });
  window.dispatchEvent(event);
}

/** Yield to the microtask + macrotask queue so listeners + Comlink settle. */
function flush(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}
