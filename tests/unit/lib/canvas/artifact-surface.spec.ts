import { describe, expect, it } from "vitest";
import { resolveCanvasArtifactSurface } from "@/lib/canvas/artifact-surface";

describe("resolveCanvasArtifactSurface", () => {
  it("enables viewport, screenshot, annotation, and select for HTML previews", () => {
    const surface = resolveCanvasArtifactSurface({
      mode: "htmlpreview",
      activeFile: {
        filePath: "/tmp/page.html",
        fileName: "page.html",
        extension: "html",
      },
    });

    expect(surface).toMatchObject({
      kind: "html",
      supportsViewportControls: true,
      supportsCompare: true,
      supportsScreenshot: true,
      supportsComment: true,
      supportsMark: true,
      supportsEdit: true,
      supportsSelect: true,
      supportsZoom: true,
    });
  });

  it("enables screenshot, annotation, and zoom for images but not DOM select", () => {
    const surface = resolveCanvasArtifactSurface({
      mode: "image",
      activeFile: {
        filePath: "/tmp/image.png",
        fileName: "image.png",
        extension: "png",
      },
    });

    expect(surface).toMatchObject({
      kind: "image",
      supportsViewportControls: false,
      supportsScreenshot: true,
      supportsComment: true,
      supportsMark: true,
      supportsEdit: true,
      supportsSelect: false,
      supportsZoom: true,
    });
  });

  it("enables screenshot and annotation for video but not DOM select", () => {
    const surface = resolveCanvasArtifactSurface({
      mode: "video",
      activeFile: {
        filePath: "/tmp/video.mp4",
        fileName: "video.mp4",
        extension: "mp4",
      },
    });

    expect(surface).toMatchObject({
      kind: "video",
      supportsScreenshot: true,
      supportsComment: true,
      supportsMark: true,
      supportsEdit: true,
      supportsSelect: false,
      supportsZoom: false,
    });
  });

  it("keeps audio screenshot and annotation disabled with explanatory copy", () => {
    const surface = resolveCanvasArtifactSurface({
      mode: "audio",
      activeFile: {
        filePath: "/tmp/audio.mp3",
        fileName: "audio.mp3",
        extension: "mp3",
      },
    });

    expect(surface.supportsScreenshot).toBe(false);
    expect(surface.supportsMark).toBe(false);
    expect(surface.supportsSelect).toBe(false);
    expect(surface.unavailableReason).toContain("no visual frame");
  });

  it("disables visual tools for code and fallback artifacts", () => {
    for (const mode of ["code", "fallback"] as const) {
      const surface = resolveCanvasArtifactSurface({ mode });
      expect(surface.supportsScreenshot).toBe(false);
      expect(surface.supportsMark).toBe(false);
      expect(surface.supportsSelect).toBe(false);
      expect(surface.unavailableReason).toContain("not available");
    }
  });
});
