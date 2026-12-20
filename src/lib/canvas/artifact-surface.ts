import type { CanvasFileState, CanvasMode } from "@/types/canvas";

export type CanvasArtifactSurfaceKind =
  | "empty"
  | "html"
  | "image"
  | "video"
  | "audio"
  | "document"
  | "code"
  | "spreadsheet"
  | "pdf"
  | "presentation"
  | "fallback";

export interface CanvasArtifactSurface {
  kind: CanvasArtifactSurfaceKind;
  label: string;
  supportsViewportControls: boolean;
  supportsCompare: boolean;
  supportsScreenshot: boolean;
  supportsComment: boolean;
  supportsMark: boolean;
  supportsEdit: boolean;
  supportsSelect: boolean;
  supportsZoom: boolean;
  unavailableReason: string;
}

export interface ResolveCanvasArtifactSurfaceInput {
  mode: CanvasMode | null;
  activeFile?: CanvasFileState | null;
}

const UNSUPPORTED_ANNOTATION_COPY =
  "Visual annotation is not available for this artifact type yet.";

function surface(
  input: Omit<CanvasArtifactSurface, "unavailableReason"> & {
    unavailableReason?: string;
  },
): CanvasArtifactSurface {
  return {
    ...input,
    unavailableReason: input.unavailableReason ?? UNSUPPORTED_ANNOTATION_COPY,
  };
}

export function resolveCanvasArtifactSurface({
  mode,
  activeFile,
}: ResolveCanvasArtifactSurfaceInput): CanvasArtifactSurface {
  if (!mode) {
    return surface({
      kind: "empty",
      label: "Canvas",
      supportsViewportControls: false,
      supportsCompare: false,
      supportsScreenshot: false,
      supportsComment: false,
      supportsMark: false,
      supportsEdit: false,
      supportsSelect: false,
      supportsZoom: false,
      unavailableReason: "Open an artifact to use preview tools.",
    });
  }

  if (mode === "htmlpreview") {
    return surface({
      kind: "html",
      label: activeFile?.fileName ?? "HTML preview",
      supportsViewportControls: true,
      supportsCompare: true,
      supportsScreenshot: true,
      supportsComment: true,
      supportsMark: true,
      supportsEdit: true,
      supportsSelect: true,
      supportsZoom: true,
      unavailableReason: "HTML preview tools are available.",
    });
  }

  if (mode === "image") {
    return surface({
      kind: "image",
      label: activeFile?.fileName ?? "Image",
      supportsViewportControls: false,
      supportsCompare: false,
      supportsScreenshot: true,
      supportsComment: true,
      supportsMark: true,
      supportsEdit: true,
      supportsSelect: false,
      supportsZoom: true,
      unavailableReason: "Image review tools are available.",
    });
  }

  if (mode === "video") {
    return surface({
      kind: "video",
      label: activeFile?.fileName ?? "Video",
      supportsViewportControls: false,
      supportsCompare: false,
      supportsScreenshot: true,
      supportsComment: true,
      supportsMark: true,
      supportsEdit: true,
      supportsSelect: false,
      supportsZoom: false,
      unavailableReason: "Video review tools are available.",
    });
  }

  if (mode === "audio") {
    return surface({
      kind: "audio",
      label: activeFile?.fileName ?? "Audio",
      supportsViewportControls: false,
      supportsCompare: false,
      supportsScreenshot: false,
      supportsComment: false,
      supportsMark: false,
      supportsEdit: false,
      supportsSelect: false,
      supportsZoom: false,
      unavailableReason:
        "Audio files have no visual frame to screenshot or mark.",
    });
  }

  const labels: Partial<Record<CanvasMode, string>> = {
    document: "Document",
    plaintext: "Text file",
    code: "Code",
    spreadsheet: "Spreadsheet",
    pdf: "PDF",
    presentation: "Presentation",
    fallback: "File preview",
  };

  const kinds: Partial<Record<CanvasMode, CanvasArtifactSurfaceKind>> = {
    document: "document",
    plaintext: "document",
    code: "code",
    spreadsheet: "spreadsheet",
    pdf: "pdf",
    presentation: "presentation",
    fallback: "fallback",
  };

  return surface({
    kind: kinds[mode] ?? "fallback",
    label: activeFile?.fileName ?? labels[mode] ?? "Artifact",
    supportsViewportControls: false,
    supportsCompare: false,
    supportsScreenshot: false,
    supportsComment: false,
    supportsMark: false,
    supportsEdit: false,
    supportsSelect: false,
    supportsZoom: false,
  });
}
