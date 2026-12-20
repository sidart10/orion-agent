import type { VisualAnnotationScreenshot } from "@/types/canvas-annotation";

type ToPng = (
  element: HTMLElement,
  options?: Record<string, unknown>,
) => Promise<string>;

type InvokeCommand = <T>(
  command: string,
  args?: Record<string, unknown>,
) => Promise<T>;

interface ScreenRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  cssWidth: number;
  cssHeight: number;
}

type ScreenRegionProvider = (element: HTMLElement) => Promise<ScreenRegion>;

interface PersistedCaptureResult {
  path: string;
  width: number;
  height: number;
  sizeBytes: number;
}

export interface VisualAnnotationElementCaptureOptions {
  now?: () => Date;
  toPng?: ToPng;
  invokeCommand?: InvokeCommand;
  pixelRatio?: number;
  backgroundColor?: string;
  screenCapture?: boolean;
  screenRegionProvider?: ScreenRegionProvider;
  /**
   * When the capture target contains a sandboxed HTML-preview iframe, ask the
   * iframe to rasterize its own DOM (permission-free) before trying the native
   * macOS screen-region capture. Defaults to true; set false (or inject `toPng`)
   * to opt out — tests do the latter.
   */
  iframeSelfCapture?: boolean;
  /** Timeout (ms) for the in-iframe capture postMessage round-trip. */
  iframeTimeoutMs?: number;
}

function getCanvasBgColor(): string {
  if (typeof document === "undefined") return "#121212";
  const raw = getComputedStyle(document.documentElement)
    .getPropertyValue("--orion-bg")
    .trim();
  return raw || "#121212";
}

function measureElement(element: HTMLElement): { width: number; height: number } {
  const rect = element.getBoundingClientRect();
  const width = Math.max(
    1,
    Math.round(element.scrollWidth || element.offsetWidth || rect.width),
  );
  const height = Math.max(
    1,
    Math.round(element.scrollHeight || element.offsetHeight || rect.height),
  );
  return { width, height };
}

/**
 * The HTML preview surface renders inside a sandboxed `srcdoc` iframe. The
 * DOM-serialization fallback (`html-to-image`) cannot rasterize cross-origin /
 * sandboxed iframe pixels — it renders that region as the parent background, so
 * its output is a misleading all-background ("black") PNG. Detecting the iframe
 * host lets `captureVisualAnnotationElementPng` degrade honestly instead of
 * staging a blank image reported as a real capture. Only the genuine
 * screen-region path (macOS `screencapture`) can faithfully capture these pixels.
 */
function elementContainsSandboxedIframe(element: HTMLElement): boolean {
  if (typeof element.querySelector !== "function") return false;
  return element.querySelector("iframe") !== null;
}

function decodedByteLength(dataUrl: string): number {
  const match = dataUrl.match(/^data:image\/png;base64,([\s\S]+)$/);
  if (!match) return 0;
  const base64 = match[1].replace(/\s/g, "");
  if (!base64) return 0;

  if (typeof atob === "function") {
    try {
      return atob(base64).length;
    } catch {
      return 0;
    }
  }

  const bufferCtor = (
    globalThis as {
      Buffer?: { from: (input: string, encoding: "base64") => { length: number } };
    }
  ).Buffer;
  if (!bufferCtor) return 0;

  try {
    return bufferCtor.from(base64, "base64").length;
  } catch {
    return 0;
  }
}

export function isUsablePngDataUrl(dataUrl: string | null | undefined): boolean {
  return typeof dataUrl === "string" && decodedByteLength(dataUrl) > 0;
}

async function defaultToPng(): Promise<ToPng> {
  const mod = await import("html-to-image");
  return mod.toPng;
}

async function defaultInvokeCommand<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(command, args);
}

