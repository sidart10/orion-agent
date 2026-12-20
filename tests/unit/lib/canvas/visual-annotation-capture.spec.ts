import { describe, expect, it, vi } from "vitest";
import {
  captureVisualAnnotationElementPng,
  isUsablePngDataUrl,
} from "@/lib/canvas/visual-annotation-capture";

const ONE_PX_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

function makeElement(width = 320, height = 180) {
  const element = document.createElement("div");
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: width,
    bottom: height,
    width,
    height,
    toJSON: () => ({}),
  });
  return element;
}

type IframeResponse = {
  dataUrl?: string;
  error?: string;
  width?: number;
  height?: number;
};

/**
 * Build an element wrapping an iframe whose `contentWindow.postMessage` answers
 * the `orion:capture-request`/`-response` protocol used by the permission-free
 * in-iframe capture path. `responder` returns the response payload to echo back
 * (with the matching request id), or `null` to never respond (timeout).
 */
function makeElementWithIframe(
  responder: (request: { id: string }) => IframeResponse | null,
  size: { width: number; height: number } = { width: 600, height: 400 },
) {
  const element = makeElement(size.width, size.height);
  const iframe = document.createElement("iframe");
  const fakeWindow = {
    postMessage(message: { id: string }) {
      const res = responder(message);
      if (!res) return; // no response → caller times out
      setTimeout(() => {
        window.dispatchEvent(
          new MessageEvent("message", {
            data: { type: "orion:capture-response", id: message.id, ...res },
          }),
        );
      }, 0);
    },
  };
  Object.defineProperty(iframe, "contentWindow", {
    value: fakeWindow,
    configurable: true,
  });
  vi.spyOn(iframe, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: size.width,
    bottom: size.height,
    width: size.width,
    height: size.height,
    toJSON: () => ({}),
  });
  element.appendChild(iframe);
  return { element, iframe };
}

