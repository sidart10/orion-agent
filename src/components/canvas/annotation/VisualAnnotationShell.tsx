"use client";

import {
  ListPlus,
  MessageSquarePlus,
  MousePointer2,
  PencilLine,
  SendHorizontal,
  SquareDashedMousePointer,
  StickyNote,
  X,
} from "lucide-react";
import type { ComponentType } from "react";
import { Button, Textarea } from "@/components/ui";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui";
import { useVisualAnnotationSubmit } from "@/hooks/useVisualAnnotationSubmit";
import { hasVisualAnnotationContent } from "@/lib/canvas/visual-annotation";
import { cn } from "@/lib/utils";
import { useCanvasStore } from "@/stores/canvasStore";
import type {
  VisualAnnotationIntent,
  VisualAnnotationMarkKind,
  VisualAnnotationSurfaceKind,
} from "@/types/canvas-annotation";

const markOptions: Array<{
  value: VisualAnnotationMarkKind;
  label: string;
  ariaLabel: string;
  icon: ComponentType<{ className?: string }>;
  htmlPreviewOnly?: boolean;
}> = [
  {
    value: "selector",
    label: "Select",
    ariaLabel: "Select element",
    icon: MousePointer2,
    htmlPreviewOnly: true,
  },
  {
    value: "box",
    label: "Box",
    ariaLabel: "Box mark",
    icon: SquareDashedMousePointer,
  },
  {
    value: "pen",
    label: "Pen",
    ariaLabel: "Pen mark",
    icon: PencilLine,
  },
  {
    value: "note",
    label: "Note",
    ariaLabel: "Note mark",
    icon: StickyNote,
  },
];

const actionOptions: Array<{
  value: VisualAnnotationIntent;
  label: string;
  icon: ComponentType<{ className?: string }>;
}> = [
  { value: "stage", label: "Stage in chat composer", icon: MessageSquarePlus },
  { value: "queue", label: "Queue for chat", icon: ListPlus },
  { value: "send", label: "Send to chat", icon: SendHorizontal },
];

function getSurfaceLabel(kind: VisualAnnotationSurfaceKind) {
  if (kind === "htmlpreview") return "Preview";
  if (kind === "video") return "Video";
  return "Image";
}

const dockGroupClass =
  "inline-flex h-9 shrink-0 items-center gap-0.5 rounded-card border border-orion-border bg-orion-bg-secondary px-1";

const dockIconButtonClass =
  "h-8 w-8 border border-transparent text-orion-fg-muted no-underline hover:bg-orion-gold/[0.04] hover:text-orion-fg hover:no-underline";

const activeDockIconButtonClass =
  "border-orion-gold/45 bg-orion-gold/[0.12] text-orion-gold hover:bg-orion-gold/[0.16] hover:text-orion-gold";

export function VisualAnnotationShell() {
  const visualAnnotation = useCanvasStore((s) => s.visualAnnotation);
  const setMarkKind = useCanvasStore((s) => s.setVisualAnnotationMarkKind);
  const setIntent = useCanvasStore((s) => s.setVisualAnnotationIntent);
  const setNote = useCanvasStore((s) => s.setVisualAnnotationNote);
  const exit = useCanvasStore((s) => s.exitVisualAnnotationMode);
  const submit = useVisualAnnotationSubmit();

  if (visualAnnotation.status !== "active") return null;

  const note = visualAnnotation.draft?.note ?? "";
  const canSubmit = hasVisualAnnotationContent(visualAnnotation);
  const submitWithIntent = (intent: VisualAnnotationIntent) => {
    setIntent(intent);
    submit();
  };
  const visibleMarkOptions = markOptions.filter(
    (option) =>
      !option.htmlPreviewOnly ||
      visualAnnotation.surface.kind === "htmlpreview",
  );

  return (
    <TooltipProvider delayDuration={250}>
      <div
        className="pointer-events-none absolute inset-x-3 bottom-3 z-40 flex justify-center"
        data-testid="visual-annotation-shell-root"
      >
        <section
          aria-label="Visual annotation composer"
          className={cn(
            "pointer-events-auto flex w-full max-w-[760px] flex-wrap items-center gap-1.5 rounded-card border border-orion-border bg-orion-bg/95 px-2 py-2 shadow-lg backdrop-blur-sm",
            "motion-safe:transition-opacity motion-safe:duration-100 motion-reduce:transition-none",
          )}
          data-visual-annotation-chrome="true"
          data-testid="visual-annotation-shell"
        >
          <span className="sr-only">
            {getSurfaceLabel(visualAnnotation.surface.kind)}
          </span>

          <Button
            type="button"
            size="icon"
            variant="tertiary"
            aria-label="Close annotation"
            title="Close"
            onClick={exit}
            className={cn(dockIconButtonClass, "shrink-0")}
            data-testid="annotation-close"
          >
            <X className="h-4 w-4" />
          </Button>

          <div
            role="toolbar"
            aria-label="Annotation tools"
            className={dockGroupClass}
          >
            {visibleMarkOptions.map((option) => {
              const Icon = option.icon;
              const active = visualAnnotation.markKind === option.value;
              return (
                <Tooltip key={option.value}>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      size="icon"
                      variant="tertiary"
                      aria-label={option.ariaLabel}
                      aria-pressed={active}
                      title={option.label}
                      onClick={() => setMarkKind(option.value)}
                      className={cn(
                        dockIconButtonClass,
                        active && activeDockIconButtonClass,
                      )}
                      data-testid={`annotation-tool-${option.value}`}
                    >
                      <Icon className="h-4 w-4" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top">{option.label}</TooltipContent>
                </Tooltip>
              );
            })}
          </div>

          <Textarea
            aria-label="Annotation note"
            placeholder="Add a note for this mark"
            value={note}
            onChange={(event) => setNote(event.currentTarget.value)}
            autoResize
            rows={1}
            className="order-last mt-1 h-9 min-h-9 max-h-24 min-w-[180px] flex-[1_1_240px] resize-none rounded-card border-orion-border bg-orion-bg-secondary px-3 py-2 text-xs leading-5 placeholder:text-orion-fg-subtle sm:order-none sm:mt-0"
            data-testid="annotation-note"
          />

          <div
            role="toolbar"
            aria-label="Annotation actions"
            className={dockGroupClass}
          >
            {actionOptions.map((option) => {
              const Icon = option.icon;
              const primary = option.value === "send";
              return (
                <Tooltip key={option.value}>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      size="icon"
                      variant={primary ? "default" : "tertiary"}
                      aria-label={option.label}
                      title={option.label}
                      disabled={!canSubmit}
                      onClick={() => submitWithIntent(option.value)}
                      className={cn(
                        primary
                          ? "h-8 w-8 rounded-card"
                          : dockIconButtonClass,
                      )}
                      data-testid={
                        primary ? "annotation-submit" : `annotation-action-${option.value}`
                      }
                    >
                      <Icon className="h-4 w-4" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top">{option.label}</TooltipContent>
                </Tooltip>
              );
            })}
          </div>
        </section>
      </div>
    </TooltipProvider>
  );
}

export default VisualAnnotationShell;
