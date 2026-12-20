import { beforeEach, describe, expect, it } from "vitest";
import { useCanvasStore } from "@/stores/canvasStore";
import type { TextSelection } from "@/types/canvas-selection";

function resetStore() {
  useCanvasStore.getState().reset();
}

describe("canvasStore visual annotation mode", () => {
  beforeEach(resetStore);

  it("does not enter sendable annotation mode from a blank canvas", () => {
    const entered = useCanvasStore
      .getState()
      .enterVisualAnnotationMode({ intent: "send" });

    const state = useCanvasStore.getState();
    expect(entered).toBe(false);
    expect(state.visualAnnotation).toEqual({
      status: "idle",
      unavailableReason: "empty-canvas",
    });
    expect(state.pickModeActive).toBe(false);
  });

  it("enters annotation mode for an htmlpreview surface", () => {
    const store = useCanvasStore.getState();
    store.openHtmlArtifact("<main>Preview</main>", "Preview");

    const entered = useCanvasStore
      .getState()
      .enterVisualAnnotationMode({ intent: "send", viewportMode: "mobile" });

    const state = useCanvasStore.getState();
    expect(entered).toBe(true);
    expect(state.visualAnnotation.status).toBe("active");
    if (state.visualAnnotation.status !== "active") return;

    expect(state.visualAnnotation.intent).toBe("send");
    expect(state.visualAnnotation.viewportMode).toBe("mobile");
    expect(state.visualAnnotation.markKind).toBe("box");
    expect(state.visualAnnotation.surface).toEqual({
      kind: "htmlpreview",
      tabId: state.activeTabId,
      filePath: state.activeFile?.filePath,
    });
    expect(state.pickModeActive).toBe(false);
  });

  it("enters annotation mode for a file-backed image artifact", () => {
    useCanvasStore.getState().openFile("/tmp/orion-image.png", "fallback");

    const entered = useCanvasStore
      .getState()
      .enterVisualAnnotationMode({ intent: "stage", markKind: "box" });

    const state = useCanvasStore.getState();
    expect(entered).toBe(true);
    expect(state.visualAnnotation.status).toBe("active");
    if (state.visualAnnotation.status !== "active") return;

    expect(state.visualAnnotation.surface).toEqual({
      kind: "image",
      tabId: state.activeTabId,
      filePath: "/tmp/orion-image.png",
    });
    expect(state.pickModeActive).toBe(false);
  });

  it("enters annotation mode for a file-backed video artifact without DOM select", () => {
    useCanvasStore.getState().openFile("/tmp/orion-video.mp4", "fallback");

    const entered = useCanvasStore
      .getState()
      .enterVisualAnnotationMode({ intent: "stage", markKind: "pen" });

    const state = useCanvasStore.getState();
    expect(entered).toBe(true);
    expect(state.visualAnnotation.status).toBe("active");
    if (state.visualAnnotation.status !== "active") return;

    expect(state.visualAnnotation.surface).toEqual({
      kind: "video",
      tabId: state.activeTabId,
      filePath: "/tmp/orion-video.mp4",
    });
    expect(state.visualAnnotation.markKind).toBe("pen");
    expect(state.pickModeActive).toBe(false);
  });

  it("keeps audio artifact annotation unsupported because there is no visual frame", () => {
    useCanvasStore.getState().openFile("/tmp/orion-audio.mp3", "fallback");

    const entered = useCanvasStore
      .getState()
      .enterVisualAnnotationMode({ intent: "stage", markKind: "box" });

    const state = useCanvasStore.getState();
    expect(entered).toBe(false);
    expect(state.visualAnnotation).toEqual({
      status: "idle",
      unavailableReason: "unsupported-mode",
    });
  });

  it("keeps Tiptap document mode on native text selection only", () => {
    useCanvasStore.getState().openFile("/tmp/orion-note.md", "document");
    const selection: TextSelection = {
      type: "text",
      sourceMode: "document",
      text: "selected document text",
    };
    const rect = { x: 10, y: 20, width: 120, height: 24 };
    useCanvasStore.getState().setSelection(selection, rect);

    const entered = useCanvasStore
      .getState()
      .enterVisualAnnotationMode({ intent: "send" });

    const state = useCanvasStore.getState();
    expect(entered).toBe(false);
    expect(state.visualAnnotation).toEqual({
      status: "idle",
      unavailableReason: "unsupported-mode",
    });
    expect(state.selection).toEqual(selection);
    expect(state.selectionRect).toEqual(rect);
    expect(state.pickModeActive).toBe(false);
  });

  it("routes deprecated preview pick mode through annotation state", () => {
    useCanvasStore.getState().openHtmlArtifact("<button>Pick me</button>");

    useCanvasStore.getState().setPickMode(true);

    let state = useCanvasStore.getState();
    expect(state.pickModeActive).toBe(true);
    expect(state.visualAnnotation.status).toBe("active");
    if (state.visualAnnotation.status !== "active") return;
    expect(state.visualAnnotation.markKind).toBe("selector");
    expect(state.visualAnnotation.surface.kind).toBe("htmlpreview");

    useCanvasStore.getState().setPickMode(false);
    state = useCanvasStore.getState();
    expect(state.pickModeActive).toBe(false);
    expect(state.visualAnnotation).toEqual({ status: "idle" });
  });

  it("retains existing bridge selector metadata on the annotation draft", () => {
    useCanvasStore.getState().openHtmlArtifact("<button>Pick me</button>");
    useCanvasStore
      .getState()
      .enterVisualAnnotationMode({ markKind: "selector" });

    useCanvasStore.getState().recordSelection({
      selector: "#hero",
      textContent: "Hero copy",
      dataAttrs: { kind: "hero" },
      computedStyle: { display: "block" },
    });

    const state = useCanvasStore.getState();
    expect(state.pickModeActive).toBe(false);
    expect(state.lastSelection).toMatchObject({ selector: "#hero" });
    expect(state.visualAnnotation.status).toBe("active");
    if (state.visualAnnotation.status !== "active") return;
    expect(state.visualAnnotation.draft?.domTarget).toEqual({
      selector: "#hero",
      text: "Hero copy",
      attributes: { kind: "hero" },
    });
  });

  it("updates geometry and screenshot on the active annotation draft", () => {
    useCanvasStore.getState().openHtmlArtifact("<main>Preview</main>");
    useCanvasStore.getState().enterVisualAnnotationMode();

    useCanvasStore.getState().setVisualAnnotationGeometry({
      viewportRect: { x: 10, y: 20, width: 30, height: 40, unit: "px" },
    });
    useCanvasStore.getState().setVisualAnnotationScreenshot({
      ref: "htmlpreview-fallback:test",
      captureStatus: "fallback",
      width: 320,
      height: 180,
    });

    const state = useCanvasStore.getState();
    expect(state.visualAnnotation.status).toBe("active");
    if (state.visualAnnotation.status !== "active") return;
    expect(state.visualAnnotation.draft?.geometry).toEqual({
      viewportRect: { x: 10, y: 20, width: 30, height: 40, unit: "px" },
    });
    expect(state.visualAnnotation.draft?.screenshot).toMatchObject({
      ref: "htmlpreview-fallback:test",
      captureStatus: "fallback",
    });
    expect(state.visualAnnotation.screenshot).toMatchObject({
      ref: "htmlpreview-fallback:test",
    });
  });

  it("uses the selected HTML preview viewport for new annotations", () => {
    useCanvasStore.getState().openHtmlArtifact("<main>Preview</main>");
    useCanvasStore.getState().setHtmlPreviewViewportMode("tablet");

    useCanvasStore.getState().enterVisualAnnotationMode();

    const state = useCanvasStore.getState();
    expect(state.visualAnnotation.status).toBe("active");
    if (state.visualAnnotation.status !== "active") return;
    expect(state.visualAnnotation.viewportMode).toBe("tablet");
  });

  it("keeps compare mode explicit while switching active annotation viewport", () => {
    useCanvasStore.getState().openHtmlArtifact("<main>Preview</main>");
    useCanvasStore.getState().setHtmlPreviewCompareMode(true);
    useCanvasStore.getState().enterVisualAnnotationMode();
    useCanvasStore.getState().setVisualAnnotationGeometry({
      viewportRect: { x: 10, y: 20, width: 30, height: 40, unit: "px" },
    });

    useCanvasStore.getState().setHtmlPreviewViewportMode("mobile");

    const state = useCanvasStore.getState();
    expect(state.htmlPreviewCompareMode).toBe(true);
    expect(state.htmlPreviewViewportMode).toBe("mobile");
    expect(state.visualAnnotation.status).toBe("active");
    if (state.visualAnnotation.status !== "active") return;
    expect(state.visualAnnotation.viewportMode).toBe("mobile");
    expect(state.visualAnnotation.draft?.viewportMode).toBe("mobile");
  });

  it("does not arm deprecated preview pick mode on documents", () => {
    useCanvasStore.getState().openFile("/tmp/orion-note.md", "document");

    useCanvasStore.getState().setPickMode(true);

    const state = useCanvasStore.getState();
    expect(state.pickModeActive).toBe(false);
    expect(state.visualAnnotation).toEqual({
      status: "idle",
      unavailableReason: "unsupported-mode",
    });
  });

  it("summarizes active annotations in the canvas snapshot without screenshot bytes", () => {
    useCanvasStore.getState().openHtmlArtifact("<main>Preview</main>");
    useCanvasStore
      .getState()
      .enterVisualAnnotationMode({ intent: "send", viewportMode: "mobile" });
    useCanvasStore.getState().setVisualAnnotationGeometry({
      viewportRect: { x: 10, y: 20, width: 30, height: 40, unit: "px" },
    });
    useCanvasStore.getState().setVisualAnnotationScreenshot({
      ref: "/tmp/orion-screenshot-preview.png",
      dataUrl: "data:image/png;base64,QUJD",
      mimeType: "image/png",
      width: 320,
      height: 180,
      sizeBytes: 68,
      captureStatus: "captured",
    });

    const snapshot = useCanvasStore.getState().getCanvasSnapshot();

    expect(snapshot.visualAnnotation).toMatchObject({
      status: "active",
      viewportMode: "mobile",
      markKind: "box",
      intent: "send",
      hasGeometry: true,
      hasScreenshot: true,
      geometry: {
        viewportRect: { x: 10, y: 20, width: 30, height: 40, unit: "px" },
      },
      screenshot: {
        ref: "/tmp/orion-screenshot-preview.png",
        mimeType: "image/png",
        width: 320,
        height: 180,
        sizeBytes: 68,
        captureStatus: "captured",
      },
    });
    expect(JSON.stringify(snapshot.visualAnnotation)).not.toContain(
      "data:image/png;base64",
    );
  });
});
