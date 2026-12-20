import { describe, expect, it, vi } from "vitest";
import {
  buildVisualAnnotationHandoff,
  captureHtmlPreviewAnnotationSnapshot,
  captureImageWidgetAnnotationSnapshot,
} from "@/lib/canvas/visual-annotation";
import type {
  VisualAnnotationDraft,
  VisualAnnotationModeState,
} from "@/types/canvas-annotation";

function activeAnnotation(
  overrides: Partial<VisualAnnotationDraft> = {},
): VisualAnnotationModeState {
  return {
    status: "active",
    surface: {
      kind: "htmlpreview",
      tabId: "tab-1",
      filePath: "buffer://html-1",
    },
    viewportMode: "desktop",
    markKind: "box",
    intent: "send",
    draft: {
      id: "annotation-1",
      surface: {
        kind: "htmlpreview",
        tabId: "tab-1",
        filePath: "buffer://html-1",
      },
      viewportMode: "desktop",
      markKind: "box",
      intent: "send",
      geometry: {
        viewportRect: { x: 10, y: 20, width: 30, height: 40, unit: "px" },
      },
      createdAt: "2026-06-20T12:00:00.000Z",
      ...overrides,
    },
    startedAt: "2026-06-20T12:00:00.000Z",
  };
}

describe("visual annotation handoff", () => {
  it("builds structured htmlpreview annotation payloads with target metadata", () => {
    const handoff = buildVisualAnnotationHandoff(
      activeAnnotation({
        domTarget: {
          selector: "#hero",
          text: "Hero copy",
          attributes: { kind: "hero" },
        },
        note: "Tighten spacing",
      }),
    );

    expect(handoff).not.toBeNull();
    expect(handoff!.message).toContain("<visual_annotation>");
    expect(handoff!.message).toContain("\"kind\":\"orion.visualAnnotation\"");
    expect(handoff!.message).toContain("\"selector\":\"#hero\"");
    expect(handoff!.message).toContain("\"kind\":\"hero\"");
    expect(handoff!.message).toContain("\"note\":\"Tighten spacing\"");
  });

  it("does not attach an empty image block for fallback screenshots", () => {
    const handoff = buildVisualAnnotationHandoff(
      activeAnnotation({
        screenshot: {
          ref: "htmlpreview-fallback:test",
          width: 300,
          height: 200,
          capturedAt: "2026-06-20T12:00:00.000Z",
          captureStatus: "fallback",
        },
      }),
    );

    expect(handoff).not.toBeNull();
    expect(handoff!.message).toContain("captureStatus\":\"fallback");
    expect(handoff!.contentBlocks).toBeUndefined();
  });

  it("does not attach an image block for an empty data URL", () => {
    const handoff = buildVisualAnnotationHandoff(
      activeAnnotation({
        screenshot: {
          dataUrl: "data:image/png;base64,",
          mimeType: "image/png",
          captureStatus: "captured",
        },
      }),
    );

    expect(handoff).not.toBeNull();
    expect(handoff!.contentBlocks).toBeUndefined();
  });

  it("attaches a valid non-empty base64 screenshot image block", () => {
    const handoff = buildVisualAnnotationHandoff(
      activeAnnotation({
        screenshot: {
          ref: "/tmp/orion-screenshot-preview.png",
          dataUrl: "data:image/png;base64,QUJD",
          mimeType: "image/png",
          width: 320,
          height: 180,
          sizeBytes: 68,
          captureStatus: "captured",
        },
      }),
    );

    expect(handoff?.contentBlocks).toEqual([
      {
        type: "image",
        source: {
          type: "base64",
          media_type: "image/png",
          data: "QUJD",
        },
      },
    ]);
    expect(handoff?.message).not.toContain("data:image/png;base64");
    expect(handoff?.message).toContain("/tmp/orion-screenshot-preview.png");
    expect(handoff?.message).toContain("\"sizeBytes\":68");
  });

  it("treats a screenshot-only draft as annotation content", () => {
    const handoff = buildVisualAnnotationHandoff(
      activeAnnotation({
        geometry: undefined,
        screenshot: {
          ref: "/tmp/orion-screenshot-toolbar.png",
          dataUrl: "data:image/png;base64,QUJD",
          mimeType: "image/png",
          captureStatus: "captured",
        },
      }),
    );

    expect(handoff).not.toBeNull();
    expect(handoff?.message).toContain("/tmp/orion-screenshot-toolbar.png");
    expect(handoff?.contentBlocks).toHaveLength(1);
  });
});

