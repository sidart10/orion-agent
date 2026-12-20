/**
 * CanvasPanel Component
 * Story 7.2: Canvas Panel Container
 * Story 7.13: Auto-save with debounce
 *
 * Mode-switching container that lazy-loads the correct editor,
 * reads/writes files from disk, and handles auto-save.
 *
 * Phase 2.2: Decomposed — header, code view, export hooks, and
 * File-backed editors and HTML artifact preview share the same panel shell.
 */

"use client";

import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { FileText, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { useCanvasStore, isBufferPath } from "@/stores/canvasStore";
import {
  readCanvasFile,
  writeCanvasFile,
  parseSpreadsheet,
} from "@/lib/canvas";
import type { WorkbookData } from "@/lib/canvas/spreadsheet-io";
import { extensionToShikiLang } from "@/lib/canvas/file-router";
import { logger } from "@/lib/logger";
import { useCanvasDropZone } from "@/hooks/useCanvasDropZone";
import type { EditorContentOutput, EditorFormat } from "./editors/TiptapEditor";
import CanvasTabBar from "./CanvasTabBar";
import { ToolPanelView } from "./ToolPanelView";
import { CanvasPanelHeader } from "./CanvasPanelHeader";
import {
  captureHtmlPreviewAnnotationSnapshot,
  captureImageWidgetAnnotationSnapshot,
} from "@/lib/canvas/visual-annotation";
import { captureVisualAnnotationElementPng } from "@/lib/canvas/visual-annotation-capture";
import type { CanvasFileState } from "@/types/canvas";
import { UniversalSelectionToolbar } from "./UniversalSelectionToolbar";
import { VisualAnnotationShell } from "./annotation/VisualAnnotationShell";
import { HtmlPreviewAnnotationLayer } from "./annotation/HtmlPreviewAnnotationLayer";
import { CanvasToolbar } from "./CanvasToolbar";
import { OrionImage } from "./widgets/OrionImage";
import { OrionVideo } from "./widgets/OrionVideo";
import { OrionAudio } from "./widgets/OrionAudio";

const TiptapEditor = lazy(() => import("./editors/TiptapEditor"));
const CodePreview = lazy(() => import("./editors/CodePreview"));
const SpreadsheetViewer = lazy(() => import("./editors/SpreadsheetViewer"));
const PdfPreview = lazy(() => import("./editors/PdfPreview"));
const FallbackPreview = lazy(() => import("./editors/FallbackPreview"));
const HtmlPreview = lazy(() => import("./editors/HtmlPreview"));
const PptxViewer = lazy(() => import("./editors/PptxViewer"));
import { VersionHistoryPanel } from "./editors/VersionHistoryPanel";

const AUTO_SAVE_DELAY_MS = 2000;

type ImageZoomMode = "fit" | "fill" | "actual";

const IMAGE_ZOOM_ORDER: ImageZoomMode[] = ["fit", "fill", "actual"];

const imageZoomLabel: Record<ImageZoomMode, string> = {
  fit: "Fit",
  fill: "Fill",
  actual: "Actual",
};

function ArtifactReviewToolbar({
  eyebrow,
  fileName,
  children,
}: {
  eyebrow: string;
  fileName: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-2 border-b border-orion-border bg-orion-bg-secondary/70 px-3 py-1.5">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <span className="text-[11px] font-medium uppercase text-orion-gold">
          {eyebrow}
        </span>
        <span className="min-w-0 truncate text-xs text-orion-fg-muted">
          {fileName}
        </span>
      </div>
      <div className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-1.5">
        {children}
      </div>
    </div>
  );
}

function ImageArtifactPreview({ file }: { file: CanvasFileState }) {
  const imageRef = useRef<HTMLImageElement>(null);
  const [zoomMode, setZoomMode] = useState<ImageZoomMode>("fit");
  const [isScreenshotCapturing, setIsScreenshotCapturing] = useState(false);

  const cycleZoom = useCallback(() => {
    setZoomMode((current) => {
      const idx = IMAGE_ZOOM_ORDER.indexOf(current);
      return IMAGE_ZOOM_ORDER[(idx + 1) % IMAGE_ZOOM_ORDER.length];
    });
  }, []);

  const imageClassName = useMemo(() => {
    if (zoomMode === "fill") return "h-full w-full object-cover";
    if (zoomMode === "actual") return "max-w-none object-contain";
    return "max-h-full max-w-full object-contain";
  }, [zoomMode]);

  const imageStyle = useMemo(
    () =>
      zoomMode === "actual"
        ? { maxHeight: "none" }
        : { maxHeight: "100%" },
    [zoomMode],
  );

  const handleScreenshot = useCallback(async () => {
    const image = imageRef.current;
    if (!image || isScreenshotCapturing) return;

    const didEnter = useCanvasStore.getState().enterVisualAnnotationMode({
      markKind: "box",
      intent: "stage",
    });
    if (!didEnter) return;

    setIsScreenshotCapturing(true);
    try {
      const screenshot = await captureImageWidgetAnnotationSnapshot(
        image,
        file.filePath,
      );
      useCanvasStore.getState().setVisualAnnotationScreenshot(screenshot);
    } catch (err) {
      logger.error("CanvasPanel: image screenshot capture failed", err);
    } finally {
      setIsScreenshotCapturing(false);
    }
  }, [file.filePath, isScreenshotCapturing]);

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="image-artifact-preview">
      <ArtifactReviewToolbar eyebrow="Image" fileName={file.fileName}>
        <CanvasToolbar
          onScreenshot={handleScreenshot}
          screenshotDisabled={isScreenshotCapturing}
          onZoom={cycleZoom}
          zoomLabel={imageZoomLabel[zoomMode]}
        />
      </ArtifactReviewToolbar>
      <div
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto bg-orion-bg p-6"
        data-testid="image-artifact-stage"
        data-zoom-mode={zoomMode}
      >
        <div
          className={cn(
            "relative flex h-full w-full items-center justify-center overflow-hidden border border-orion-border bg-orion-bg-secondary/70",
            zoomMode === "actual" && "overflow-auto",
          )}
        >
          <OrionImage
            src={file.filePath}
            alt={file.fileName}
            imageRef={imageRef}
            showActionBar={false}
            className={cn(
              "flex h-full w-full items-center justify-center",
              zoomMode === "actual" && "min-h-full min-w-full",
            )}
            imageClassName={imageClassName}
            imageStyle={imageStyle}
          />
        </div>
      </div>
    </div>
  );
}

