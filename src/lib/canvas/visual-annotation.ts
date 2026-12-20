import type { SelectionSelectInput } from "@/lib/canvas/bridge";
import type {
  ContentBlockParam,
  ImageBlockParam,
} from "@/lib/sdk/content-blocks";
import { SUPPORTED_IMAGE_TYPES } from "@/lib/sdk/content-blocks";
import type {
  VisualAnnotationDomTarget,
  VisualAnnotationModeState,
  VisualAnnotationScreenshot,
} from "@/types/canvas-annotation";

export interface VisualAnnotationHandoff {
  message: string;
  contentBlocks?: ContentBlockParam[];
}

export interface HtmlPreviewCaptureOptions {
  hideChrome?: boolean;
  now?: () => Date;
  capture?: (
    element: HTMLElement,
  ) => Promise<VisualAnnotationScreenshot | null> | VisualAnnotationScreenshot | null;
}

export interface ImageWidgetCaptureOptions {
  now?: () => Date;
  readImageDataUrl?: (path: string) => Promise<string | null> | string | null;
}

export function mapSelectionToVisualAnnotationDomTarget(
  selection: SelectionSelectInput,
): VisualAnnotationDomTarget {
  return {
    selector: selection.selector,
    ...(selection.textContent ? { text: selection.textContent } : {}),
    ...(selection.dataAttrs ? { attributes: selection.dataAttrs } : {}),
  };
}

export function hasVisualAnnotationContent(
  state: VisualAnnotationModeState,
): boolean {
  if (state.status !== "active" || !state.draft) return false;
  const { geometry, domTarget, note, screenshot } = state.draft;
  return Boolean(
    note?.trim() ||
      screenshot?.dataUrl ||
      screenshot?.ref ||
      screenshot?.captureStatus ||
      geometry?.viewportRect ||
      (geometry?.viewportPath && geometry.viewportPath.length > 1) ||
      domTarget?.selector ||
      domTarget?.text,
  );
}

function screenshotForPrompt(
  screenshot: VisualAnnotationScreenshot | undefined,
): Omit<VisualAnnotationScreenshot, "dataUrl"> | undefined {
  if (!screenshot) return undefined;
  const { dataUrl: _dataUrl, ...rest } = screenshot;
  return rest;
}

function imageBlockFromScreenshot(
  screenshot: VisualAnnotationScreenshot | undefined,
): ImageBlockParam | null {
  const dataUrl = screenshot?.dataUrl;
  if (!dataUrl) return null;

  const match = dataUrl.match(/^data:([^;]+);base64,([\s\S]*)$/);
  if (!match) return null;

  const mimeType = match[1];
  const data = match[2].replace(/\s/g, "");
  if (!data) return null;
  if (!(SUPPORTED_IMAGE_TYPES as readonly string[]).includes(mimeType)) {
    return null;
  }

  return {
    type: "image",
    source: {
      type: "base64",
      media_type: mimeType,
      data,
    },
  };
}

export function buildVisualAnnotationHandoff(
  state: VisualAnnotationModeState,
  selection?: SelectionSelectInput | null,
): VisualAnnotationHandoff | null {
  if (state.status !== "active" || !state.draft) return null;

  const domTarget =
    state.draft.domTarget ??
    (selection ? mapSelectionToVisualAnnotationDomTarget(selection) : undefined);
  const draft = {
    ...state.draft,
    ...(domTarget ? { domTarget } : {}),
  };
  const hasContent = hasVisualAnnotationContent({
    ...state,
    draft,
  });
  if (!hasContent) return null;

  const screenshot = screenshotForPrompt(draft.screenshot ?? state.screenshot);
  const payload = {
    version: 1,
    kind: "orion.visualAnnotation",
    surface: draft.surface,
    viewportMode: draft.viewportMode,
    markKind: draft.markKind,
    intent: draft.intent,
    ...(draft.geometry ? { geometry: draft.geometry } : {}),
    ...(draft.domTarget ? { domTarget: draft.domTarget } : {}),
    ...(draft.note?.trim() ? { note: draft.note.trim() } : {}),
    ...(screenshot ? { screenshot } : {}),
    createdAt: draft.createdAt,
  };

  const heading =
    draft.intent === "queue"
      ? "[Queued visual annotation]"
      : draft.intent === "stage"
        ? "[Staged visual annotation]"
        : "[Visual annotation]";
  const captureStatus = screenshot?.captureStatus;
  const captureLine =
    captureStatus && captureStatus !== "captured"
      ? "\n\nScreenshot capture is unavailable for this preview pass; use the structured geometry and target metadata."
      : "";
  const message = `${heading}\n<visual_annotation>${JSON.stringify(payload)}</visual_annotation>${captureLine}`;

  const imageBlock = imageBlockFromScreenshot(draft.screenshot ?? state.screenshot);
  return {
    message,
    ...(imageBlock ? { contentBlocks: [imageBlock] } : {}),
  };
}

function fallbackScreenshot(
  element: HTMLElement,
  capturedAt: string,
  captureStatus: "fallback" | "failed",
  unavailableReason: string,
): VisualAnnotationScreenshot {
  const rect = element.getBoundingClientRect();
  return {
    ref: `htmlpreview-fallback:${capturedAt}`,
    width: Math.max(0, Math.round(rect.width)),
    height: Math.max(0, Math.round(rect.height)),
    capturedAt,
    captureStatus,
    unavailableReason,
  };
}

