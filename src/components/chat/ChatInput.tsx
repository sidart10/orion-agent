/**
 * ChatInput Component
 * Story 1.5: Main Chat Column
 * Story 1.15: Global Keyboard Shortcuts
 *
 * Fixed input area at the bottom of the chat column.
 * Uses Tiptap-based ChatInputEditor with inline command chip support.
 *
 * Acceptance Criteria:
 * - AC#3: Fixed input area at the bottom for future chat input
 * - Story 1.15 AC#4: Enter sends message (Shift+Enter falls through for newline)
 *
 * Styling:
 * - Editorial Luxury: 0px border-radius
 * - 2px gold outline on focus with 2px offset
 *
 * Accessibility:
 * - aria-label="Chat input" for screen readers
 * - Keyboard focusable
 */

'use client';

import {
  useState,
  useRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  type CSSProperties,
} from 'react';
import { cn } from '@/lib/utils';
import { CommandAutocomplete } from './CommandAutocomplete';
import { useCommandAutocomplete } from '@/hooks/useCommandAutocomplete';
import { useAttachmentStore, type Attachment } from '@/stores/attachmentStore';
import { addAttachmentsWithToast } from '@/lib/attachments';
import Link from 'next/link';
import {
  useChatSettingsStore,
  getModelLabel as getModelLabelFn,
  getModelDescription,
} from '@/stores/chatSettingsStore';
import { useAvailableModels } from '@/hooks/useAvailableModels';
import { getContextLimit, modelSupportsAttachments } from '@/lib/models';
import { useOllamaStore } from '@/stores/ollamaStore';
import { FilePickerButton } from './FilePickerButton';
import { FilePreviewChip } from './FilePreviewChip';
import type { ContentBlockParam } from '@/lib/sdk/content-blocks';
import { usePendingPromptStore, type PendingPrompt } from '@/stores/pendingPromptStore';
import { toast } from 'sonner';
import { ChatInputEditor, type ChatInputEditorHandle } from './ChatInputEditor';
import { AgentPrefixPill } from './AgentPrefixPill';
import { CanvasSelectionChip } from './CanvasSelectionChip';
import { CaptureLinkChip } from './CaptureLinkChip';
import { ContextCircle } from './ContextCircle';
import { EffortControl } from './EffortControl';
import { ModeControl } from './ModeControl';
import { ProjectControl } from './ProjectControl';
import { MenuShell, MenuItem, useDropDirection } from './ComposerMenu';
import type { ContextTokenBreakdown } from './ContextUsageBar';
import {
  parseVisualAnnotationContent,
  VisualAnnotationPreview,
  type ParsedVisualAnnotation,
} from './VisualAnnotationPreview';
import { useCanvasStore } from '@/stores/canvasStore';
import { buildSelectionContextBlock } from '@/lib/sdk/streaming-session';

/**
 * Stable empty fallback for the per-conversation attachments selector —
 * a fresh `[]` per render would defeat zustand's referential-equality check
 * and re-render on every store change.
 */
const EMPTY_ATTACHMENTS: readonly Attachment[] = Object.freeze([]);