async function defaultScreenRegionProvider(
  element: HTMLElement,
): Promise<ScreenRegion> {
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    throw new Error("Screenshot capture target has no visible area");
  }

  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const appWindow = getCurrentWindow();
  const [innerPosition, outerPosition, scaleFactor] = await Promise.all([
    appWindow.innerPosition(),
    appWindow.outerPosition(),
    appWindow.scaleFactor(),
  ]);
  const nativeChromeOffsetY = Math.max(0, innerPosition.y - outerPosition.y);
  const browserChromeOffsetY =
    typeof window === "undefined"
      ? 0
      : Math.max(0, Math.round((window.outerHeight - window.innerHeight) * scaleFactor));
  // macOS WKWebView reports a client-area origin that still needs the titlebar
  // inset for screen-capture coordinates; without it, captures include toolbar chrome.
  const webkitClientOffsetY =
    typeof navigator !== "undefined" && /Mac/i.test(navigator.platform)
      ? Math.round(32 * scaleFactor)
      : 0;
  const chromeOffsetY = Math.max(
    nativeChromeOffsetY,
    browserChromeOffsetY,
    webkitClientOffsetY,
  );

  return {
    x: Math.round(innerPosition.x + rect.left * scaleFactor),
    y: Math.round(innerPosition.y + rect.top * scaleFactor + chromeOffsetY),
    width: Math.round(rect.width * scaleFactor),
    height: Math.round(rect.height * scaleFactor),
    cssWidth: Math.max(1, Math.round(rect.width)),
    cssHeight: Math.max(1, Math.round(rect.height)),
  };
}

/**
 * Capture a sandboxed HTML-preview iframe by asking the iframe to rasterize its
 * OWN DOM (the `orion:capture-request`/`orion:capture-response` postMessage
 * protocol implemented by the in-iframe responder, see html-artifact-template's
 * ORION_CAPTURE). The opaque-origin sandbox blocks the parent from reading the
 * iframe's pixels, but the iframe can read itself — so this is the permission-
 * free path that works without macOS Screen Recording permission.
 */
async function captureIframeSelfPng(
  iframe: HTMLIFrameElement,
  options: VisualAnnotationElementCaptureOptions,
  capturedAt: string,
): Promise<VisualAnnotationScreenshot> {
  if (typeof window === "undefined") {
    throw new Error("In-iframe capture requires a window");
  }
  const contentWindow = iframe.contentWindow;
  if (!contentWindow) {
    throw new Error("Preview iframe has no content window");
  }

  const id = `orion-capture-${capturedAt}-${Math.floor(
    Math.random() * 1e9,
  ).toString(36)}`;
  const timeoutMs = options.iframeTimeoutMs ?? 6000;

  const result = await new Promise<{
    dataUrl: string;
    width?: number;
    height?: number;
  }>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("In-iframe capture timed out"));
    }, timeoutMs);

    function cleanup() {
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
    }

    function onMessage(event: MessageEvent) {
      const data = event.data as {
        type?: string;
        id?: string;
        dataUrl?: string;
        error?: string;
        width?: number;
        height?: number;
      } | null;
      if (!data || data.type !== "orion:capture-response" || data.id !== id) {
        return;
      }
      cleanup();
      if (data.error || typeof data.dataUrl !== "string") {
        reject(new Error(data?.error || "In-iframe capture failed"));
        return;
      }
      resolve({ dataUrl: data.dataUrl, width: data.width, height: data.height });
    }

    window.addEventListener("message", onMessage);
    contentWindow.postMessage(
      {
        type: "orion:capture-request",
        id,
        pixelRatio: options.pixelRatio ?? 2,
        backgroundColor: options.backgroundColor,
      },
      "*",
    );
  });

  if (!isUsablePngDataUrl(result.dataUrl)) {
    throw new Error("In-iframe capture produced an unusable PNG");
  }

  const rect = iframe.getBoundingClientRect();
  const width = Math.max(1, Math.round(result.width || rect.width || 1));
  const height = Math.max(1, Math.round(result.height || rect.height || 1));

  const invokeCommand = options.invokeCommand ?? defaultInvokeCommand;
  const persisted = await invokeCommand<PersistedCaptureResult>(
    "canvas_capture_screenshot",
    {
      imageDataUrl: result.dataUrl,
      width,
      height,
    },
  );

  if (!persisted.path || persisted.sizeBytes <= 0) {
    throw new Error("In-iframe capture did not persist a non-empty PNG");
  }

  return {
    ref: persisted.path,
    dataUrl: result.dataUrl,
    mimeType: "image/png",
    width: persisted.width || width,
    height: persisted.height || height,
    sizeBytes: persisted.sizeBytes,
    capturedAt,
    captureStatus: "captured",
  };
}

