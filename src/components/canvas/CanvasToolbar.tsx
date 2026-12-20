"use client";

/**
 * CanvasToolbar — visual-editor controls for the canvas iframe (IMPL-025).
 *
 * Hosts the compact HTML preview control plane: viewport sizing, compare mode,
 * annotation entry, note staging, and element-pick mode. The pointer button
 * still follows Cursor's visual-editor pattern: on supported HTML preview
 * surfaces, it arms pick mode, after which hovering an element in the rendered
 * artifact highlights it and a click freezes the selection and forwards it to
 * the agent via the OrionBridge `selection.select` endpoint.
 *
 * This component is intentionally thin: it requests `canvasStore.togglePickMode`.
 * The store gates that request through `visualAnnotation` so blank canvases and
 * Tiptap documents cannot arm pointer selection. The bridge plumbing (pushing
 * the toggle into the iframe + receiving the captured selection) lives in
 * `HtmlPreview` — the toolbar never talks to the iframe directly. Keyboard
 * parity (Cmd+Shift+C) is wired in `KeyboardShortcutProvider`, which calls the
 * same `togglePickMode` action.
 *
 * Design: per `orion-component-standards.md` this uses the `<Button>` design
 * system component (NEVER a raw button element) and Orion tokens only (no raw
 * Tailwind colors, no theme-variant prefixes). Active tools use a quiet gold
 * tint so the chrome reads as one grouped preview surface, not a pile of CTAs.
 */