function VideoArtifactPreview({ file }: { file: CanvasFileState }) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [isScreenshotCapturing, setIsScreenshotCapturing] = useState(false);

  const handleScreenshot = useCallback(async () => {
    const surface = surfaceRef.current;
    if (!surface || isScreenshotCapturing) return;

    const didEnter = useCanvasStore.getState().enterVisualAnnotationMode({
      markKind: "box",
      intent: "stage",
    });
    if (!didEnter) return;

    setIsScreenshotCapturing(true);
    try {
      const screenshot = await captureHtmlPreviewAnnotationSnapshot(surface, {
        hideChrome: true,
        capture: captureVisualAnnotationElementPng,
      });
      useCanvasStore.getState().setVisualAnnotationScreenshot(screenshot);
    } catch (err) {
      logger.error("CanvasPanel: video screenshot capture failed", err);
    } finally {
      setIsScreenshotCapturing(false);
    }
  }, [isScreenshotCapturing]);

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="video-artifact-preview">
      <ArtifactReviewToolbar eyebrow="Video" fileName={file.fileName}>
        <CanvasToolbar
          onScreenshot={handleScreenshot}
          screenshotDisabled={isScreenshotCapturing}
        />
      </ArtifactReviewToolbar>
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto bg-orion-bg p-6">
        <div
          ref={surfaceRef}
          className="relative flex w-full max-w-5xl items-center justify-center overflow-hidden border border-orion-border bg-orion-bg-secondary/70"
          data-testid="video-artifact-stage"
        >
          <OrionVideo
            src={file.filePath}
            controls
            className="max-h-full bg-black"
          />
          <HtmlPreviewAnnotationLayer
            surfaceRef={surfaceRef}
            surfaceKind="video"
            surfaceLabel="Video"
            testIdPrefix="video"
          />
        </div>
      </div>
    </div>
  );
}