describe("visual annotation element screenshot capture", () => {
  it("captures the visible screen region before falling back to DOM serialization", async () => {
    const element = makeElement();
    const invokeCommand = vi
      .fn()
      .mockResolvedValueOnce({
        path: "/tmp/orion-screenshot-screen.png",
        width: 640,
        height: 360,
        sizeBytes: 4096,
      })
      .mockResolvedValueOnce(ONE_PX_PNG);
    const screenRegionProvider = vi.fn().mockResolvedValue({
      x: 20,
      y: 30,
      width: 640,
      height: 360,
      cssWidth: 320,
      cssHeight: 180,
    });

    const screenshot = await captureVisualAnnotationElementPng(element, {
      now: () => new Date("2026-06-20T12:00:00.000Z"),
      invokeCommand,
      screenRegionProvider,
    });

    expect(screenRegionProvider).toHaveBeenCalledWith(element);
    expect(invokeCommand).toHaveBeenNthCalledWith(1, "canvas_capture_screen_region", {
      x: 20,
      y: 30,
      width: 640,
      height: 360,
    });
    expect(invokeCommand).toHaveBeenNthCalledWith(2, "read_file_base64", {
      path: "/tmp/orion-screenshot-screen.png",
    });
    expect(screenshot).toMatchObject({
      ref: "/tmp/orion-screenshot-screen.png",
      dataUrl: ONE_PX_PNG,
      mimeType: "image/png",
      width: 320,
      height: 180,
      sizeBytes: 4096,
      capturedAt: "2026-06-20T12:00:00.000Z",
      captureStatus: "captured",
    });
  });

  it("degrades to an honest no-image fallback when an iframe surface cannot be screen-captured", async () => {
    // The HTML preview surface hosts a sandboxed iframe; html-to-image cannot
    // rasterize its pixels, so when the genuine screen-region capture fails we
    // must NOT manufacture a blank/black PNG and report it as a real capture.
    const element = makeElement();
    element.appendChild(document.createElement("iframe"));
    const screenRegionProvider = vi
      .fn()
      .mockRejectedValue(new Error("Screen recording permission denied"));
    const invokeCommand = vi.fn();

    const screenshot = await captureVisualAnnotationElementPng(element, {
      now: () => new Date("2026-06-20T12:00:00.000Z"),
      screenRegionProvider,
      invokeCommand,
    });

    // Screen-region capture was attempted and failed...
    expect(screenRegionProvider).toHaveBeenCalledWith(element);
    // ...and we did NOT persist a DOM-serialized (blank) PNG through Tauri.
    expect(invokeCommand).not.toHaveBeenCalled();
    expect(screenshot).toMatchObject({
      captureStatus: "fallback",
      unavailableReason: "html-preview-iframe-not-serializable",
      capturedAt: "2026-06-20T12:00:00.000Z",
    });
    // No misleading black thumbnail is staged into chat.
    expect(screenshot.dataUrl).toBeUndefined();
  });

  it("falls back to permission-free in-iframe self-capture when native screen capture is unavailable", async () => {
    // HYBRID ordering: native screen-region capture is tried FIRST; when it is
    // unavailable (no macOS Screen Recording permission), the sandboxed preview
    // iframe rasterizes its own DOM and posts the PNG back — no OS permission.
    const { element } = makeElementWithIframe(() => ({
      dataUrl: ONE_PX_PNG,
      width: 600,
      height: 400,
    }));
    const screenRegionProvider = vi
      .fn()
      .mockRejectedValue(new Error("Screen recording permission denied"));
    const invokeCommand = vi.fn().mockResolvedValue({
      path: "/tmp/orion-screenshot-iframe.png",
      width: 600,
      height: 400,
      sizeBytes: 2048,
    });

    const screenshot = await captureVisualAnnotationElementPng(element, {
      now: () => new Date("2026-06-26T12:00:00.000Z"),
      screenRegionProvider,
      invokeCommand,
    });

    // Native was attempted first...
    expect(screenRegionProvider).toHaveBeenCalledWith(element);
    // ...then the in-iframe PNG was persisted (canvas_capture_screenshot, NOT a
    // screen-region capture).
    expect(invokeCommand).toHaveBeenCalledTimes(1);
    expect(invokeCommand).toHaveBeenCalledWith("canvas_capture_screenshot", {
      imageDataUrl: ONE_PX_PNG,
      width: 600,
      height: 400,
    });
    expect(screenshot).toMatchObject({
      ref: "/tmp/orion-screenshot-iframe.png",
      dataUrl: ONE_PX_PNG,
      mimeType: "image/png",
      width: 600,
      height: 400,
      sizeBytes: 2048,
      capturedAt: "2026-06-26T12:00:00.000Z",
      captureStatus: "captured",
    });
  });

  it("degrades to an honest no-image fallback when the in-iframe responder refuses (large-document node guard)", async () => {
    // On large documents the in-iframe responder throws (the node-count guard
    // that prevents a main-thread freeze), posting back an error. With native
    // ALSO unavailable, capture must degrade to the honest no-image fallback —
    // never a manufactured blank PNG.
    const { element } = makeElementWithIframe(() => ({
      error: "document too large for in-iframe capture",
    }));
    const screenRegionProvider = vi
      .fn()
      .mockRejectedValue(new Error("Screen recording permission denied"));
    const invokeCommand = vi.fn();

    const screenshot = await captureVisualAnnotationElementPng(element, {
      now: () => new Date("2026-06-26T12:00:00.000Z"),
      screenRegionProvider,
      invokeCommand,
    });

    expect(screenRegionProvider).toHaveBeenCalledWith(element);
    // Neither native nor the in-iframe path persisted anything.
    expect(invokeCommand).not.toHaveBeenCalled();
    expect(screenshot).toMatchObject({
      captureStatus: "fallback",
      unavailableReason: "html-preview-iframe-not-serializable",
      capturedAt: "2026-06-26T12:00:00.000Z",
    });
    expect(screenshot.dataUrl).toBeUndefined();
  });

  it("captures preview pixels and persists them through canvas_capture_screenshot", async () => {
    const element = makeElement();
    const toPng = vi.fn().mockResolvedValue(ONE_PX_PNG);
    const invokeCommand = vi.fn().mockResolvedValue({
      path: "/tmp/orion-screenshot-1.png",
      width: 320,
      height: 180,
      sizeBytes: 68,
    });

    const screenshot = await captureVisualAnnotationElementPng(element, {
      now: () => new Date("2026-06-20T12:00:00.000Z"),
      toPng,
      invokeCommand,
      backgroundColor: "#101010",
    });

    expect(toPng).toHaveBeenCalledWith(
      element,
      expect.objectContaining({
        pixelRatio: 2,
        cacheBust: true,
        backgroundColor: "#101010",
        width: 320,
        height: 180,
      }),
    );
    expect(invokeCommand).toHaveBeenCalledWith("canvas_capture_screenshot", {
      imageDataUrl: ONE_PX_PNG,
      width: 320,
      height: 180,
    });
    expect(screenshot).toMatchObject({
      ref: "/tmp/orion-screenshot-1.png",
      dataUrl: ONE_PX_PNG,
      mimeType: "image/png",
      width: 320,
      height: 180,
      sizeBytes: 68,
      capturedAt: "2026-06-20T12:00:00.000Z",
      captureStatus: "captured",
    });
  });

  it("rejects empty PNG captures before invoking Tauri persistence", async () => {
    const invokeCommand = vi.fn();

    await expect(
      captureVisualAnnotationElementPng(makeElement(), {
        toPng: vi.fn().mockResolvedValue("data:image/png;base64,"),
        invokeCommand,
      }),
    ).rejects.toThrow(/empty PNG/i);

    expect(invokeCommand).not.toHaveBeenCalled();
  });

  it("uses desktop and narrow rendered dimensions in the persistence request", async () => {
    for (const [width, height] of [
      [1280, 720],
      [390, 640],
    ] as const) {
      const toPng = vi.fn().mockResolvedValue(ONE_PX_PNG);
      const invokeCommand = vi.fn().mockResolvedValue({
        path: `/tmp/orion-screenshot-${width}.png`,
        width,
        height,
        sizeBytes: 68,
      });

      await captureVisualAnnotationElementPng(makeElement(width, height), {
        toPng,
        invokeCommand,
      });

      expect(invokeCommand).toHaveBeenCalledWith("canvas_capture_screenshot", {
        imageDataUrl: ONE_PX_PNG,
        width,
        height,
      });
    }
  });

  it("treats malformed or empty data URLs as unusable", () => {
    expect(isUsablePngDataUrl(ONE_PX_PNG)).toBe(true);
    expect(isUsablePngDataUrl("data:image/png;base64,")).toBe(false);
    expect(isUsablePngDataUrl("data:text/plain;base64,QUJD")).toBe(false);
    expect(isUsablePngDataUrl(null)).toBe(false);
  });
});