import {
  Camera,
  Columns3,
  MessageSquare,
  MessagesSquare,
  Monitor,
  MousePointer2,
  PencilLine,
  Smartphone,
  SquareDashedMousePointer,
  Tablet,
  ZoomIn,
} from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import {
  Button,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui";
import { cn } from "@/lib/utils";
import { resolveCanvasArtifactSurface } from "@/lib/canvas/artifact-surface";
import { useCanvasStore } from "@/stores/canvasStore";
import type { VisualAnnotationViewportMode } from "@/types/canvas-annotation";

export interface CanvasToolbarProps {
  /** Optional extra classes for the wrapping control group. */
  className?: string;
  onScreenshot?: () => void;
  screenshotDisabled?: boolean;
  onZoom?: () => void;
  zoomLabel?: string;
  zoomDisabled?: boolean;
}

type HtmlPreviewViewportMode = Extract<
  VisualAnnotationViewportMode,
  "desktop" | "tablet" | "mobile"
>;

const viewportButtons: Array<{
  mode: HtmlPreviewViewportMode;
  label: string;
  icon: ComponentType<{ className?: string }>;
}> = [
  { mode: "desktop", label: "Desktop preview", icon: Monitor },
  { mode: "tablet", label: "Tablet preview", icon: Tablet },
  { mode: "mobile", label: "Mobile preview", icon: Smartphone },
];

const chromeGroupClass =
  "rounded-pill inline-flex h-8 items-center gap-0.5 border border-orion-border/80 bg-orion-bg-secondary/85 px-1 shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]";

const chromeButtonClass =
  "rounded-pill h-7 w-7 border border-transparent text-orion-fg-muted no-underline hover:bg-orion-gold/[0.08] hover:text-orion-fg hover:no-underline";

const activeChromeButtonClass =
  "border-orion-gold/45 bg-orion-gold/[0.16] text-orion-gold shadow-[0_0_0_1px_rgba(212,175,55,0.08)] hover:bg-orion-gold/[0.20] hover:text-orion-gold";

function ToolbarIconButton({
  label,
  active,
  disabled,
  children,
  onClick,
  testId,
  action,
  title = label,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  children: ReactNode;
  onClick: () => void;
  testId?: string;
  action?: string;
  title?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="icon"
          variant="tertiary"
          onClick={(event) => {
            if (disabled) {
              event.preventDefault();
              return;
            }
            onClick();
          }}
          aria-pressed={active}
          aria-disabled={disabled}
          aria-label={label}
          title={title}
          className={cn(
            chromeButtonClass,
            active && activeChromeButtonClass,
            disabled && "opacity-45 hover:bg-transparent hover:text-orion-fg-muted",
          )}
          data-canvas-action={action}
          data-active={active ? "true" : "false"}
          data-disabled={disabled ? "true" : "false"}
          data-testid={testId}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{title}</TooltipContent>
    </Tooltip>
  );
}

export function CanvasToolbar({
  className,
  onScreenshot,
  screenshotDisabled,
  onZoom,
  zoomLabel = "100%",
  zoomDisabled,
}: CanvasToolbarProps) {
  const mode = useCanvasStore((s) => s.mode);
  const activeFile = useCanvasStore((s) => s.activeFile);
  const pickModeActive = useCanvasStore((s) => s.pickModeActive);
  const togglePickMode = useCanvasStore((s) => s.togglePickMode);
  const visualAnnotation = useCanvasStore((s) => s.visualAnnotation);
  const enterVisualAnnotationMode = useCanvasStore(
    (s) => s.enterVisualAnnotationMode,
  );
  const viewportMode = useCanvasStore((s) => s.htmlPreviewViewportMode);
  const compareMode = useCanvasStore((s) => s.htmlPreviewCompareMode);
  const setViewportMode = useCanvasStore((s) => s.setHtmlPreviewViewportMode);
  const setCompareMode = useCanvasStore((s) => s.setHtmlPreviewCompareMode);
  const annotationActive =
    visualAnnotation.status === "active" &&
    visualAnnotation.markKind === "box";
  const commentActive =
    visualAnnotation.status === "active" &&
    visualAnnotation.markKind === "note";
  const editActive =
    visualAnnotation.status === "active" &&
    visualAnnotation.markKind === "pen";
  const screenshotActive =
    visualAnnotation.status === "active" &&
    Boolean(visualAnnotation.draft?.screenshot ?? visualAnnotation.screenshot);
  const surface = resolveCanvasArtifactSurface({
    mode,
    activeFile,
  });
  const unavailableTitle = surface.unavailableReason;
  const canCaptureScreenshot =
    surface.supportsScreenshot && Boolean(onScreenshot) && !screenshotDisabled;
  const canComment = surface.supportsComment;
  const canMark = surface.supportsMark;
  const canEdit = surface.supportsEdit;
  const canSelect = surface.supportsSelect;
  const canZoom =
    surface.supportsZoom && Boolean(onZoom) && !zoomDisabled;

  return (
    <TooltipProvider delayDuration={250}>
      <div
        className={cn("flex flex-wrap items-center justify-end gap-1.5", className)}
        data-testid="canvas-toolbar"
      >
        {surface.supportsViewportControls && (
          <div
            className={chromeGroupClass}
            role="toolbar"
            aria-label="Preview viewport"
            data-testid="preview-viewport-controls"
          >
            {viewportButtons.map(({ mode, label, icon: Icon }) => {
              const active = viewportMode === mode;
              return (
                <ToolbarIconButton
                  key={mode}
                  label={label}
                  active={active}
                  onClick={() => setViewportMode(mode)}
                  action={`viewport-${mode}`}
                  testId={`preview-viewport-${mode}`}
                >
                  <Icon className="h-4 w-4" />
                </ToolbarIconButton>
              );
            })}
            <span
              aria-hidden="true"
              className="mx-1 h-3.5 w-px bg-orion-border/70"
            />
            <ToolbarIconButton
              label="Compare preview sizes"
              active={compareMode}
              disabled={!surface.supportsCompare}
              onClick={() => setCompareMode(!compareMode)}
              action="viewport-compare"
              testId="preview-viewport-compare"
              title={
                surface.supportsCompare
                  ? "Compare preview sizes"
                  : unavailableTitle
              }
            >
              <Columns3 className="h-4 w-4" />
            </ToolbarIconButton>
          </div>
        )}
        <div
          className={chromeGroupClass}
          role="toolbar"
          aria-label="Preview review tools"
          data-testid="preview-annotation-tools"
        >
          <ToolbarIconButton
            label="Screenshot"
            active={screenshotActive}
            disabled={!canCaptureScreenshot}
            onClick={() => onScreenshot?.()}
            action="screenshot"
            testId="preview-screenshot"
            title={
              canCaptureScreenshot
                ? "Capture preview screenshot"
                : surface.supportsScreenshot
                  ? "Screenshot capture is unavailable"
                  : unavailableTitle
            }
          >
            <Camera className="h-4 w-4" />
          </ToolbarIconButton>
          <ToolbarIconButton
            label="Comment"
            active={commentActive}
            disabled={!canComment}
            onClick={() =>
              canComment &&
              enterVisualAnnotationMode({ markKind: "note", intent: "stage" })
            }
            action="comment"
            testId="preview-comment"
            title={canComment ? "Comment" : unavailableTitle}
          >
            <MessageSquare className="h-4 w-4" />
          </ToolbarIconButton>
          <ToolbarIconButton
            label="Mark"
            active={annotationActive}
            disabled={!canMark}
            onClick={() =>
              canMark &&
              enterVisualAnnotationMode({ markKind: "box", intent: "stage" })
            }
            action="mark"
            testId="preview-mark"
            title={canMark ? "Mark" : unavailableTitle}
          >
            <SquareDashedMousePointer className="h-4 w-4" />
          </ToolbarIconButton>
          <ToolbarIconButton
            label="Edit"
            active={editActive}
            disabled={!canEdit}
            onClick={() =>
              canEdit &&
              enterVisualAnnotationMode({ markKind: "pen", intent: "stage" })
            }
            action="edit"
            testId="preview-edit"
            title={canEdit ? "Edit" : unavailableTitle}
          >
            <PencilLine className="h-4 w-4" />
          </ToolbarIconButton>
          <ToolbarIconButton
            label="Select"
            active={pickModeActive}
            disabled={!canSelect}
            onClick={() => canSelect && togglePickMode()}
            action="select"
            testId="preview-select"
            title={
              canSelect
                ? "Select element (Cmd+Shift+C)"
                : "Element selection is only available for HTML previews"
            }
          >
            <MousePointer2 className="h-4 w-4" />
          </ToolbarIconButton>
          <span
            aria-hidden="true"
            className="mx-1 h-3.5 w-px bg-orion-border/70"
          />
          <ToolbarIconButton
            label="Comments (0)"
            disabled
            onClick={() => undefined}
            action="comments"
            testId="preview-comments"
            title="Comments panel is not wired in this T2 slice"
          >
            <MessagesSquare className="h-4 w-4" />
          </ToolbarIconButton>
          <ToolbarIconButton
            label={zoomLabel}
            disabled={!canZoom}
            onClick={() => canZoom && onZoom?.()}
            action="zoom"
            testId="preview-zoom"
            title={
              canZoom
                ? "Change artifact zoom"
                : surface.supportsZoom
                  ? "Zoom is unavailable right now"
                  : "Zoom is not available for this artifact"
            }
          >
            <ZoomIn className="h-4 w-4" />
          </ToolbarIconButton>
        </div>
      </div>
    </TooltipProvider>
  );
}

export default CanvasToolbar;
