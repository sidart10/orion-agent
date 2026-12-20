/**
 * ChatInputEditor — Tiptap wrapper for chat input
 *
 * Minimal editor: Document + Paragraph + Text + Placeholder + CommandChipNode.
 * No headings, lists, code blocks, tables, images, or toolbar.
 * Single-paragraph mode (Enter sends, does not create new paragraphs).
 */

"use client";

import {
  forwardRef,
  useImperativeHandle,
  useEffect,
  useRef,
  useCallback,
} from "react";
import { useEditor, EditorContent, type Editor } from "@tiptap/react";
import { Extension } from "@tiptap/core";
import Document from "@tiptap/extension-document";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import HardBreak from "@tiptap/extension-hard-break";
import Placeholder from "@tiptap/extension-placeholder";
import { CommandChipNode } from "./extensions/command-chip-node";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ChatInputEditorHandle {
  /** Get plain text content (excluding chip text) */
  getText(): string;
  /** Get the first chip's command label, or null if no chip */
  getChipCommand(): string | null;
  /** Insert a command chip at the current cursor position */
  insertChip(label: string): void;
  /** Replace the /word at cursor with a chip (for mid-text slash commands) */
  replaceSlashWordWithChip(label: string): void;
  /** Serialize editor content for sending: extracts first chip, composes /cmd text */
  serialize(): string;
  /** Clear all editor content */
  clear(): void;
  /** Focus the editor */
  focus(): void;
  /** Check if editor is empty (no text, no chips) */
  isEmpty(): boolean;
  /** Set editor content from plain text string */
  setContent(text: string): void;
  /** Whether editor has a chip inserted */
  hasChip(): boolean;
  /** Get the word at the cursor position (for autocomplete trigger detection) */
  getCurrentWord(): string;
}

export interface ChatInputEditorProps {
  /** Whether the editor is disabled */
  disabled?: boolean;
  /** Placeholder text */
  placeholder?: string;
  /** Callback for paste events (for image paste handling) */
  onPaste?: (event: ClipboardEvent) => void;
  /** Callback for keydown events (for autocomplete navigation) */
  onKeyDown?: (event: KeyboardEvent) => boolean;
  /** Called when editor content changes (for autocomplete trigger) */
  onUpdate?: (text: string, hasChip: boolean, currentWord: string) => void;
}

// ---------------------------------------------------------------------------
// Extensions
// ---------------------------------------------------------------------------

