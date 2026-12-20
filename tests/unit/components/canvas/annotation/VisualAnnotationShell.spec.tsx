import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { VisualAnnotationShell } from "@/components/canvas/annotation/VisualAnnotationShell";
import { UniversalSelectionToolbar } from "@/components/canvas/UniversalSelectionToolbar";
import { ImageActionBar } from "@/components/canvas/widgets/ImageActionBar";
import { useCanvasStore } from "@/stores/canvasStore";
import { usePendingPromptStore } from "@/stores/pendingPromptStore";
import type { TextSelection } from "@/types/canvas-selection";

function resetStore() {
  useCanvasStore.getState().reset();
  usePendingPromptStore.getState().reset();
}

function enterHtmlAnnotation() {
  useCanvasStore.getState().openHtmlArtifact("<main>Preview</main>");
  expect(useCanvasStore.getState().enterVisualAnnotationMode()).toBe(true);
}

function enterImageAnnotation() {
  useCanvasStore.getState().openFile("/tmp/orion-image.png", "image");
  expect(useCanvasStore.getState().enterVisualAnnotationMode()).toBe(true);
}

describe("VisualAnnotationShell", () => {
  beforeEach(resetStore);

  it("does not render on a blank canvas", () => {
    expect(useCanvasStore.getState().enterVisualAnnotationMode()).toBe(false);

    render(<VisualAnnotationShell />);

    expect(screen.queryByTestId("visual-annotation-shell")).toBeNull();
  });

  it("does not render for document mode, preserving native Tiptap selection", () => {
    useCanvasStore.getState().openFile("/tmp/note.md", "document");
    expect(useCanvasStore.getState().enterVisualAnnotationMode()).toBe(false);

    render(<VisualAnnotationShell />);

    expect(screen.queryByTestId("visual-annotation-shell")).toBeNull();
  });

  it("renders for explicit htmlpreview annotation mode", () => {
    enterHtmlAnnotation();

    render(<VisualAnnotationShell />);

    expect(screen.getByTestId("visual-annotation-shell")).toBeInTheDocument();
    expect(
      screen.getByRole("toolbar", { name: "Annotation tools" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Select element")).toBeInTheDocument();
    expect(
      screen.getByRole("toolbar", { name: "Annotation actions" }),
    ).toBeInTheDocument();
  });

  it("renders for explicit image annotation mode without DOM selector pick", () => {
    enterImageAnnotation();

    render(<VisualAnnotationShell />);

    expect(screen.getByTestId("visual-annotation-shell")).toBeInTheDocument();
    expect(screen.getByText("Image")).toBeInTheDocument();
    expect(screen.queryByLabelText("Select element")).toBeNull();
  });

  it("provides keyboard focus and accessible names for icon tools", async () => {
    const user = userEvent.setup();
    enterHtmlAnnotation();

    render(<VisualAnnotationShell />);

    await user.tab();
    expect(screen.getByLabelText("Close annotation")).toHaveFocus();
    await user.tab();
    expect(screen.getByLabelText("Select element")).toHaveFocus();
    expect(screen.getByLabelText("Pen mark")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("uses reduced-motion-safe transition classes", () => {
    enterHtmlAnnotation();

    render(<VisualAnnotationShell />);

    expect(screen.getByTestId("visual-annotation-shell").className).toContain(
      "motion-reduce:transition-none",
    );
  });

  it("updates mark kind and note in annotation state", async () => {
    const user = userEvent.setup();
    enterHtmlAnnotation();

    render(<VisualAnnotationShell />);

    await user.click(screen.getByLabelText("Pen mark"));
    expect(useCanvasStore.getState().visualAnnotation).toMatchObject({
      status: "active",
      markKind: "pen",
    });

    await user.type(screen.getByLabelText("Annotation note"), "Tighten copy");
    const visualAnnotation = useCanvasStore.getState().visualAnnotation;
    expect(visualAnnotation.status).toBe("active");
    if (visualAnnotation.status !== "active") return;
    expect(visualAnnotation.draft?.note).toBe("Tighten copy");
    expect(visualAnnotation.draft?.markKind).toBe("pen");
    expect(visualAnnotation.draft?.intent).toBe("stage");
  });

  it("uses compact icon action controls and the OpenDesign-style note placeholder", () => {
    enterHtmlAnnotation();

    render(<VisualAnnotationShell />);

    expect(
      screen.getByRole("toolbar", { name: "Annotation actions" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Stage in chat composer")).toBeInTheDocument();
    expect(screen.getByLabelText("Queue for chat")).toBeInTheDocument();
    expect(screen.getByLabelText("Send to chat")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Add a note for this mark"))
      .toBeInTheDocument();
    expect(screen.queryByText("Stage")).toBeNull();
    expect(screen.queryByText("Send")).toBeNull();
    expect(screen.queryByText("Queue")).toBeNull();
  });

  it("submits staged annotations without auto-send once draft content exists", async () => {
    const user = userEvent.setup();
    enterHtmlAnnotation();

    render(<VisualAnnotationShell />);

    const stage = screen.getByLabelText("Stage in chat composer");
    expect(stage).toBeDisabled();

    await user.type(screen.getByLabelText("Annotation note"), "Tighten copy");
    expect(stage).not.toBeDisabled();
    await user.click(stage);

    const pending = usePendingPromptStore.getState().pending;
    expect(pending?.source).toBe("annotation");
    expect(pending?.autoSend).toBe(false);
    expect(pending?.message).toContain("[Staged visual annotation]");
    expect(pending?.message).toContain("Tighten copy");
    expect(useCanvasStore.getState().visualAnnotation).toEqual({
      status: "idle",
    });
  });

  it("queues annotations through the chat pending prompt path", async () => {
    const user = userEvent.setup();
    enterHtmlAnnotation();

    render(<VisualAnnotationShell />);

    await user.type(screen.getByLabelText("Annotation note"), "Queue this mark");
    await user.click(screen.getByLabelText("Queue for chat"));

    const pending = usePendingPromptStore.getState().pending;
    expect(pending?.source).toBe("annotation");
    expect(pending?.autoSend).toBe(true);
    expect(pending?.message).toContain("[Queued visual annotation]");
    expect(pending?.message).toContain("Queue this mark");
    expect(useCanvasStore.getState().visualAnnotation).toEqual({
      status: "idle",
    });
  });

  it("sends annotations directly to chat from the primary action", async () => {
    const user = userEvent.setup();
    enterHtmlAnnotation();

    render(<VisualAnnotationShell />);

    await user.type(screen.getByLabelText("Annotation note"), "Tighten copy");
    await user.click(screen.getByLabelText("Send to chat"));

    const pending = usePendingPromptStore.getState().pending;
    expect(pending?.source).toBe("annotation");
    expect(pending?.autoSend).toBe(true);
    expect(pending?.message).toContain("[Visual annotation]");
    expect(pending?.message).toContain("Tighten copy");
    expect(useCanvasStore.getState().visualAnnotation).toEqual({
      status: "idle",
    });
  });

  it("closes annotation mode without touching canvas document selection state", async () => {
    const user = userEvent.setup();
    enterHtmlAnnotation();

    const selection: TextSelection = {
      type: "text",
      sourceMode: "document",
      text: "native selection",
    };
    useCanvasStore.getState().setSelection(selection, {
      x: 1,
      y: 2,
      width: 3,
      height: 4,
    });

    render(<VisualAnnotationShell />);

    await user.click(screen.getByLabelText("Close annotation"));

    expect(useCanvasStore.getState().visualAnnotation).toEqual({
      status: "idle",
    });
    expect(useCanvasStore.getState().selection).toEqual(selection);
  });

  it("hides legacy selection toolbar while visual annotation mode is active", () => {
    enterHtmlAnnotation();
    useCanvasStore.getState().setSelection(
      { type: "text", text: "selected", sourceMode: "document" },
      { x: 100, y: 100, width: 120, height: 20 },
    );

    render(<UniversalSelectionToolbar />);

    expect(screen.queryByTestId("universal-selection-toolbar")).toBeNull();
  });

  it("hides image action bar while visual annotation mode is active", () => {
    enterImageAnnotation();

    render(<ImageActionBar src="/tmp/orion-image.png" persistent />);

    expect(screen.queryByTestId("image-action-bar")).toBeNull();
  });
});