async function captureElementScreenRegionPng(
  element: HTMLElement,
  options: VisualAnnotationElementCaptureOptions,
  capturedAt: string,
): Promise<VisualAnnotationScreenshot> {
  const regionProvider = options.screenRegionProvider ?? defaultScreenRegionProvider;
  const region = await regionProvider(element);
  const invokeCommand = options.invokeCommand ?? defaultInvokeCommand;
  const persisted = await invokeCommand<PersistedCaptureResult>(
    "canvas_capture_screen_region",
    {
      x: region.x,
      y: region.y,
      width: region.width,
      height: region.height,
    },
  );

  if (!persisted.path || persisted.sizeBytes <= 0) {
    throw new Error("Screen region capture did not persist a non-empty PNG");
  }

  const dataUrl = await invokeCommand<string>("read_file_base64", {
    path: persisted.path,
  });
  if (!isUsablePngDataUrl(dataUrl)) {
    throw new Error("Screen region capture produced an unreadable PNG");
  }

  return {
    ref: persisted.path,
    dataUrl,
    mimeType: "image/png",
    width: region.cssWidth,
    height: region.cssHeight,
    sizeBytes: persisted.sizeBytes,
    capturedAt,
    captureStatus: "captured",
  };
}

export async function captureVisualAnnotationElementPng(
  element: HTMLElement,
  options: VisualAnnotationElementCaptureOptions = {},
): Promise<VisualAnnotationScreenshot> {
  const now = options.now ?? (() => new Date());
  const capturedAt = now().toISOString();

  // PRIMARY: native screen-region capture — fast, any size, exact on-screen
  // pixels regardless of document complexity. Requires macOS Screen Recording
  // permission; throws without it (or on non-macOS), in which case we fall back
  // to the permission-free in-iframe path below.
  if (options.screenCapture !== false && !options.toPng) {
    try {
      return await captureElementScreenRegionPng(element, options, capturedAt);
    } catch {
      // Native unavailable (no Screen Recording permission / non-macOS) — try
      // the permission-free in-iframe fallback below.
    }
  }

  // FALLBACK: in-iframe self-rasterization for sandboxed HTML previews. The
  // iframe rasterizes its OWN DOM and posts the PNG back, so no OS permission is
  // needed. Only viable for SMALL content — the in-iframe responder refuses a
  // large document (which would block the main thread) by throwing, so this
  // degrades honestly to the no-image fallback for big artifacts like decks.
  if (options.iframeSelfCapture !== false && !options.toPng) {
    const iframe =
      typeof element.querySelector === "function"
        ? (element.querySelector("iframe") as HTMLIFrameElement | null)
        : null;
    if (iframe) {
      try {
        return await captureIframeSelfPng(iframe, options, capturedAt);
      } catch {
        // Fall through to the honest no-image fallback below.
      }
    }
  }

  // When the genuine screen-region capture is unavailable and we would otherwise
  // serialize the DOM with the default `html-to-image` path, the HTML preview's
  // sandboxed iframe cannot be rasterized — the result is a misleading blank
  // ("black") PNG that would be reported as a real capture. Degrade explicitly to
  // a no-image fallback so the annotation still carries its geometry + DOM-target
  // metadata and `buildVisualAnnotationHandoff` notes the screenshot is
  // unavailable, rather than staging a black thumbnail into chat. An injected
  // `options.toPng` (tests / a future faithful serializer) opts out of this guard.
  if (!options.toPng && elementContainsSandboxedIframe(element)) {
    const { width, height } = measureElement(element);
    return {
      ref: `htmlpreview-iframe-fallback:${capturedAt}`,
      width,
      height,
      capturedAt,
      captureStatus: "fallback",
      unavailableReason: "html-preview-iframe-not-serializable",
    };
  }

  const { width, height } = measureElement(element);
  const toPng = options.toPng ?? (await defaultToPng());
  const dataUrl = await toPng(element, {
    pixelRatio: options.pixelRatio ?? 2,
    cacheBust: true,
    backgroundColor: options.backgroundColor ?? getCanvasBgColor(),
    width,
    height,
    style: {
      overflow: "visible",
      width: `${width}px`,
      height: `${height}px`,
      maxHeight: "none",
    },
  });

  if (!isUsablePngDataUrl(dataUrl)) {
    throw new Error("Screenshot capture produced an empty PNG");
  }

  const invokeCommand = options.invokeCommand ?? defaultInvokeCommand;
  const persisted = await invokeCommand<PersistedCaptureResult>(
    "canvas_capture_screenshot",
    {
      imageDataUrl: dataUrl,
      width,
      height,
    },
  );

  if (!persisted.path || persisted.sizeBytes <= 0) {
    throw new Error("Screenshot capture did not persist a non-empty PNG");
  }

  return {
    ref: persisted.path,
    dataUrl,
    mimeType: "image/png",
    width: persisted.width || width,
    height: persisted.height || height,
    sizeBytes: persisted.sizeBytes,
    capturedAt,
    captureStatus: "captured",
  };
}