/** Prevent Enter from creating new paragraphs — handled by onKeyDown which sends the message */
const SingleParagraph = Extension.create({
  name: "singleParagraph",
  addKeyboardShortcuts() {
    return {
      Enter: () => true,
    };
  },
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface TiptapJSON {
  type?: string;
  content?: TiptapJSON[];
  text?: string;
  attrs?: Record<string, unknown>;
}

function extractFromJSON(json: TiptapJSON): {
  chipLabel: string | null;
  textParts: string[];
} {
  let chipLabel: string | null = null;
  const textParts: string[] = [];

  for (const paragraph of json.content ?? []) {
    for (const node of paragraph.content ?? []) {
      if (node.type === "commandChip" && !chipLabel) {
        chipLabel = node.attrs?.label as string;
      } else if (node.type === "text") {
        textParts.push(node.text ?? "");
      }
    }
  }

  return { chipLabel, textParts };
}

/**
 * Extract the word at the cursor position from the editor.
 * Walks backward from cursor to find the last space/start, then returns the word.
 * Used for mid-text slash command trigger detection.
 */
function getWordAtCursor(editor: Editor | null): string {
  if (!editor) return "";
  const { from } = editor.state.selection;
  // Get the text content of the current text block
  const $pos = editor.state.doc.resolve(from);
  const textBefore = $pos.parent.textBetween(
    0,
    $pos.parentOffset,
    undefined,
    "\ufffc",
  );
  // Find the last word (from last space to cursor)
  const lastSpaceIdx = textBefore.lastIndexOf(" ");
  return textBefore.slice(lastSpaceIdx + 1);
}

/**
 * Find the range of the /word at cursor for replacement.
 * Returns { from, to } in document coordinates, or null if no /word found.
 */
function findSlashWordRange(
  editor: Editor | null,
): { from: number; to: number } | null {
  if (!editor) return null;
  const { from } = editor.state.selection;
  const $pos = editor.state.doc.resolve(from);
  const textBefore = $pos.parent.textBetween(
    0,
    $pos.parentOffset,
    undefined,
    "\ufffc",
  );
  const lastSpaceIdx = textBefore.lastIndexOf(" ");
  const word = textBefore.slice(lastSpaceIdx + 1);
  if (!word.startsWith("/")) return null;

  // Convert parent offset to document position
  const wordStart = from - word.length;
  return { from: wordStart, to: from };
}

/**
 * Find the range of the @word at cursor for replacement.
 * Returns { from, to } in document coordinates, or null if no @word found.
 * Same logic as findSlashWordRange but keyed on the `@` trigger.
 */
function findMentionWordRange(
  editor: Editor | null,
): { from: number; to: number } | null {
  if (!editor) return null;
  const { from } = editor.state.selection;
  const $pos = editor.state.doc.resolve(from);
  const textBefore = $pos.parent.textBetween(
    0,
    $pos.parentOffset,
    undefined,
    "\ufffc",
  );
  const lastSpaceIdx = textBefore.lastIndexOf(" ");
  const word = textBefore.slice(lastSpaceIdx + 1);
  if (!word.startsWith("@")) return null;

  const wordStart = from - word.length;
  return { from: wordStart, to: from };
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export const ChatInputEditor = forwardRef<
  ChatInputEditorHandle,
  ChatInputEditorProps
>(function ChatInputEditor(
  {
    disabled,
    placeholder = "Ask anything…",
    onPaste,
    onKeyDown,
    onUpdate,
  },
  ref,
) {
  const onKeyDownRef = useRef(onKeyDown);
  onKeyDownRef.current = onKeyDown;

  const onPasteRef = useRef(onPaste);
  onPasteRef.current = onPaste;

  const onUpdateRef = useRef(onUpdate);
  onUpdateRef.current = onUpdate;

  const editor = useEditor({
    shouldRerenderOnTransaction: false,
    immediatelyRender: false,
    // Start in the correct editability state (the effect below only syncs
    // *changes*) so a `disabled` editor mounts as contenteditable=false with no
    // editable flash — e.g. when queueOverflow disables the composer.
    editable: !disabled,
    extensions: [
      Document,
      Paragraph,
      Text,
      HardBreak,
      Placeholder.configure({ placeholder }),
      CommandChipNode,
      SingleParagraph,
    ],
    editorProps: {
      attributes: {
        "aria-label": "Chat input",
        "data-testid": "chat-input",
        role: "textbox",
        class: [
          "bg-transparent outline-none",
          "py-2 pl-2.5 pr-1.5 text-[13px] leading-relaxed",
          "text-orion-fg",
          "min-h-[1lh] max-h-[200px] overflow-y-auto custom-scrollbar",
          "whitespace-pre-wrap break-words",
        ].join(" "),
      },
      handleKeyDown: (_view, event) => {
        return onKeyDownRef.current?.(event) ?? false;
      },
      handlePaste: (_view, event) => {
        onPasteRef.current?.(event as unknown as ClipboardEvent);
        // Return false so Tiptap still handles text paste normally
        // The onPaste handler calls preventDefault() for image pastes
        return false;
      },
    },
    onUpdate: ({ editor: ed }) => {
      const json = ed.getJSON() as TiptapJSON;
      const { chipLabel, textParts } = extractFromJSON(json);
      const text = textParts.join("").trim();
      const currentWord = getWordAtCursor(ed);
      onUpdateRef.current?.(text, chipLabel !== null, currentWord);
    },
  });

  // Disabled state
  useEffect(() => {
    if (editor) {
      editor.setEditable(!disabled);
    }
  }, [editor, disabled]);

  // Fire onUpdate after editor initializes (drain queued content)
  const initFiredRef = useRef(false);
  useEffect(() => {
    if (editor && !initFiredRef.current) {
      initFiredRef.current = true;
      // Signal that editor is ready
      onUpdateRef.current?.("", false, "");
    }
  }, [editor]);

  // Imperative handle
  const getText = useCallback((): string => {
    if (!editor) return "";
    const json = editor.getJSON() as TiptapJSON;
    const { textParts } = extractFromJSON(json);
    return textParts.join("").trim();
  }, [editor]);

  const getChipCommand = useCallback((): string | null => {
    if (!editor) return null;
    const json = editor.getJSON() as TiptapJSON;
    const { chipLabel } = extractFromJSON(json);
    return chipLabel;
  }, [editor]);

  const hasChipFn = useCallback((): boolean => {
    return getChipCommand() !== null;
  }, [getChipCommand]);

  const serialize = useCallback((): string => {
    if (!editor) return "";
    const json = editor.getJSON() as TiptapJSON;
    // Walk document nodes in order, preserving original position of chip
    const parts: string[] = [];
    for (const paragraph of json.content ?? []) {
      for (const node of paragraph.content ?? []) {
        if (node.type === "commandChip") {
          parts.push(`/${node.attrs?.label as string}`);
        } else if (node.type === "text") {
          parts.push(node.text ?? "");
        }
      }
    }
    return parts.join("").trim();
  }, [editor]);

  useImperativeHandle(
    ref,
    () => ({
      getText,
      getChipCommand,
      insertChip(label: string) {
        editor?.commands.insertCommandChip(label);
      },
      replaceSlashWordWithChip(label: string) {
        if (!editor) return;
        const range = findSlashWordRange(editor);
        if (range) {
          // Delete the /word and insert chip in its place
          const cleanLabel = label.startsWith("/") ? label.slice(1) : label;
          editor
            .chain()
            .deleteRange(range)
            .insertContent({
              type: "commandChip",
              attrs: { label: cleanLabel },
            })
            .run();
        } else {
          // Fallback: just insert at cursor
          editor.commands.insertCommandChip(label);
        }
      },
      serialize,
      clear() {
        editor?.commands.clearContent();
      },
      focus() {
        editor?.commands.focus();
      },
      isEmpty() {
        return editor?.isEmpty ?? true;
      },
      setContent(text: string) {
        editor?.commands.setContent(text ? `<p>${text}</p>` : "");
      },
      hasChip: hasChipFn,
      getCurrentWord() {
        return getWordAtCursor(editor);
      },
    }),
    [editor, getText, getChipCommand, serialize, hasChipFn],
  );

  return <EditorContent editor={editor} className="flex-1 min-w-0" />;
});