function AudioArtifactPreview({ file }: { file: CanvasFileState }) {
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="audio-artifact-preview">
      <ArtifactReviewToolbar eyebrow="Audio" fileName={file.fileName}>
        <CanvasToolbar />
      </ArtifactReviewToolbar>
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-orion-bg p-6">
        <div className="w-full max-w-2xl" data-testid="audio-artifact-stage">
          <OrionAudio
            src={file.filePath}
            title={file.fileName}
            controls
            className="rounded-card border-orion-border bg-orion-bg-secondary/80"
          />
        </div>
      </div>
    </div>
  );
}

export interface CanvasPanelProps {
  onClose: () => void;
}

export function CanvasPanel({ onClose }: CanvasPanelProps) {
  const activeFile = useCanvasStore((s) => s.activeFile);
  const mode = useCanvasStore((s) => s.mode);
  const openTabs = useCanvasStore((s) => s.openTabs);
  const activeTabId = useCanvasStore((s) => s.activeTabId);
  const isDirty = useCanvasStore((s) => s.isDirty);
  const setDirty = useCanvasStore((s) => s.setDirty);
  const setEditorContent = useCanvasStore((s) => s.setEditorContent);
  const markSaved = useCanvasStore((s) => s.markSaved);
  const { dropRef, isDragOver } = useCanvasDropZone();

  const [fileContent, setFileContent] = useState<string>("");
  const [fileFormat, setFileFormat] = useState<EditorFormat>("text");
  const [workbookData, setWorkbookData] = useState<WorkbookData | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showVersionHistory, setShowVersionHistory] = useState(false);

  // Track latest content for auto-save
  const latestContentRef = useRef<EditorContentOutput | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Load file content when activeFile changes
  useEffect(() => {
    if (!activeFile) return;

    // Fix S8: Clear pending auto-save from previous file to prevent cross-file writes
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    latestContentRef.current = null;

    let cancelled = false;
    setError(null);

    // PDF and fallback modes handle their own loading (binary/metadata only)
    if (
      mode === "pdf" ||
      mode === "fallback" ||
      mode === "htmlpreview" ||
      mode === "presentation" ||
      mode === "image" ||
      mode === "video" ||
      mode === "audio"
    ) {
      setIsLoading(false);
      return;
    }

    // Buffer tabs have no backing file — content comes from pendingSetContent
    if (isBufferPath(activeFile.filePath)) {
      setIsLoading(false);
      return;
    }

    setIsLoading(true);

    // Spreadsheet mode: parse via ExcelJS/CSV parser into WorkbookData
    if (mode === "spreadsheet") {
      parseSpreadsheet(activeFile.filePath)
        .then((wb) => {
          if (cancelled) return;
          setWorkbookData(wb);
          setIsLoading(false);
        })
        .catch((err) => {
          if (cancelled) return;
          logger.error(
            "[CanvasPanel] Failed to parse spreadsheet:",
            activeFile.filePath,
            err,
          );
          const errMsg =
            err instanceof Error
              ? err.message
              : typeof err === "string"
                ? err
                : "Unknown error";
          setError(`Failed to open spreadsheet: ${errMsg}`);
          setIsLoading(false);
        });
      return () => {
        cancelled = true;
      };
    }

    readCanvasFile(activeFile.filePath)
      .then((result) => {
        if (cancelled) return;
        setFileContent(result.content);
        setFileFormat(result.format);
        setIsLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        logger.error(
          "[CanvasPanel] Failed to read file:",
          activeFile.filePath,
          err,
        );
        const errMsg =
          err instanceof Error
            ? err.message
            : typeof err === "string"
              ? err
              : "Unknown error";
        setError(`Failed to open file: ${errMsg}`);
        setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeFile?.filePath, mode]);

  // Save file to disk (skip for buffer tabs — no backing file)
  const saveFile = useCallback(
    async (content: EditorContentOutput) => {
      if (!activeFile) return;
      if (isBufferPath(activeFile.filePath)) return;

      setIsSaving(true);
      try {
        // Determine what format to write based on the file
        let output: string;
        switch (fileFormat) {
          case "markdown":
            output = content.markdown;
            break;
          case "html":
            output = content.html;
            break;
          case "text":
          default:
            output = content.text;
            break;
        }

        await writeCanvasFile(activeFile.filePath, output);
        markSaved();
      } catch (err) {
        logger.error("[CanvasPanel] Failed to save file:", err);
      } finally {
        setIsSaving(false);
      }
    },
    [activeFile, fileFormat, markSaved],
  );

  // Fix #2: Ref to latest saveFile so unmount cleanup always uses the current version
  const saveFileRef = useRef(saveFile);
  saveFileRef.current = saveFile;

  // Flush pending save + cleanup timer on unmount (TIGER-2: prevents data loss on breakpoint transition)
  useEffect(() => {
    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        // Fire-and-forget: save any dirty content before unmount
        if (latestContentRef.current) {
          saveFileRef.current(latestContentRef.current);
        }
      }
    };
  }, []); // Empty deps — cleanup runs only on true unmount

  // Handle editor content updates with debounced auto-save
  const handleEditorUpdate = useCallback(
    (content: EditorContentOutput) => {
      latestContentRef.current = content;
      setEditorContent(content.json);
      setDirty(true);

      // Debounced auto-save
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => {
        if (latestContentRef.current) {
          saveFile(latestContentRef.current);
        }
      }, AUTO_SAVE_DELAY_MS);
    },
    [setEditorContent, setDirty, saveFile],
  );

  // Manual save
  const handleManualSave = useCallback(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    if (latestContentRef.current) {
      saveFile(latestContentRef.current);
    }
  }, [saveFile]);

  // Story 1.9: Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Cmd+S: Save
      if (e.key === "s" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        handleManualSave();
        return;
      }
      // Cmd+W: Close canvas
      if (e.key === "w" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        onClose();
        return;
      }
      // Escape: Close canvas (only when editor is NOT focused)
      if (e.key === "Escape") {
        const proseMirror = document.querySelector(".ProseMirror");
        if (proseMirror && proseMirror.contains(document.activeElement)) {
          return; // Don't close if user is typing in editor
        }
        onClose();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [handleManualSave, onClose]);

  // ── Tool-panel tab (Track C2) ────────────────────────────────
  // When the active tab is a typed functional panel, render its body instead of
  // the artifact editors. Checked BEFORE the !activeFile guard + the mode-based
  // editor switch because a tool-panel tab carries a buffer:// activeFile + an
  // inert mode that would otherwise route to FallbackPreview. The rich panels
  // arrive in C3/C4/C5; C2 renders a typed stub.
  const activeTab = activeTabId
    ? openTabs.find((t) => t.id === activeTabId)
    : undefined;
  if (activeTab?.kind === "tool-panel" && activeTab.toolPanelType) {
    // Single tab-row chrome: no stacked CanvasPanelHeader.
    // The tab row carries launcher + fullscreen + close.
    return (
      <div className="h-full flex flex-col" data-testid="canvas-panel">
        <CanvasTabBar onClose={onClose} />
        <div className="relative flex-1 overflow-hidden">
          <ToolPanelView type={activeTab.toolPanelType} />
        </div>
      </div>
    );
  }

  // ── Empty state ──────────────────────────────────────────────
  if (!activeFile) {
    return (
      <div className="h-full flex flex-col" data-testid="canvas-panel">
        <CanvasTabBar onClose={onClose} />
        <div className="flex-1 flex items-center justify-center text-orion-fg-muted">
          <div className="text-center">
            <FileText className="w-8 h-8 mx-auto mb-3 opacity-40" />
            <p className="text-sm">This canvas is empty</p>
            <p className="text-xs mt-1 opacity-60 max-w-[280px]">
              Files, previews, and diffs Orion works on open here. Click a
              file in the sidebar, or ask Orion to create something.
            </p>
          </div>
        </div>
      </div>
    );
  }

  // ── Loading state ────────────────────────────────────────────
  if (isLoading) {
    return (
      <div className="h-full flex flex-col" data-testid="canvas-panel">
        <CanvasTabBar onClose={onClose} />
        <div className="flex-1 flex items-center justify-center">
          <Loader2 className="w-5 h-5 animate-spin text-orion-fg-muted" />
        </div>
      </div>
    );
  }

  // ── Error state ──────────────────────────────────────────────
  if (error) {
    return (
      <div className="h-full flex flex-col" data-testid="canvas-panel">
        <CanvasTabBar onClose={onClose} />
        <div className="flex-1 flex items-center justify-center px-6">
          <p className="text-sm text-center text-orion-error">{error}</p>
        </div>
      </div>
    );
  }

  // ── Editor ───────────────────────────────────────────────────
  // Derive entity info for version history from the active file path
  const isDocumentMode = mode === "document";
  const entityId = activeFile.filePath;
  const entityType = "page";

  return (
    <div className="h-full flex flex-col" data-testid="canvas-panel">
      <CanvasTabBar
        onClose={onClose}
        isDirty={isDirty}
        isSaving={isSaving}
        onSave={handleManualSave}
        onToggleHistory={
          isDocumentMode ? () => setShowVersionHistory((v) => !v) : undefined
        }
        showHistory={showVersionHistory}
      />
      <div className="relative flex-1 overflow-hidden flex">
        <div
          ref={dropRef}
          className={cn(
            "relative flex-1 overflow-hidden",
            isDragOver && "ring-2 ring-orion-gold ring-inset",
          )}
        >
          <UniversalSelectionToolbar />
          <Suspense
            fallback={
              <div className="flex-1 flex items-center justify-center h-full">
                <Loader2 className="w-5 h-5 animate-spin text-orion-fg-muted" />
              </div>
            }
          >
            {(mode === "document" || mode === "plaintext") && (
              <TiptapEditor
                initialContent={fileContent}
                format={fileFormat}
                onUpdate={handleEditorUpdate}
                placeholder="Start writing..."
              />
            )}
            {mode === "code" && (
              <CodePreview
                content={fileContent}
                language={extensionToShikiLang(activeFile.extension)}
              />
            )}
            {mode === "spreadsheet" && workbookData && (
              <SpreadsheetViewer workbookData={workbookData} />
            )}
            {mode === "pdf" && <PdfPreview filePath={activeFile.filePath} />}
            {mode === "htmlpreview" && (
              <HtmlPreview filePath={activeFile.filePath} />
            )}
            {mode === "presentation" && (
              <PptxViewer filePath={activeFile.filePath} />
            )}
            {mode === "image" && <ImageArtifactPreview file={activeFile} />}
            {mode === "video" && <VideoArtifactPreview file={activeFile} />}
            {mode === "audio" && <AudioArtifactPreview file={activeFile} />}
            {mode === "fallback" && (
              <FallbackPreview
                filePath={activeFile.filePath}
                fileName={activeFile.fileName}
                extension={activeFile.extension}
              />
            )}
          </Suspense>
          <VisualAnnotationShell />
        </div>
        {showVersionHistory && isDocumentMode && (
          <div className="w-[320px] shrink-0">
            <VersionHistoryPanel
              entityId={entityId}
              entityType={entityType}
              currentContent={latestContentRef.current?.markdown ?? fileContent}
              onRestore={(content) => {
                setFileContent(content);
                setShowVersionHistory(false);
              }}
              onClose={() => setShowVersionHistory(false)}
            />
          </div>
        )}
      </div>
    </div>
  );
}