describe("htmlpreview annotation capture", () => {
  it("returns fallback screenshot metadata when host capture is not wired yet", async () => {
    const element = document.createElement("div");
    vi.spyOn(element, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 320,
      bottom: 180,
      width: 320,
      height: 180,
      toJSON: () => ({}),
    });

    const screenshot = await captureHtmlPreviewAnnotationSnapshot(element, {
      now: () => new Date("2026-06-20T12:00:00.000Z"),
    });

    expect(screenshot).toMatchObject({
      ref: "htmlpreview-fallback:2026-06-20T12:00:00.000Z",
      width: 320,
      height: 180,
      captureStatus: "fallback",
      unavailableReason: "host-screenshot-capture-deferred",
    });
  });

  it("hides annotation chrome while capture is attempted and restores it", async () => {
    const surface = document.createElement("div");
    const chrome = document.createElement("div");
    chrome.setAttribute("data-visual-annotation-chrome", "true");
    document.body.append(surface, chrome);

    await captureHtmlPreviewAnnotationSnapshot(surface, {
      hideChrome: true,
      capture: () => {
        expect(surface.getAttribute("data-visual-annotation-capturing")).toBe(
          "true",
        );
        expect(
          document.documentElement.getAttribute(
            "data-visual-annotation-capturing",
          ),
        ).toBe("true");
        expect(chrome.style.visibility).toBe("hidden");
        expect(chrome.style.pointerEvents).toBe("none");
        return { dataUrl: "data:image/png;base64,QUJD" };
      },
    });

    expect(surface.hasAttribute("data-visual-annotation-capturing")).toBe(false);
    expect(
      document.documentElement.hasAttribute(
        "data-visual-annotation-capturing",
      ),
    ).toBe(false);
    expect(chrome.style.visibility).toBe("");
    expect(chrome.style.pointerEvents).toBe("");
  });

  it("returns failed fallback metadata when capture throws", async () => {
    const element = document.createElement("div");
    const screenshot = await captureHtmlPreviewAnnotationSnapshot(element, {
      now: () => new Date("2026-06-20T12:00:00.000Z"),
      capture: () => {
        throw new Error("capture unavailable");
      },
    });

    expect(screenshot.captureStatus).toBe("failed");
    expect(screenshot.unavailableReason).toBe("capture unavailable");
    expect(screenshot.dataUrl).toBeUndefined();
  });
});

describe("image widget annotation capture", () => {
  function makeImage() {
    const img = document.createElement("img");
    Object.defineProperty(img, "naturalWidth", {
      value: 800,
      configurable: true,
    });
    Object.defineProperty(img, "naturalHeight", {
      value: 600,
      configurable: true,
    });
    vi.spyOn(img, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 400,
      bottom: 300,
      width: 400,
      height: 300,
      toJSON: () => ({}),
    });
    return img;
  }

  it("captures a valid data URL image without fabricating dimensions", async () => {
    const img = makeImage();
    img.src = "data:image/png;base64,QUJD";

    const screenshot = await captureImageWidgetAnnotationSnapshot(
      img,
      "/tmp/orion.png",
      { now: () => new Date("2026-06-20T12:00:00.000Z") },
    );

    expect(screenshot).toMatchObject({
      dataUrl: "data:image/png;base64,QUJD",
      mimeType: "image/png",
      width: 800,
      height: 600,
      captureStatus: "captured",
    });
  });

  it("falls back when image data cannot be read", async () => {
    const img = makeImage();
    img.src = "asset://localhost/%2Ftmp%2Forion.png";

    const screenshot = await captureImageWidgetAnnotationSnapshot(
      img,
      "/tmp/orion.png",
      {
        now: () => new Date("2026-06-20T12:00:00.000Z"),
        readImageDataUrl: () => null,
      },
    );

    expect(screenshot).toMatchObject({
      ref: "image:/tmp/orion.png",
      width: 800,
      height: 600,
      captureStatus: "fallback",
      unavailableReason: "image-data-unavailable",
    });
    expect(screenshot.dataUrl).toBeUndefined();
  });
});