/** Compact context-window label for the model menu (1M / 200K). */
function formatCtxWindow(n: number): string {
  if (n >= 1_000_000) return `${Number((n / 1_000_000).toFixed(1).replace(/\.0$/, ''))}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return `${n}`;
}

function visualAnnotationPrompt(prompt: PendingPrompt | null | undefined): PendingPrompt | null {
  if (prompt?.source !== 'annotation') return null;
  return parseVisualAnnotationContent(prompt.message) ? prompt : null;
}

/**
 * Return the single http(s) URL in `text` when that's all it is (one token,
 * valid URL) — the trigger for the R3 "Save to Resources" capture offer. A URL
 * embedded in a longer paste is NOT offered (the user is writing a message, not
 * capturing a link).
 */
function extractCaptureUrl(text: string): string | null {
  const t = text.trim();
  if (!t || /\s/.test(t)) return null;
  if (!/^https?:\/\//i.test(t)) return null;
  try {
    new URL(t);
    return t;
  } catch {
    return null;
  }
}

export interface ChatInputProps {
  /** CSS class overrides */
  className?: string;
  /** Callback when message is sent. If not provided, just clears the input. */
  onSend?: (message: string, contentBlocks?: ContentBlockParam[]) => void;
  /** Whether input is disabled (e.g., during send/streaming) */
  disabled?: boolean;
  /** Conversation ID for attachment store scoping */
  conversationId?: string;
  /** Disable slash command autocomplete (e.g., on landing page where no session exists) */
  disableAutocomplete?: boolean;
  /** Whether the agent is currently streaming/working */
  isStreaming?: boolean;
  /** Callback to cancel the current streaming operation */
  onCancel?: () => void;
  /** Context window usage (input tokens of the live turn) — drives the ctrl-row ContextCircle */
  contextInputTokens?: number;
  /** Per-category token breakdown for the context popup */
  contextTokenBreakdown?: ContextTokenBreakdown | null;
  /** Editor placeholder copy (defaults to the chat surface's standard line) */
  placeholder?: string;
  /**
   * Optional external seed that PRE-FILLS the composer WITHOUT sending
   * (command-center "stage-not-send": the click stages context, the user owns
   * the send — AI-WITH-YOU). Applied once per distinct non-empty value; never
   * clobbers text the user is actively typing. No-op when undefined/empty.
   */
  initialText?: string;
}

export function ChatInput({
  className,
  onSend,
  disabled,
  conversationId,
  disableAutocomplete,
  isStreaming,
  onCancel,
  contextInputTokens = 0,
  contextTokenBreakdown = null,
  placeholder = 'Ask anything…',
  initialText,
}: ChatInputProps) {
  const editorRef = useRef<ChatInputEditorHandle>(null);
  const pendingPrefilledRef = useRef(false);
  // Stage-not-send seed guard: the last initialText value applied to the editor,
  // so each distinct non-empty seed is applied exactly once (and live user edits
  // are never overwritten on re-render).
  const lastAppliedInitialText = useRef<string | undefined>(undefined);
  // Hidden file input for the inline "+" affordance inside the input shell
  const plusInputRef = useRef<HTMLInputElement>(null);
  // Track text for autocomplete reactivity
  const [inputText, setInputText] = useState('');
  const [currentWord, setCurrentWord] = useState('');
  const [hasChip, setHasChip] = useState(false);
  // R3: a pasted bare link offered for one-click capture to Resources (null = none).
  const [captureUrl, setCaptureUrl] = useState<string | null>(null);
  const [pendingAnnotationPreview, setPendingAnnotationPreview] =
    useState<ParsedVisualAnnotation | null>(null);
  const [pendingAnnotationBlocks, setPendingAnnotationBlocks] = useState<
    ContentBlockParam[] | undefined
  >(undefined);
  // Queue content for async editor init (immediatelyRender: false)
  const pendingContentRef = useRef<string | null>(null);
  const pendingAnnotationPromptRef = useRef<PendingPrompt | null>(null);

  // Attachment conversation scope
  const convId = conversationId || 'default';

  // Pending prompt pre-fill (Universal Selection Toolbar + Automations)
  const pendingPrompt = usePendingPromptStore((s) => s.pending);

  // IMPL-026: captured visual-editor element pick. When non-null, render the
  // CanvasSelectionChip above the composer and prepend a structured
  // <canvas_selection> block to the next outgoing message.
  const lastSelection = useCanvasStore((s) => s.lastSelection);
  const clearLastSelection = useCanvasStore((s) => s.clearLastSelection);

  useEffect(() => {
    if (pendingPrompt) {
      const annotationPreview =
        pendingPrompt.source === 'annotation'
          ? parseVisualAnnotationContent(pendingPrompt.message)
          : null;
      const visibleMessage = annotationPreview?.copyText ?? pendingPrompt.message;

      if (editorRef.current) {
        editorRef.current.setContent(visibleMessage);
      } else {
        pendingContentRef.current = visibleMessage;
      }
      pendingPrefilledRef.current = true;
      pendingAnnotationPromptRef.current = annotationPreview ? pendingPrompt : null;
      setPendingAnnotationPreview(annotationPreview);
      setPendingAnnotationBlocks(annotationPreview ? pendingPrompt.contentBlocks : undefined);

      // Inject normal pending content blocks into the attachment store. Visual
      // annotations render their own preview and keep blocks in the hidden
      // pending prompt so the composer never shows duplicate selection chips.
      if (!annotationPreview && pendingPrompt.contentBlocks?.length) {
        const attachStore = useAttachmentStore.getState();
        for (const block of pendingPrompt.contentBlocks) {
          attachStore.injectContentBlock(convId, block, 'selection.png');
        }
      }
      editorRef.current?.focus();
    } else if (pendingPrefilledRef.current) {
      pendingPrefilledRef.current = false;
      pendingAnnotationPromptRef.current = null;
      setPendingAnnotationPreview(null);
      setPendingAnnotationBlocks(undefined);
      editorRef.current?.clear();
    }
  }, [pendingPrompt, convId]);

  // Stage-not-send: seed the composer from an external `initialText` once per
  // distinct non-empty value (mirrors the pendingPrompt seed path). Never
  // auto-sends; deliberately excludes `inputText` from deps so live typing is
  // never clobbered on re-render.
  useEffect(() => {
    if (!initialText || initialText === lastAppliedInitialText.current) return;
    if (editorRef.current) {
      editorRef.current.setContent(initialText);
    } else {
      pendingContentRef.current = initialText;
    }
    lastAppliedInitialText.current = initialText;
    editorRef.current?.focus();
  }, [initialText]);

  // Model selector (mode + effort are owned by ModeControl / EffortControl)
  const selectedModel = useChatSettingsStore((s) => s.selectedModel);
  const setSelectedModel = useChatSettingsStore((s) => s.setSelectedModel);
  const [modelDropdownOpen, setModelDropdownOpen] = useState(false);
  const modelDropdownRef = useRef<HTMLDivElement>(null);
  // Auto-flip the model menu: up in the bottom-docked composer, down on the
  // launchpad hero (where an upward menu clips the scroll container's top).
  const { dropUp: modelDropUp, measure: measureModelDrop } = useDropDirection(
    modelDropdownRef,
    340,
  );

  // Sleek picker: only ENABLED + AVAILABLE models (defaults from
  // @/lib/model-catalog; user checkboxes in Settings → AI Models). Subscription
  // groups (Claude Pro/Max, ChatGPT) surface on top — they only appear once
  // that account is actually connected. The full catalog lives in Settings.
  const { models: annotatedModels } = useAvailableModels();
  // IMPL-5: dynamic Ollama models — appended last when the daemon is connected
  // AND at least one model is installed (local models are always enabled).
  const ollamaModels = useOllamaStore((s) => s.models);
  const ollamaStatus = useOllamaStore((s) => s.status);
  const visibleModelGroups = useMemo(() => {
    // Subscription accounts first (users who connected one want to use it),
    // then Orion-credit providers in registry order, local models last.
    const GROUP_ORDER = [
      'anthropicOAuth',
      'openaiCodex',
      'claude',
      'google',
      'openai',
      'zai',
      'xai',
      'qwen',
      'meta',
      'groq',
      'mistral',
    ];
    const byProvider = new Map<
      string,
      { label: string; models: { id: string; label: string }[] }
    >();
    for (const m of annotatedModels) {
      // Current selection stays visible even if toggled off/unavailable so the
      // user can see what they're on and switch away from it.
      if (!(m.enabled && m.available) && m.id !== selectedModel) continue;
      let bucket = byProvider.get(m.providerKey);
      if (!bucket) {
        bucket = { label: m.providerLabel, models: [] };
        byProvider.set(m.providerKey, bucket);
      }
      bucket.models.push({ id: m.id, label: m.label });
    }
    const orderedKeys = [
      ...GROUP_ORDER.filter((k) => byProvider.has(k)),
      ...[...byProvider.keys()].filter((k) => !GROUP_ORDER.includes(k)),
    ];
    const groups = orderedKeys.map((key) => ({ key, ...byProvider.get(key)! }));
    if (ollamaStatus === 'connected' && ollamaModels.length > 0) {
      groups.push({
        key: 'ollama',
        label: 'Local (Ollama)',
        models: ollamaModels.map((m) => ({
          id: `ollama/${m.name}`,
          label: m.name,
        })),
      });
    }
    return groups;
  }, [annotatedModels, selectedModel, ollamaModels, ollamaStatus]);

  // Close model dropdown on outside click
  useEffect(() => {
    if (!modelDropdownOpen) return;
    const handler = (e: MouseEvent) => {
      if (modelDropdownRef.current && !modelDropdownRef.current.contains(e.target as Node)) {
        setModelDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [modelDropdownOpen]);

  // Attachment store integration — selector-scoped to THIS conversation's
  // array only, so other conversations' attachment churn and the global
  // encoding counters (encodingQueue / activeEncodings / encodingProgress /
  // isProcessing) don't re-render the composer. Actions are read via
  // useAttachmentStore.getState() at call time (zustand actions are stable);
  // addAttachment lives in the shared addAttachmentsWithToast helper.
  const attachments = useAttachmentStore(
    (s) => s.attachmentsByConversation[convId] ?? EMPTY_ATTACHMENTS,
  );
  // Same derivation as the store's getContentBlocks getter — kept reactive
  // here (vs. getState() at send time) because hasContent / the send button
  // depend on it at render time.
  const contentBlocks = useMemo(
    () =>
      attachments.flatMap((att) =>
        att.status === 'ready' && att.contentBlock ? [att.contentBlock] : [],
      ),
    [attachments],
  );
  // F3 per-conversation send-gate: encoding is scoped to THIS conversation's
  // attachments — encoding in another conversation must NOT disable Send here.
  // (Replaces the GLOBAL `store.isProcessing`, which gated every composer.)
  const isEncoding = attachments.some((att) => att.status === 'encoding');

  // Use the command autocomplete hook (single instance -- CommandAutocomplete is pure)
  // Disabled on landing page where no session exists (T3 pre-mortem mitigation)
  // Pass currentWord (not full text) so mid-sentence "/" triggers autocomplete
  const autocomplete = useCommandAutocomplete(disableAutocomplete ? '' : currentWord, hasChip);

  // ── Palette viewport overlay + headroom clamp (ISS-20260612-002) ────────
  // The slash palette is intentionally anchored above the composer. On the
  // launchpad the composer lives inside MessageArea's scroll container; an
  // absolute popover gets clipped at that container's top. Measure the anchor
  // in viewport coordinates and render the palette as a fixed overlay so it can
  // use the full space above the composer without falling down over the board.
  const paletteAnchorRef = useRef<HTMLDivElement>(null);
  const [paletteMaxHeight, setPaletteMaxHeight] = useState<number | undefined>(undefined);
  const [paletteStyle, setPaletteStyle] = useState<CSSProperties | undefined>(undefined);
  useLayoutEffect(() => {
    if (!autocomplete.isOpen) return;
    const measure = () => {
      const anchor = paletteAnchorRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const viewportWidth = window.innerWidth || document.documentElement.clientWidth;
      const gap = 4;
      const margin = 8;
      const availableAbove = Math.max(160, Math.floor(rect.top - margin - gap));
      const maxHeight = Math.min(460, availableAbove);
      const width = Math.min(Math.max(320, rect.width), Math.max(320, viewportWidth - margin * 2));
      const left = Math.min(
        Math.max(margin, rect.left),
        Math.max(margin, viewportWidth - width - margin),
      );
      setPaletteMaxHeight(maxHeight);
      setPaletteStyle({
        position: 'fixed',
        top: Math.floor(rect.top - gap),
        left: Math.floor(left),
        width: Math.floor(width),
        zIndex: 50,
        transform: 'translateY(-100%)',
      });
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [autocomplete.isOpen]);

  /**
   * Handle sending the message
   * Story 1.15 AC#4: Enter sends message and clears input (Shift+Enter falls through)
   */
  const handleSend = useCallback(() => {
    if (disabled || isEncoding) return;
    const editor = editorRef.current;
    if (!editor) return;

    const pendingPromptSnapshot = usePendingPromptStore.getState().pending;
    const pendingAnnotationSnapshot =
      visualAnnotationPrompt(pendingPromptSnapshot) ?? pendingAnnotationPromptRef.current;
    const isEmpty = editor.isEmpty();
    if (isEmpty && contentBlocks.length === 0 && !pendingAnnotationSnapshot) return;

    // Pre-send modality guard: never SILENTLY drop an attachment the selected
    // model can't read. Derive the block types from THIS conversation's ready
    // attachments; if the model lacks a modality (e.g. an image attached to a
    // text-only Pi model), BLOCK the send with a clear, switch-or-remove message.
    const readyTypes = Array.from(
      new Set(attachments.filter((att) => att.status === 'ready').map((att) => att.type)),
    ) as ('image' | 'document')[];
    if (readyTypes.length > 0) {
      const guard = modelSupportsAttachments(selectedModel, readyTypes);
      if (!guard.ok) {
        const human = guard.unsupported
          .map((t) => (t === 'document' ? 'PDF' : 'image'))
          .join(' and ');
        toast.error(
          `${getModelLabelFn(selectedModel)} can't read ${human} attachments — switch models or remove the file.`,
        );
        return;
      }
    }

    // Clear any pending prompt so ChatColumn doesn't double-send. Annotation
    // prompts keep a UI-friendly composer preview while this consumed payload
    // stays the exact machine-readable handoff sent to the runtime.
    const consumedPendingPrompt = usePendingPromptStore.getState().consume();
    const pendingAnnotationForSend =
      visualAnnotationPrompt(consumedPendingPrompt) ?? pendingAnnotationSnapshot;

    const serialized = editor.serialize();
    const annotationForSend = pendingAnnotationForSend
      ? parseVisualAnnotationContent(pendingAnnotationForSend.message)
      : null;
    const visibleText = serialized.trim();
    const annotationUserNote =
      annotationForSend && visibleText && visibleText !== annotationForSend.copyText.trim()
        ? `\n\nUser note:\n${visibleText}`
        : '';
    const outgoingBody =
      pendingAnnotationForSend && annotationForSend
        ? `${pendingAnnotationForSend.message}${annotationUserNote}`
        : serialized;

    // IMPL-026: if the visual editor captured an element, prepend a structured
    // <canvas_selection> block so the agent receives the DOM context AND the
    // user's instruction in the same turn. Clear the selection after dispatch so
    // it is consumed exactly once.
    const message = lastSelection
      ? `${buildSelectionContextBlock(lastSelection)}${outgoingBody}`
      : outgoingBody;
    const outgoingContentBlocks =
      contentBlocks.length > 0 ? contentBlocks : (pendingAnnotationForSend?.contentBlocks ?? []);

    if (onSend) {
      if (outgoingContentBlocks.length > 0) {
        onSend(message, outgoingContentBlocks);
      } else {
        onSend(message);
      }
    }
    if (lastSelection) clearLastSelection();
    useAttachmentStore.getState().clearAttachments(convId);
    editor.clear();
    setInputText('');
    setCurrentWord('');
    setHasChip(false);
    setCaptureUrl(null);
    pendingPrefilledRef.current = false;
    pendingAnnotationPromptRef.current = null;
    setPendingAnnotationPreview(null);
    setPendingAnnotationBlocks(undefined);
  }, [
    onSend,
    disabled,
    isEncoding,
    contentBlocks,
    convId,
    lastSelection,
    clearLastSelection,
    attachments,
    selectedModel,
  ]);

  /**
   * Handle command selection from autocomplete
   * Inserts a gold chip at cursor position
   */
  const handleCommandSelect = useCallback(
    (command: string) => {
      editorRef.current?.replaceSlashWordWithChip(command);
      autocomplete.close();
      editorRef.current?.focus();
      setHasChip(true);
      setCurrentWord('');
    },
    [autocomplete],
  );

  /**
   * Handle autocomplete close (Escape key)
   */
  const handleAutocompleteClose = useCallback(() => {
    autocomplete.close();
  }, [autocomplete]);

  /**
   * Handle paste events — intercept image data from clipboard
   */
  const handlePaste = useCallback(
    (event: ClipboardEvent) => {
      if (disabled) return;
      const items = Array.from(event.clipboardData?.items ?? []);
      const imageItems = items.filter((item) => item.type.startsWith('image/'));

      if (imageItems.length > 0) {
        event.preventDefault();
        setCaptureUrl(null);
        if (attachments.length >= 10) return;

        const files = imageItems
          .map((item) => item.getAsFile())
          .filter((f): f is File => f !== null)
          .map((file, i) => {
            const ext = file.type.split('/')[1] || 'png';
            return new File([file], `pasted-image-${Date.now()}-${i}.${ext}`, { type: file.type });
          });

        addAttachmentsWithToast(convId, files);
        return;
      }

      // R3 capture affordance: a pasted bare link offers a visible "Save to
      // Resources" chip (no preventDefault — the link still inserts as text so a
      // dismissed offer leaves a normal message). Nothing is filed until accept.
      const text =
        event.clipboardData?.getData('text/uri-list') || event.clipboardData?.getData('text') || '';
      setCaptureUrl(extractCaptureUrl(text));
    },
    [disabled, attachments.length, convId],
  );

  /**
   * R3: accept the pasted-link capture offer. Routes the URL to the capture-url
   * skill (which fetches via the R2 sink and proposes type/tags for the user to
   * confirm) — the chip click is the user-owned accept seam. When the composer
   * holds only the link, clear it (it was the payload); a longer draft is left
   * intact.
   */
  const handleSaveLink = useCallback(() => {
    const url = captureUrl;
    setCaptureUrl(null);
    if (!url || !onSend) return;
    onSend(`/capture-url ${url}`);
    const editor = editorRef.current;
    if (editor && editor.serialize().trim() === url) editor.clear();
  }, [captureUrl, onSend]);

  /**
   * Handle key down events
   * When autocomplete is open, navigation keys are handled by autocomplete.
   * Enter sends message (not new paragraph — Tiptap SingleParagraph extension handles that).
   */
  const handleKeyDown = useCallback(
    (event: KeyboardEvent): boolean => {
      // When autocomplete is open, handle navigation and selection
      if (autocomplete.isOpen) {
        switch (event.key) {
          case 'ArrowDown':
            event.preventDefault();
            autocomplete.navigateDown();
            return true;
          case 'ArrowUp':
            event.preventDefault();
            autocomplete.navigateUp();
            return true;
          case 'Tab':
          case 'Enter': {
            event.preventDefault();
            const selected = autocomplete.selectCurrent();
            if (selected) {
              handleCommandSelect(selected);
            }
            return true;
          }
          case 'ArrowRight':
            if (autocomplete.mode === 'browse') {
              event.preventDefault();
              autocomplete.navigateRight();
              return true;
            }
            break;
          case 'ArrowLeft':
            if (autocomplete.mode === 'browse') {
              event.preventDefault();
              autocomplete.navigateBack();
              return true;
            }
            break;
          case 'Escape':
            event.preventDefault();
            handleAutocompleteClose();
            return true;
        }
      }

      // ESC → cancel streaming (when autocomplete is NOT open)
      if (event.key === 'Escape' && isStreaming && onCancel) {
        event.preventDefault();
        onCancel();
        return true;
      }

      // Enter → send (not new paragraph)
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        handleSend();
        return true;
      }

      return false;
    },
    [autocomplete, handleSend, handleCommandSelect, handleAutocompleteClose, isStreaming, onCancel],
  );

  // Controls-row button base + middot separator.
  const cb =
    'inline-flex items-center leading-none text-[10px] font-semibold tracking-[0.06em] uppercase bg-transparent cursor-pointer transition-colors duration-[120ms] focus-visible:ring-2 focus-visible:ring-orion-gold focus-visible:ring-offset-2 focus-visible:ring-offset-orion-bg';
  const sep = <span className="text-orion-fg-faint text-[10px] leading-none select-none">·</span>;
  const hasContent =
    inputText.trim() !== '' ||
    hasChip ||
    contentBlocks.length > 0 ||
    Boolean(pendingAnnotationPreview);

  return (
    <div
      data-testid="chat-input-container"
      className={cn(
        'shrink-0',
        // .bar — v3-17: page bg, no decorative top divider (NO_LINES); the
        // input-field shell box is the only boundary. Inner rows pad themselves.
        'bg-orion-bg px-7 pt-1 pb-2',
        className,
      )}
    >
      <div className="max-w-5xl mx-auto">
        <div className="relative" ref={paletteAnchorRef}>
          {/* Autocomplete dropdown - positioned above input */}
          <CommandAutocomplete
            maxHeight={paletteMaxHeight}
            inputValue={currentWord}
            onSelect={handleCommandSelect}
            onClose={handleAutocompleteClose}
            isOpen={autocomplete.isOpen}
            items={autocomplete.items}
            selectedIndex={autocomplete.selectedIndex}
            setSelectedIndex={autocomplete.setSelectedIndex}
            className="fixed z-50"
            style={paletteStyle}
            // V4 palette hierarchy props
            mode={autocomplete.mode}
            activeCategory={autocomplete.activeCategory}
            activeGroup={autocomplete.activeGroup}
            focusColumn={autocomplete.focusColumn}
            leftIndex={autocomplete.leftIndex}
            browseItems={autocomplete.browseItems}
            onCategorySelect={autocomplete.setActiveCategory}
            onGroupClick={autocomplete.setActiveGroup}
            onBreadcrumbBack={autocomplete.navigateBack}
            onItemHover={(index: number) => autocomplete.setSelectedIndex(index)}
            getBreadcrumb={autocomplete.getBreadcrumb}
            agentCount={autocomplete.agentCount}
            skillCount={autocomplete.skillCount}
            commandCount={autocomplete.commandCount}
            pluginCount={autocomplete.pluginCount}
            pluginPacks={autocomplete.pluginPacks}
            detailLoading={autocomplete.detailLoading}
          />

          {/* IMPL-026: canvas visual-editor selection chip — shown above input
              when an element pick is pending. Dismiss clears the selection
              without sending; the next send folds it into the message. */}
          {lastSelection && (
            <CanvasSelectionChip selection={lastSelection} onDismiss={clearLastSelection} />
          )}

          {/* R3: pasted-link capture offer — visible, user-accepted, dismissible. */}
          {captureUrl && (
            <CaptureLinkChip
              url={captureUrl}
              onSave={handleSaveLink}
              onDismiss={() => setCaptureUrl(null)}
              disabled={disabled || isStreaming}
            />
          )}

          {pendingAnnotationPreview && (
            <div data-testid="pending-visual-annotation" className="flex justify-end pt-2.5">
              <VisualAnnotationPreview
                annotation={pendingAnnotationPreview}
                contentBlocks={pendingAnnotationBlocks}
              />
            </div>
          )}

          {/* Attachment chips (shown above input when files are attached) */}
          {attachments.length > 0 && (
            <div data-testid="attachment-chips" className="flex flex-wrap gap-1.5 pt-2.5">
              {attachments.map((att) => (
                <FilePreviewChip
                  key={att.id}
                  attachment={att}
                  onRemove={(id) => useAttachmentStore.getState().removeAttachment(convId, id)}
                  onRetry={(id) => useAttachmentStore.getState().retryAttachment(convId, id)}
                />
              ))}
            </div>
          )}

          {/* Encoding indicator — F3: scoped to THIS conversation's attachments.
              Visible hint so the blocked Send (below) reads as intentional. */}
          {isEncoding && (
            <div
              data-testid="encoding-indicator"
              className="text-orion-fg-muted text-orion-xs pb-1"
            >
              Encoding attachments…
            </div>
          )}

          {/* bar-main: input-field SHELL (agent-prefix + editor + plus) with the
              send/stop button OUTSIDE the shell as a sibling (v3-17 LOCKED). */}
          <div className="relative flex items-end gap-2 pt-2.5 pb-1">
            {/* input-field shell — full surround box + focus-within gold ring */}
            <div
              className={cn(
                'flex items-center flex-1',
                // v3-17 .input-field = bg-2 (#1A1A1A ≈ orion-surface), one step
                // DARKER than the send chip (orion-bg-tertiary) so send pops out.
                'bg-orion-surface border border-orion-border',
                'transition-[border-color,box-shadow] duration-[120ms]',
                'focus-within:border-orion-gold focus-within:shadow-[0_0_0_2px_rgba(212,175,55,0.10)]',
                isStreaming && 'opacity-[0.55]',
              )}
            >
              {/* VAL-A5: agent-prefix pill — binds top-level identity, inline-left */}
              <AgentPrefixPill
                disabled={disabled || isStreaming}
                isStreaming={isStreaming}
                className="shrink-0"
              />
              <ChatInputEditor
                ref={editorRef}
                disabled={disabled}
                placeholder={placeholder}
                onPaste={handlePaste}
                onKeyDown={handleKeyDown}
                onUpdate={(text, chipPresent, word) => {
                  // Drain queued content on first editor update after init
                  if (pendingContentRef.current) {
                    editorRef.current?.setContent(pendingContentRef.current);
                    pendingContentRef.current = null;
                    return;
                  }
                  setInputText(text);
                  setHasChip(chipPresent);
                  setCurrentWord(word);
                }}
              />
              {/* "+" inline attach shortcut — same addAttachment as the ctrl-row Attach */}
              <button
                type="button"
                onClick={() => plusInputRef.current?.click()}
                disabled={disabled || attachments.length >= 10}
                tabIndex={-1}
                aria-label="Attach files"
                className="shrink-0 px-1 py-[5px] text-[14px] leading-none text-orion-fg-faint hover:text-orion-fg-muted disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
              >
                +
              </button>
              <input
                ref={plusInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  addAttachmentsWithToast(convId, Array.from(e.target.files ?? []));
                  e.target.value = '';
                }}
              />
            </div>

            {/* send / stop — OUTSIDE the shell. Send is NEVER a solid gold square. */}
            {isStreaming ? (
              <button
                type="button"
                onClick={onCancel}
                className={cn(
                  'shrink-0 w-7 h-7 flex items-center justify-center group/stop',
                  'bg-orion-bg-tertiary border border-orion-fg-faint',
                  'hover:border-orion-error transition-all duration-[120ms]',
                  'focus-visible:ring-2 focus-visible:ring-orion-gold focus-visible:ring-offset-2 focus-visible:ring-offset-orion-bg',
                )}
                aria-label="Stop agent"
                data-testid="stop-button"
              >
                <span className="w-2.5 h-2.5 rounded-2 bg-orion-fg-subtle group-hover/stop:bg-orion-error transition-colors" />
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSend}
                disabled={disabled || isEncoding || !hasContent}
                className={cn(
                  'shrink-0 w-7 h-7 flex items-center justify-center text-[12px]',
                  'bg-orion-bg-tertiary border transition-all duration-[120ms]',
                  hasContent
                    ? 'text-orion-gold border-orion-gold/40 active:border-orion-gold'
                    : 'text-orion-fg-subtle border-orion-border hover:text-orion-fg hover:border-orion-fg-faint',
                  'focus-visible:ring-2 focus-visible:ring-orion-gold focus-visible:ring-offset-2 focus-visible:ring-offset-orion-bg',
                  'disabled:opacity-[0.35] disabled:cursor-not-allowed',
                )}
                aria-label="Send message"
              >
                {/* v3-17 canonical send glyph = ⏎ (U+23CE return symbol), not ↩ */}⏎
              </button>
            )}
          </div>

          {/* bar-ctrl: control strip — ctrl-l (controls + · separators) + ctrl-r (kbd hints) */}
          <div className="flex items-center justify-between pt-0.5 pb-1">
            {/* ctrl-l — controls with middot separators. Inline columnGap (not a
                Tailwind gap utility) so spacing is reliable in dev — arbitrary
                gap-[Npx] classes do not always recompile via HMR. */}
            <div className="flex items-center" style={{ columnGap: '10px' }}>
              <FilePickerButton
                onFilesSelected={(files) => addAttachmentsWithToast(convId, files)}
                disabled={disabled || attachments.length >= 10}
                multiple
                label="Attach"
                className={cn(
                  cb,
                  // Attach is text-only; FilePickerButton always renders a
                  // Paperclip — hide it rather than fork the component.
                  '[&>svg]:hidden',
                  attachments.length > 0
                    ? 'text-orion-gold'
                    : 'text-orion-fg-faint hover:text-orion-fg-subtle',
                  (disabled || attachments.length >= 10) && 'opacity-30 cursor-not-allowed',
                )}
              />
              {attachments.length > 0 && (
                <span className="bg-orion-gold text-[#1A1A1A] text-[9px] px-1 py-0 font-bold leading-none rounded-pill">
                  {attachments.length}
                </span>
              )}

              {sep}

              {/* Model selector — dropdown grouped by provider */}
              <div ref={modelDropdownRef} className="relative">
                <button
                  type="button"
                  onClick={() => {
                    if (!modelDropdownOpen) measureModelDrop();
                    setModelDropdownOpen((prev) => !prev);
                  }}
                  data-testid="model-selector"
                  className={cn(cb, 'text-orion-fg-muted hover:text-orion-fg')}
                  aria-label={`Model: ${getModelLabelFn(selectedModel)}. Click to switch.`}
                  title={getModelDescription(selectedModel)}
                >
                  {getModelLabelFn(selectedModel)}
                </button>

                {modelDropdownOpen && (
                  <div
                    data-testid="model-dropdown"
                    className={cn(
                      'absolute left-0 z-50',
                      modelDropUp ? 'bottom-full mb-2' : 'top-full mt-2',
                    )}
                  >
                    <MenuShell minWidth={264} className="max-h-80 overflow-y-auto">
                      {visibleModelGroups.map((group) => (
                        <div key={group.key}>
                          {/* Provider section label — name only. The 1M / 200K values in each
                            row are self-evidently context windows, so no column header is
                            needed (user 2026-06-02 — dropped the "Context window" caption). */}
                          <div className="px-3.5 pt-2 pb-1 text-[10px] font-semibold tracking-[0.1em] uppercase text-orion-fg-faint">
                            {group.label}
                          </div>
                          {group.models.map((model) => (
                            <MenuItem
                              key={model.id}
                              testId={`model-option-${model.id}`}
                              label={model.label}
                              meta={formatCtxWindow(getContextLimit(model.id))}
                              selected={model.id === selectedModel}
                              onSelect={() => {
                                setSelectedModel(model.id);
                                setModelDropdownOpen(false);
                              }}
                            />
                          ))}
                        </div>
                      ))}
                      {/* Full catalog + per-model checkboxes live in Settings → AI Models */}
                      <div className="border-t border-orion-border-muted mt-1 pt-1">
                        <Link
                          href="/settings#models"
                          data-testid="model-option-manage"
                          onClick={() => setModelDropdownOpen(false)}
                          className="w-full flex items-center gap-2.5 px-3 py-1.5 text-left select-none transition-colors text-orion-fg-muted hover:bg-white/[0.04] hover:text-orion-fg"
                        >
                          <span aria-hidden="true" className="w-3 shrink-0" />
                          <span className="flex-1 min-w-0 text-[12px] leading-tight">
                            Manage models…
                          </span>
                        </Link>
                      </div>
                    </MenuShell>
                  </div>
                )}
              </div>

              {sep}

              {/* Effort — Pattern-B menu picker (ComposerMenu.tsx) */}
              <EffortControl className={cb} />

              {sep}

              {/* Mode — Pattern-B menu picker (ComposerMenu.tsx) */}
              <ModeControl className={cb} disabled={disabled || isStreaming} />

              {/* Project — start a chat already attached to a project. Self-hides
                  (with its own leading separator) once the chat has started; from
                  then on the right-rail "Working Folder" selector owns it. */}
              <ProjectControl className={cb} />
            </div>

            {/* ctrl-r: context gauge on the RIGHT. The former ⌘⏎ / @ / / kbd
                chips were removed 2026-06-10 per the no-keyboard-shortcut-hints
                lock (the keybindings still WORK — they're just not advertised).
                "Esc to stop" stays deliberately while streaming; the Stop
                button beside the shell is shown then too. */}
            <div className="flex items-center gap-2 text-[10px] text-orion-fg-faint">
              {contextInputTokens > 0 && (
                <ContextCircle inputTokens={contextInputTokens} breakdown={contextTokenBreakdown} />
              )}
              {isStreaming && <span>Esc to stop</span>}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
