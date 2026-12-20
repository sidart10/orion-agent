> Last verified against code: **2026-11-11**.

# Chat stream and composer

This doc is the visual and interaction contract of the chat surface as the code builds it: the column layout, user and assistant turns, the thinking and tool rows, permission and question cards, the streaming indicators, banners and error states, and the composer with its controls and keys. Read it before you change anything under `src/components/chat/` except the launchpad. The machine that feeds this UI is in [frontend-streaming-pipeline.md](../../architecture/frontend-streaming-pipeline.md). Markdown inside assistant turns is in [markdown-rendering.md](markdown-rendering.md). The empty-chat Command Center is in [new-chat-launchpad.md](new-chat-launchpad.md). The slash palette is in [slash-commands.md](../../architecture/slash-commands.md). The design locks themselves live in repo-root `DESIGN.md` (§10 Composer and Chat stream geometry).

## Column layout

`ChatColumn` (`src/components/chat/ChatColumn.tsx`) is the entry point. It wraps everything in `DragDropZone` and renders a `<main aria-label="Chat conversation">` with `bg-orion-bg`, `flex flex-col`, `min-w-0` and `overflow-hidden`. Top to bottom:

| Order | Part | Shown when |
|---|---|---|
| 1 | `ChatHeader` | Always. Title is `activeSession.displayName`, else `Chat` when there are messages, else `New Conversation`. |
| 2 | `CompactBoundaryToast` | For 5 s after each new `lastCompactBoundary` (`Context compacted (Nk tokens → compressed)`, warning tint). |
| 3 | `AgentInterruptStack` | When cron failures or a low balance produce an un-dismissed card. Returns `null` otherwise. |
| 4 | `MessageArea` | Always. Holds the launchpad (only with no messages, no pending question and no `error`) or, once there are messages, the message list. |
| 5 | Save-error banner | `saveError` is set (`Conversation not saved: …`, dismiss button). |
| 6 | `FloatingPermissionOverlay` | `FEATURES.ENABLE_FLOATING_PERMISSIONS` and at least one pending permission. |
| 7 | Queue count line | `pendingMessages.length > 0` (`N messages queued`, plus `(queue full)` or `— preserved`). |
| 8 | Balance banner | `balanceWarning` with a level other than `exhausted`. Has a `Manage` link to `/settings#billing`. The sidecar emits `balanceWarning` (`checkBalanceWarning` in `src-tauri/sidecar/query/handler.mjs`) only when `ORION_DEVICE_ID` is set, and an app-spawned sidecar never has it (Rust stages `DEVICE_ID`), so the banner does not appear in the shipped app (see [credits-and-tiers.md](../../architecture/credits-and-tiers.md#balance-warnings)). |
| 9 | Bottom slot | `A2UIQuestionSurface` while a question is pending; otherwise, once there are messages, `InterruptedWorkBanner`, the account-setup line and the docked `ChatInput`. With no messages and no question the slot is empty, because the launchpad owns the composer. |

With no messages and an `error` set, neither the launchpad nor the docked composer renders, and the error card (which lives inside the message list) does not render either: the column shows only the header and banners.

In development builds a `State: {stateValue}` chip sits at the bottom right. `TerminalOverlay` mounts on top when `layoutStore.isTerminalOpen`.

`MessageArea` (`src/components/chat/MessageArea.tsx`) is the scroll container: `px-8 py-8`, vertical scroll only, `aria-live="polite"`. Its inner column is `max-w-4xl mx-auto space-y-6`. `ChatColumn` wraps the message list in a second `space-y-6`. Scroll rules:

- The user counts as "at bottom" within 50 px of the end. Scrolling away from the bottom pauses auto-scroll.
- A rise in message count (`ChatColumn` passes messages plus queued messages) clears the pause and scrolls smoothly to the bottom.
- Zero messages scrolls to the top, so the launchpad greeting is not pushed off screen.
- While streaming, a 100 ms interval scrolls to the bottom unless the user has scrolled away.

When the session has older rows (`activeSession.hasMoreMessages`), a `Load earlier messages` button at the top of the list calls the `load_older_messages` command with a limit of 50 and prepends the result. A failure is logged and the list is left as it was.

## User turn

`UserMessage` (`src/components/chat/UserMessage.tsx`) renders a right-aligned column capped at `max-w-[70%]`:

1. Attachments (`LazyMessageAttachments`) above the bubble.
2. The bubble: `bg-orion-surface text-orion-fg`, padding 18 × 14 px, `rounded-userbubble` (12/12/2/12, defined in `design-system/styles/globals.css`), no border, no gold. Text is `text-orion-md` (14 px).
3. An always-visible action row: an inline `CopyButton` and `MessageActionsMenu` (Copy text, Copy as Markdown, Copy as JSON).

`<widget-data>` tags are stripped from the displayed text; nothing else is. The text sits in one `<p>` without `whitespace-pre-wrap`, so newlines in a user message collapse to spaces. A visual-annotation message renders `VisualAnnotationPreview` in place of the bubble. An image-only message has no action row.

## Assistant turn

`AgentMessage` (`src/components/chat/AgentMessage.tsx`) is a `flex items-start gap-3` row. The last assistant message receives the live `activityStream` from the machine. Earlier ones receive the `activityStream` saved on the message.

With an activity stream, `segmentActivityStream` (`ActivityStreamV3/utils/segmentStream.ts`) splits it in order into two kinds of segment:

| Segment | Renders as |
|---|---|
| `text` | A prose block (`py-2 max-w-[85%]`, `prose prose-sm`, `text-orion-md`, `leading-relaxed`) through `react-markdown` with chat-only components: `ClickableCode`, `ExecutableCodeBlock` for fenced `bash`/`sh`/`shell`/`zsh` blocks of at most three non-comment lines, `ClickableText`, and `img` sources rewritten with `convertFileSrc`. Only the last text segment gets the copy and actions row. |
| `chain` | One `ActivityStreamV3` for the run of non-text items between two text items. A dropped (empty or partial) text item still ends the run, so two chains can sit next to each other. |

`segmentActivityStream` drops empty and partial text items. Assistant prose therefore appears only when a text item is finalized. While text is streaming, the visible signals are the chain's summary row and the thinking beam (see Streaming indicators). A reply that has only text so far (no thinking or tool items) renders nothing in the turn until the text is finalized; the composer's stop button and `Esc to stop` are then the only streaming signals.

When the activity stream is non-empty, the message's `content` prop is not rendered at all; only the segments are. Without an activity stream (undefined or empty), the message content renders as one prose block with a copy row. A 6 px square gold dot (`bg-orion-gold`) leads the row only when there is no activity stream and the message is not streaming. `MessageFeedback` (thumbs) renders under the last completed assistant message when there is a Langfuse `traceId`.

## Activity chain

`ActivityStreamV3` (`src/components/chat/ActivityStreamV3/ActivityStreamV3.tsx`) is a flush-left column with no box. `AgentMessage` mounts it with `defaultCollapsed`.

### Summary row

The first line is a button (`data-testid="activity-summary"`, `aria-expanded`). It shows up to three tool brand logos (`getToolLogo`, rendered with `IconifyIcon`), the summary text at 13 px, the total duration in 11 px tabular numerals, and a 7 px `▶` chevron that rotates 90° when open. Hover is `hover:bg-orion-gold/5`. Colour carries state:

| State | Colour |
|---|---|
| Any errored tool, subagent, failed delegation or failed hook | `text-orion-error` |
| Streaming, or any running tool, streaming thinking, running subagent or delegation | `text-orion-gold` |
| Settled | `text-orion-fg-muted` |

The text comes from `generateSummary` (`utils/summaryText.ts`; `Processing...` when no tool or subagent is counted). When the chain holds thinking, `buildSummary` in `ActivityStreamV3.tsx` turns that into `Thinking...`/`Thought`, or prefixes `Thinking, `/`Thought, ` to a tool summary. When every item is hidden but at least one passes `shouldShowHiddenActivitySummary` (for example an internal tool or the `mcp` proxy), the row reads `Working...` or `Activity`; when none passes, the chain renders nothing. The details open by themselves while a visible question is pending or a visible permission item has no resolution.

### Rows inside the chain

Details render in `space-y-1`, `text-orion-base` (13 px). Before rendering, consecutive thinking items are merged (`coalesceThinkingItems`) and runs of five or more consecutive same-tool Read, Glob or Grep calls fold into one `MultiReadGroupV3` row (`collapseMultiReads`).

| Item | Component | Visual contract |
|---|---|---|
| Thinking | `ThinkingItemV3` | One line: `Thinking` (13 px, gold while streaming, muted after), a 90-character hint with markdown markers stripped (12 px, `fg-subtle`, max 200 px), a gold 1ch blink beam while streaming, chevron on the right. Click expands the reasoning as markdown at 13 px `fg-subtle`, indented `ml-[27px]`. No box, no badge. |
| Tool | `ToolItemV3` | `Spinner` while running, `✗` (error) or `↻` (interrupted) glyph, brand logo only when one exists, display name at 13 px, live elapsed or final duration (`text-orion-2xs`), chevron when there is a request or response. A running name uses the `text-shimmer` gold sweep; an interrupted one is `text-orion-warning`. A completed tool has no glyph. Expanding shows `ToolDetailV3` (input, output, elapsed) indented 27 px. |
| Skill tool | `ToolItemV3` (Skill branch) | Chevron, `Skill` label (gold while running, error red on error, `fg-subtle` otherwise), `·`, skill name, a 40-character args preview, and the gold beam while running. Expands only when it has args. |
| TodoWrite | `TodoWriteItem` | A count of todos. |
| `__pi_*` lifecycle items | inline row | A warning-coloured square dot and the item's message. `__pi_retry__` and `__pi_compaction__` are hidden. |
| Subagent | `SubagentItemV3` | Agent type, description, status, nested tools, token use. |
| Delegation | `DelegationResultV3` | Tool, status, result, duration, tokens, model. |
| Hook | `HookItemV3` | Hook name, event type, success, duration, error. |
| Permission | `PermissionItem` (`chat/shared/`) | Only when floating permissions are off. |
| Question | `QuestionItemV3` | Pending: pulsing gold help icon and `Awaiting response`. Settled: one line per question, `Answered` with `→ answer`, or `Skipped`. |

Tool display names are derived in `ToolItemV3`: `Skill: name`, `Agent: Type` for Task or Agent calls with `subagent_type`, `Media — …` for `orion media` Bash calls, `CLI — Tool` for `orion cli` or `ccw cli`, the `ORION_CLI_GROUPS` label for other `orion <group>` calls, `Tool Search — query`, and otherwise `formatToolNameForDisplay`. `ActivityStreamV3` passes an object `result` to `ToolItemV3` as its `JSON.stringify` text, so `unwrapToolResult` in `ToolItemV3` receives a string and returns it unchanged: a Pi-shaped result (`{ content: [{ type, text }] }`) shows in `ToolDetailV3` as JSON, not as its text.

These tools never get a row (`shouldHideTool`): tools with a `parentSubagentId`, the `mcp` proxy and internal tools (`isInternalTool`), Task/Agent/`spawn_subagent` calls that have a matching subagent item, errored `AskUserQuestion` calls, `mcp__canvas__*` tools, and `__pi_retry__`/`__pi_compaction__`.

`CompletionStatsV3` (cost, tokens, duration, stop reason) renders under the last chain, once that chain is not streaming, only when `FEATURES.DEV_SHOW_COMPLETION_STATS` is on (default off, `src/lib/feature-flags.ts`).

`tool-row` is a marker class on thinking, tool and summary rows. No CSS rule targets it.

## Streaming indicators

| Indicator | Where | Implementation |
|---|---|---|
| Gold summary text | Chain summary row | `text-orion-gold` while the chain is active. |
| Shimmer | Running tool name | `.text-shimmer` in `design-system/styles/globals.css`: a muted/gold gradient clipped to text, 2 s sweep. |
| Blink beam | Streaming thinking row, running Skill row | Inline `blink-cursor 1s steps(1, end) infinite` on a gold 1ch block. The keyframe is in `design-system/styles/globals.css`. |
| Spinner | Running tool | `ActivityStreamV3/Spinner.tsx`. |
| Pulsing dot and `working` | Composer agent pill | `animate-pulse` on the pill's gold dot. |
| Dimmed shell | Composer | The input shell drops to `opacity-[0.55]`. |
| `Esc to stop` and stop button | Composer | See Composer. |

`AgentMessage` also contains a gold block beam (`data-testid="streaming-cursor"`) for partial text. Because `segmentActivityStream` never emits a partial text segment, that branch does not render.

Reduced motion: the global block in `design-system/styles/globals.css` forces `animation-duration: 0.01ms` and one iteration on every element, with `!important`, so the inline beam animations stop too. `.text-shimmer` falls back to plain `fg-muted` text. JS motion (the composer entrance, the error card, the question card) is gated with `useReducedMotion()`. See [motion-conventions.md](motion-conventions.md).

## Permission card

With `FEATURES.ENABLE_FLOATING_PERMISSIONS` on (the default), `FloatingPermissionOverlay` (`src/components/chat/permission/FloatingPermissionOverlay.tsx`) floats `absolute bottom-[88px] left-4 right-4` above the composer at `z-[45]`, sliding in over 200 ms (`motion-reduce:animate-none`). It shows one `PermissionBlock` at a time:

1. Requests are filtered to the active conversation (requests without a `conversationId` are kept; with no active conversation, every request is kept).
2. They are sorted high, medium, low danger, first-in first-out within a level.
3. A pill above the card reads `N more pending` when more wait.

`PermissionBlock` (`permission/PermissionBlock.tsx`) is a `role="alertdialog"` card, `max-w-[520px]`, `bg-orion-surface`. High danger starts expanded with an `orion-error/40` border and a red glow; other levels start collapsed with `border-orion-border`. While expanded, Tab is trapped inside the card. After a response the card drops to 60% opacity and ignores pointer events. A failed response shows the error in a `role="alert"` line at the bottom of the card, and the request stays open.

The collapsed card (`permission/PermissionCollapsed.tsx`) is a 48 px row: a gold shield icon (red warning triangle for high danger), a gold tool badge, the file path or command, quick `✗` (deny) and `✓` (allow once) icon buttons, and a chevron. Clicking the row, or Enter or Space on it, expands the card. The collapsed card has no document key listeners.

The expanded card shows a per-tool preview (resource list for path prompts; Bash, Write, Edit, Read, Grep, WebFetch and WebSearch previews; a generic preview otherwise), a danger warning for high danger, and, for WebSearch and WebFetch, an opt-in checkbox. When that checkbox is ticked, Allow first calls `setWebSearchEnabled('enabled')`, which changes the user's web-search preference; a failure there is logged and the allow still goes through.

The expanded actions (`permission/PermissionActions.tsx`) are a split button and Deny:

- `Allow once` is gold for low and medium danger and `bg-orion-error` for high danger.
- The `▾` appears only when the request allows a durable choice (`PermissionExpanded.tsx`). Its menu always starts with `Allow once`. A path prompt then lists path grants from `buildPathGrantItems` (`Always allow this file`, `Always allow this folder`, and `Always allow this folder everywhere` when the default scope is the project and the runtime also offers global). Any other prompt lists `Always allow in this project` plus `Always allow everywhere` when the request has a project path, or only `Always allow everywhere` without one.
- Cmd/Ctrl+Enter allows once. Escape closes the menu if it is open, else denies. Both listen on `document`, work wherever focus is, and do nothing while the chat surface is hidden or a response is submitting. The buttons show these keys as `+Enter` and `Esc` hints; `DESIGN.md` lists them as drift from the no-keyboard-shortcut-hints rule.
- Button order: Deny, Edit, Allow for high danger; Edit, Deny, Allow otherwise. Edit renders only when the caller passes `editable` and `onEdit`; `PermissionExpanded` passes neither, so Edit does not render today.

What a decision does in the runtime is in [sdk-sandbox-and-permissions.md](../../architecture/sdk-sandbox-and-permissions.md).

## Question card

While `activeQuestion.status === 'pending'`, `A2UIQuestionSurface` (`src/components/chat/A2UIQuestionSurface.tsx`) replaces the composer. It is a `max-w-2xl` card (`bg-orion-surface`, `border-orion-border`, `shadow-sm`) with one kicker row: a 5 px gold square, `Orion · asking` and the question's header. `A2UIRenderer` draws the prompt, options, free-text field and actions. Each question slides in over `DURATION.entrance`.

Escape skips the question, except when an input or textarea holds typed text: then the first Escape only blurs the field. A hidden chat surface ignores Escape. Back navigation is passed only when there are several questions and the current one is not the first.

## Queued messages, banners and errors

| Surface | Component | Contract |
|---|---|---|
| Queued message | `QueuedMessageBubble` | Right-aligned ghost: `rounded-card`, 2 px dashed border, 50% opacity, `#N in queue`, a `Remove` button that appears on hover. In the machine's `error` state it turns warning-tinted and reads `Will send on retry`. A `Clear all queued` link follows the list. |
| Rate limit | inline in `ChatColumn` | Shown while sending or streaming. Rejected: warning tint, pulsing `Rate limited` and `Retrying in Ns...` from a 1 s tick. Otherwise `Approaching rate limit`. |
| Credits exhausted | inline in `ChatColumn` | Centered `Billing Limit Reached` with a `Go to Billing` button. Shown for a billing error code, an `exhausted` balance warning at `complete`, or zero credits in `billingStore` at `complete`. |
| Error | `ErrorCard` | `bg-orion-surface` grid with a 7 px red square in a 14 px gutter, a 16 px title and a 13 px explanation. Variants: retrying (disabled `Retrying` button with spinner), recoverable (gold `Retry`, `Try Again` once retries are spent), fatal (no Retry). `Ask Orion to fix` is always present and sends a diagnostic prompt. |
| Interrupted work | `InterruptedWorkBanner` | When the live activity stream holds tools or subagents with status `interrupted` and the machine is `idle`. `Continue` sends a resume prompt; `X` dismisses. Reset on every session switch. |
| Account setup | inline in `ChatColumn` | `Setting up your account...` while the device is not yet linked, or `Account setup failed.` with a Retry button. Both disable the docked composer, as does a full machine queue (`queueOverflow`). |
| Toasts | `sonner` | In `ChatColumn`: credit exhaustion and low-credit warnings from `rateLimitInfo`, balance warnings, rename and archive results, and `Message failed to send` when a send is rejected and its text is put back in the composer. In `ChatInput` and `addAttachmentsWithToast`: the unreadable-attachment block and attachment refusals. |

Billing errors never reach `ErrorCard`: `ChatColumn` renders the error card only when `extractBillingErrorCode(error)` is empty.

## Composer

`ChatInput` (`src/components/chat/ChatInput.tsx`) is one component used in two places. The launchpad wraps it in a 640 px column with the placeholder `Ask anything, or hand off a task…`. `ChatInput` centres its own content in a `max-w-5xl` column in both places. The docked composer in `ChatColumn` uses the default placeholder `Ask anything…`, is keyed by the streaming session id, receives `isStreaming` as "streaming or sending", and is disabled while the machine queue is full or the account is not linked. The launchpad passes only `onSend`, `initialText`, `conversationId` and the placeholder, so the launchpad composer never shows the stop button, `Esc to stop` or the context gauge. The docked composer enters with a fade and 16 px rise over `DURATION.entrance` (200 ms) with `EASE.luxury`, skipped under reduced motion.

### Layout

From top to bottom inside the `bg-orion-bg px-7 pt-1 pb-2` bar:

1. Staged context rows: the slash palette (fixed overlay, see below), `CanvasSelectionChip` for a pending canvas element pick, `CaptureLinkChip` for a pasted bare link, a pending visual annotation preview, attachment chips (`FilePreviewChip`, with remove and retry), and `Encoding attachments…`.
2. The input row: the input shell and, outside it, the send or stop button.
3. The control strip: controls on the left, the context gauge and `Esc to stop` on the right.

### Input shell

`bg-orion-surface`, 1 px `border-orion-border`, no radius class. On `focus-within` the border turns gold with a 2 px gold glow at 10% alpha. It holds:

- `AgentPrefixPill`: a gold dot, the agent name (12 px, weight 500, max 140 px) and a `▾`, separated from the editor by a right border. It opens a 300 px search-and-list picker built on `MentionAutocomplete`, with the `Orion (default)` row first; choosing it clears the binding. Arrow keys move, Enter selects, Escape closes. The choice is stored in `chatSettingsStore.selectedAgentSlug` and applies to the next message. While streaming the pill is disabled, its dot pulses and `working` replaces the `▾`.
- `ChatInputEditor`: Tiptap with Document, Paragraph, Text, HardBreak, Placeholder, the command-chip node and a local `SingleParagraph` extension that swallows Enter so it never creates a paragraph. 13 px text, `leading-relaxed`, grows to a maximum of 200 px and then scrolls. `aria-label="Chat input"`, `role="textbox"`.
- A faint `+` button that opens a hidden multi-file input. It is removed from the tab order (`tabIndex={-1}`).

### Send and stop

The button is a 28 px square outside the shell, `bg-orion-bg-tertiary`, never solid gold.

| State | Look | Action |
|---|---|---|
| Empty | `text-orion-fg-subtle`, `border-orion-border`, disabled at 35% opacity | none |
| Has content | Gold `⏎` and `border-orion-gold/40` | Send |
| Encoding attachments or composer disabled | Disabled | none |
| Streaming | Stop button: a `fg-subtle` square that turns red with the border on hover, `aria-label="Stop agent"` | `onCancel` |

"Has content" means text, a command chip, a ready attachment or a pending visual annotation.

### Control strip

Left side, separated by `·` at `fg-faint`. Each control uses the shared class: 10 px, weight 600, `tracking-[0.06em]`, uppercase, gold focus ring.

| Control | Component | Shows | Opens |
|---|---|---|---|
| Attach | `FilePickerButton` | Text `Attach` (its paperclip is hidden); gold with a gold count pill when files are attached | OS picker limited to JPEG, PNG, GIF, WebP and PDF |
| Model | inline in `ChatInput` | `getModelLabel(selectedModel)` | `MenuShell` grouped by provider: providers in the fixed `GROUP_ORDER` (the subscription providers `anthropicOAuth` and `openaiCodex` first), then any other provider, then `Local (Ollama)` when the daemon is connected and has models. A provider with no listed model has no group. Each row shows the context window (`1M`, `200K`). A `Manage models…` link goes to `/settings#models`. Only enabled and available models appear, plus the current selection. |
| Effort | `EffortControl` | A four-bar meter and the level name; gold at `max` | `EFFORT_OPTIONS` from `chatSettingsStore` |
| Mode | `ModeControl` | `Sandboxed`, `Unrestricted` (error red), `Sandboxed (forced)` or `Sandboxed (consent needed)` | The two access profiles. Choosing Unrestricted without a current consent receipt opens `UnrestrictedConsentDialog`; the requested mode changes only after the acknowledgement. Disabled while streaming. The label shows the requested mode until the rollout state and consent state have loaded; it re-reads consent on the `orion://access-mode/reduced` event. |
| Project | `ProjectControl` | `All Projects` or the project name (gold when set), with its own leading `·` | The project list. Renders only before the chat starts (no runtime session id, no messages) and only when projects exist. Choosing a project binds it to the session, writes it to the conversation row when the session is already persisted, and saves a session-scoped `allow` folder permission for the project directory (`saveFolderPermission`). |

While streaming, only Mode and the agent pill disable; Attach, Model, Effort and Project stay usable.

The model, effort, mode and agent choices persist in the `orion-chat-settings` store (defaults: `sandboxed`, `DEFAULT_MODEL_ID`, `high`, no agent). The project choice lives on the active session and resets per chat. What the access modes allow is in [sdk-sandbox-and-permissions.md](../../architecture/sdk-sandbox-and-permissions.md); how model ids resolve is in [model-catalog.md](../../architecture/model-catalog.md).

Right side: `ContextCircle` once the live turn has input tokens (green, warning above 75%, error above 90%; click opens the token breakdown), and the text `Esc to stop` while streaming.

### Menus

The Model, Effort, Mode and Project menus and the context-gauge popover use `MenuShell` from `src/components/chat/ComposerMenu.tsx`: `rounded-12`, `bg-orion-bg-tertiary`, `border-orion-border-strong` and `POPOVER_SHADOW`. The agent picker does not; it is its own 300 px panel around `MentionAutocomplete`. `MenuItem` is a `menuitemradio` row with a gold `✓` when selected, optional description, right-aligned meta, and a neutral `hover:bg-white/[0.04]`. The Mode menu shows `1` and `2` beside its rows; no key handler is bound to them.

Effort, Mode and Project label their group with `MenuHeader`. The Model menu draws its provider labels inline in the same style and sets `Manage models…` off with a `border-t` line.

Dismissal differs per popover:

| Popover | Closes on |
|---|---|
| Effort, Mode, Project | `usePopoverDismiss`: outside mousedown or Escape (window listeners) |
| Agent picker | Its own outside-mousedown listener, plus a window Escape listener while open |
| Model, context gauge | Their own outside-mousedown listener only; there is no Escape handler |

`useDropDirection` (Model, Effort, Mode, Project, context gauge) measures the space between the trigger and the bottom of the viewport when the menu opens and opens upward only when the menu does not fit below (its initial value is upward). That is why these menus drop down on the launchpad and open upward in the docked composer. The agent picker uses its own rule: it opens upward when at least 380 px fit above the pill, else downward.

### Keyboard

| Key | Effect |
|---|---|
| Enter (no Shift) | Sends. Cmd/Ctrl+Enter sends too, because the handler only excludes Shift. |
| Shift+Enter | Not intercepted by `ChatInput`, and Enter alone is swallowed by `SingleParagraph`. The editor loads HardBreak, but `serialize()` emits only text and command-chip nodes, so a hard break is not part of the sent text. |
| Escape while streaming | Cancels the run, when the slash palette is closed. |
| Arrow keys, Tab, Enter, Escape with the slash palette open | Navigate, select or close the palette. Left and Right move between columns in browse mode. |

These keys run only while the editor has focus. `ChatInput` calls `preventDefault` but not `stopPropagation`, and the expanded permission card listens on `document` without checking `defaultPrevented`. With an expanded card on screen and the editor focused, Escape while streaming reaches both handlers (cancel and deny), and Cmd/Ctrl+Enter reaches both (send and allow once). The question card's Escape listener is on `window` and does not stop propagation either, so with a pending question and an expanded permission card, one Escape skips the question and denies the request.

No other shortcuts are advertised in the composer; `Esc to stop` is its only key hint. `DESIGN.md` §2 records it in the no-keyboard-shortcut-hints drift list as kept on purpose.

### Send sequence

1. `handleSend` in `ChatInput` returns early when the composer is disabled, attachments are still encoding, or there is nothing to send.
2. If ready attachments include a type the selected model cannot read (`modelSupportsAttachments`), it shows an error toast naming the model and the type, and does not send.
3. It consumes any pending prompt, serializes the editor (a command chip becomes `/label`), and prepends a `<canvas_selection>` block when a canvas element is selected.
4. It calls `onSend` with the message and the ready content blocks, then clears the canvas selection, the conversation's attachments and the editor.
5. `ChatColumn.handleSend` queues or sends the message. That path, and the restore-to-composer on failure, are in [frontend-streaming-pipeline.md](../../architecture/frontend-streaming-pipeline.md).

`ChatInputEditor.serialize()` emits only text and command-chip nodes.

### Attachments

Files enter through the `+` button, the Attach control, image paste, and dropping on the chat column. All of them go through `addAttachmentsWithToast` (`src/lib/attachments.ts`) into `attachmentStore`, scoped to the conversation id (or `default`). The store refuses more than 10 attachments per conversation and more than 50 MB in total (`MAX_ATTACHMENT_COUNT`, `MAX_TOTAL_SIZE_BYTES`); the refusal message becomes an error toast. A file that fails `validateFile` stays as a `rejected` chip with its reason; an oversized image is resized before encoding instead of rejected. The Attach picker accepts only JPEG, PNG, GIF, WebP and PDF; the `+` input has no type filter, so other types reach validation. The `+` and Attach controls disable at 10, and an image paste at 10 is swallowed without a toast. Paste turns clipboard images into `pasted-image-{time}-{n}.{ext}` files. A pasted text that is a single http(s) URL raises the `CaptureLinkChip` (`Save {host} to Resources?` with a Save button), which sends `/capture-url {url}` when accepted.

Dropping a file shows a column-scoped overlay (`bg-orion-bg/60` scrim with a dashed gold `Drop to attach` panel, red for an unsupported first item). `DragDropZone` keeps only JPEG, PNG, GIF, WebP and PDF files and drops the rest without a message. The panel's helper line names spreadsheets, plain text and a 25 MB per-file limit; neither the drop filter nor `attachmentStore` applies them.

Text staged from elsewhere arrives two ways:

- The `initialText` prop (launchpad row drafts) fills the editor once per distinct value and never sends.
- A `pendingPromptStore` entry (writers: `rg -l "setPending\(" src`; they include the canvas selection toolbar, Studio actions, the launchpad hand-off and restored failed sends) fills the editor and injects its content blocks as attachments. `ChatColumn` then auto-sends it once the machine is `idle` and the session is ready, unless the entry has `autoSend: false` (the restore path sets that). A visual-annotation entry shows `VisualAnnotationPreview` instead of attachment chips.

## Tokens and primitives

| Need | Use |
|---|---|
| Body text in turns | `text-orion-md` (14 px) |
| Rows, thinking, tool names | 13 px (`text-[13px]` or `text-orion-base`) |
| Control strip, menu labels, meta | 10 px (`text-[10px]`, `text-orion-2xs`) |
| Surfaces | `bg-orion-bg` (column), `bg-orion-surface` (bubble, shell, cards), `bg-orion-bg-tertiary` (send button, menus) |
| Gold | `text-orion-gold` / `bg-orion-gold` for active state, the send glyph with content, selection ticks and the agent dot |
| Status | `orion-error`, `orion-warning`, `orion-success` |
| Radius | `rounded-userbubble` (user bubble), `rounded-12` (menus), `rounded-card` (queued bubble); the input shell, cards and banners are square |
| Popover shadow | `POPOVER_SHADOW` in `ComposerMenu.tsx` |
| Buttons in cards | `Button` from `src/components/ui/button` |
| Icons | `lucide-react` and `IconifyIcon`; see [icons.md](icons.md) |
| Motion | `motion/react` with `DURATION` and `EASE` from `src/lib/motion/tokens.ts` |

Font sizes in these components are mostly arbitrary pixel classes, not the `text-orion-*` scale. `npm run design:primitives-lint` scans `src/components/ui` only, so nothing in `src/components/chat/` is token-gated. Token definitions are in [orion-design-tokens.md](orion-design-tokens.md); shared component rules are in [orion-component-standards.md](orion-component-standards.md).

## Changing it safely

- Do not wrap the launchpad or the message list in `AnimatePresence`, and do not share a `layoutId` between the launchpad composer and the docked one. Both leave a stale launchpad mounted under React 19 Strict Mode ([motion-conventions.md](motion-conventions.md)).
- Keep send out of the shell and never solid gold. Keep one gold action per view: the agent dot, the send glyph with content and the active control-strip states (Attach with files, a selected project, `max` effort) are the gold already in the composer.
- A new activity item type needs a case in `ActivityStreamV3`, a rule in `shouldHideTool` or `isRenderableItem` if it should stay hidden, and a summary in `generateSummary`. An unhandled type renders nothing.
- A new composer control should use `MenuShell`, `MenuItem`, `MenuHeader`, `usePopoverDismiss` and `useDropDirection` (the Effort, Mode and Project pattern), and accept the shared control class from `ChatInput`. A menu that always opens upward clips at the top of the launchpad's scroll container.
- Any global key listener in the chat surface must check `isElementHidden` (`src/lib/dom-visibility.ts`). The chat stays mounted but hidden while other views are open, so an unchecked Escape listener acts from another page.
- Zustand selectors here return stable empty constants (for example `EMPTY_ATTACHMENTS` in `ChatInput`). A fresh `[]` from a selector re-renders on every store change.
- Tests live in `tests/unit/components/chat/` (`ls tests/unit/components/chat`). Stories: `rg --files src/components/chat -g "*.stories.tsx"`.

## Key files

| Path | Owns |
|---|---|
| `src/components/chat/ChatColumn.tsx` | Column layout, banners, error and billing states, bottom slot, send handoff |
| `src/components/chat/MessageArea.tsx` | Scroll container, width, auto-scroll |
| `src/components/chat/UserMessage.tsx` | User bubble and action row |
| `src/components/chat/AgentMessage.tsx` | Assistant turn, segmentation, markdown components |
| `src/components/chat/ActivityStreamV3/` | Activity chain, summary row, thinking, tool, skill, subagent, question rows |
| `src/components/chat/permission/` | Floating overlay, permission card, actions, previews |
| `src/components/chat/A2UIQuestionSurface.tsx` | Bottom question card |
| `src/components/chat/ErrorCard.tsx` | Error card variants |
| `src/components/chat/QueuedMessageBubble.tsx`, `InterruptedWorkBanner.tsx`, `CompactBoundaryToast.tsx`, `AgentInterruptStack.tsx` | Queue ghosts and banners |
| `src/components/chat/ChatInput.tsx` | Composer shell, send/stop, control strip, keys, paste |
| `src/components/chat/ChatInputEditor.tsx` | Tiptap editor and serialization |
| `src/components/chat/AgentPrefixPill.tsx` | Agent picker |
| `src/components/chat/ComposerMenu.tsx` | Menu primitives and drop direction |
| `src/components/chat/ModeControl.tsx`, `EffortControl.tsx`, `ProjectControl.tsx`, `ContextCircle.tsx` | Control-strip controls |
| `src/components/chat/DragDropZone.tsx` | Drop overlay and type filter |
| `src/stores/attachmentStore.ts` | Attachment limits, encoding, rejection |
| `src/stores/chatSettingsStore.ts` | Persisted model, effort, access mode, agent |
| `design-system/styles/globals.css` | `rounded-userbubble`, `blink-cursor`, `.text-shimmer`, reduced-motion resets |
| `src/lib/feature-flags.ts` | `ENABLE_FLOATING_PERMISSIONS`, `DEV_SHOW_COMPLETION_STATS` |

## Related docs

- [frontend-streaming-pipeline.md](../../architecture/frontend-streaming-pipeline.md): the machine, events, queue and save path behind this UI
- [new-chat-launchpad.md](new-chat-launchpad.md): the empty-chat Command Center
- [markdown-rendering.md](markdown-rendering.md): prose and code rendering
- [motion-conventions.md](motion-conventions.md): motion tokens and the launchpad swap rule
- [orion-component-standards.md](orion-component-standards.md): shared component rules
- [app-shell-layout.md](app-shell-layout.md): the columns around the chat
- [sdk-sandbox-and-permissions.md](../../architecture/sdk-sandbox-and-permissions.md): what permission and access-mode choices do
- [ai-with-you-gate.md](ai-with-you-gate.md): the user-owned-seam rule the staged composer follows