export async function captureHtmlPreviewAnnotationSnapshot(
  element: HTMLElement,
  options: HtmlPreviewCaptureOptions = {},
): Promise<VisualAnnotationScreenshot> {
  const now = options.now ?? (() => new Date());
  const capturedAt = now().toISOString();
  const doc = element.ownerDocument;
  const root = doc.documentElement;
  const previousSurfaceValue = element.getAttribute(
    "data-visual-annotation-capturing",
  );
  const previousRootValue = root.getAttribute(
    "data-visual-annotation-capturing",
  );
  const chromeState =
    options.hideChrome
      ? Array.from(
          doc.querySelectorAll<HTMLElement>(
            "[data-visual-annotation-chrome]",
          ),
        ).map((node) => ({
          node,
          visibility: node.style.visibility,
          pointerEvents: node.style.pointerEvents,
        }))
      : [];

  if (options.hideChrome) {
    element.setAttribute("data-visual-annotation-capturing", "true");
    root.setAttribute("data-visual-annotation-capturing", "true");
    for (const item of chromeState) {
      item.node.style.visibility = "hidden";
      item.node.style.pointerEvents = "none";
    }
  }

  try {
    if (!options.capture) {
      return fallbackScreenshot(
        element,
        capturedAt,
        "fallback",
        "host-screenshot-capture-deferred",
      );
    }

    const captured = await options.capture(element);
    if (!captured) {
      return fallbackScreenshot(
        element,
        capturedAt,
        "fallback",
        "capture-returned-empty",
      );
    }

    const rect = element.getBoundingClientRect();
    const hasUsableImage = imageBlockFromScreenshot(captured) !== null;
    return {
      ...captured,
      width: captured.width ?? Math.max(0, Math.round(rect.width)),
      height: captured.height ?? Math.max(0, Math.round(rect.height)),
      capturedAt: captured.capturedAt ?? capturedAt,
      captureStatus: hasUsableImage ? "captured" : "fallback",
      ...(!hasUsableImage
        ? { unavailableReason: captured.unavailableReason ?? "capture-had-no-usable-image" }
        : {}),
    };
  } catch (error) {
    return fallbackScreenshot(
      element,
      capturedAt,
      "failed",
      error instanceof Error ? error.message : String(error),
    );
  } finally {
    if (options.hideChrome) {
      if (previousSurfaceValue === null) {
        element.removeAttribute("data-visual-annotation-capturing");
      } else {
        element.setAttribute(
          "data-visual-annotation-capturing",
          previousSurfaceValue,
        );
      }

      if (previousRootValue === null) {
        root.removeAttribute("data-visual-annotation-capturing");
      } else {
        root.setAttribute(
          "data-visual-annotation-capturing",
          previousRootValue,
        );
      }

      for (const item of chromeState) {
        item.node.style.visibility = item.visibility;
        item.node.style.pointerEvents = item.pointerEvents;
      }
    }
  }
}

function stripAssetPath(path: string): string {
  if (!path.startsWith("asset://")) return path;
  try {
    const url = new URL(path);
    const decoded = decodeURIComponent(url.pathname);
    return decoded.startsWith("//") ? decoded.slice(1) : decoded;
  } catch {
    return path;
  }
}

export async function captureImageWidgetAnnotationSnapshot(
  image: HTMLImageElement,
  imagePath: string,
  options: ImageWidgetCaptureOptions = {},
): Promise<VisualAnnotationScreenshot> {
  const now = options.now ?? (() => new Date());
  const capturedAt = now().toISOString();
  const width = image.naturalWidth || Math.round(image.getBoundingClientRect().width);
  const height = image.naturalHeight || Math.round(image.getBoundingClientRect().height);

  try {
    const dataUrl =
      image.currentSrc.startsWith("data:")
        ? image.currentSrc
        : image.src.startsWith("data:")
          ? image.src
          : options.readImageDataUrl
            ? await options.readImageDataUrl(imagePath)
            : await defaultReadImageDataUrl(imagePath);

    if (dataUrl && imageBlockFromScreenshot({ dataUrl }) !== null) {
      return {
        ref: `image:${imagePath}`,
        dataUrl,
        mimeType: dataUrl.match(/^data:([^;]+);base64,/)?.[1],
        width,
        height,
        capturedAt,
        captureStatus: "captured",
      };
    }

    return {
      ref: `image:${imagePath}`,
      width,
      height,
      capturedAt,
      captureStatus: "fallback",
      unavailableReason: "image-data-unavailable",
    };
  } catch (error) {
    return {
      ref: `image:${imagePath}`,
      width,
      height,
      capturedAt,
      captureStatus: "failed",
      unavailableReason: error instanceof Error ? error.message : String(error),
    };
  }
}

async function defaultReadImageDataUrl(imagePath: string): Promise<string | null> {
  if (!imagePath || /^(https?|blob):/i.test(imagePath)) return null;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<string>("read_file_base64", {
      path: stripAssetPath(imagePath),
    });
  } catch {
    return null;
  }
}
