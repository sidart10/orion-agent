> Last verified against code: **2026-11-11**.

# New-Chat Launchpad → Command Center Home

**Design authority:** repo-root `DESIGN.md` §2 (Home lock) and §12 (Command Center row, new-chat blank-slate rule). This doc is the long-form spec; the shipped component is the reference implementation.

**Code:** `src/components/chat/LaunchpadView.tsx` (rendered by `ChatColumn.tsx`), `src/components/chat/LaunchpadStarters.tsx`. Contract tests: `tests/unit/components/chat/LaunchpadView.spec.tsx`.

The blank-slate / new-chat surface is the **chat-first Command Center**: the composer is the centered hero, wrapped in real-data modules. Any surface that opens with an empty chat (first run, "+ New chat", blank state after a session switch) uses it. Never drop the user into a bottom-docked composer over a blank content area.

## When it shows

`ChatColumn.tsx` renders `<LaunchpadView>` inside `MessageArea` when `!hasMessages && !activeQuestion && !error`: the session has no messages, no AskUserQuestion is pending, and the streaming machine holds no error. On a failed first turn the launchpad unmounts so the inline error card is reachable. Once the first message lands, the chat stream and the bottom-docked composer replace it.

## Structure (top to bottom, max-width 920px column)

1. **Greeting**: `Good {morning|afternoon|evening}, {FirstName}.` (nameless when `authStore.user.displayName` is unset), 30px, `font-serif` class, which resolves to Inter (`--font-serif` in `src/app/globals.css`). The time-of-day word recomputes on window `focus` and on a 5-minute interval. No ✲ ornament.
2. **Composer**: the shared `ChatInput` (640px max, placeholder "Ask anything, or hand off a task…"): `AgentPrefixPill` inline-left, the editor, a `+` attach button. Its control strip (Attach · model · effort · mode · `ProjectControl`) is the scope line; there is no separate caps row. Send is a small `bg-orion-bg-tertiary` bordered ⏎ control (gold text + `border-orion-gold/40` when there is content), **never a solid gold square**.
3. **No hero stat line** above the composer. The spec "does NOT render the stat line above the composer" locks this.
4. **Starters (new users only)**: when `hasUserCreatedData()` resolves `false` (and the needs-attention and stats reads are not loading), `LaunchpadStarters` shows four plain prompts in place of the grid. Three stage a draft into the composer; "What can you actually do?" sends immediately.
5. **Command grid**: `minmax(0, 1fr) 312px`, measured off the launchpad's own width with a `ResizeObserver` (stacks to one column when the content width drops below 700px; horizontal padding steps 20/32/48px). LEFT: **Needs you today** (`useNeedsAttention(5)`) + **In progress** (`useInProgressTasks(6)`). RIGHT: **Active projects** (`useActiveProjectsWithCounts(6)`) + **Automations** (`useCronStore`: up to four healthy jobs, plus one summary row for paused or failing jobs). The grid renders only when at least one module has rows. A calm static skeleton covers the first paint; a failed read shows "Couldn’t load your command center." + Retry, never a fake empty state.
6. **Footer stat**: `N notes · N sessions · N life areas — your second brain, indexed` (only when notes > 0).

## Data flow

| Module | Hook | Store | Source query |
|---|---|---|---|
| Needs you today | `useNeedsAttention` (`src/hooks/useNeedsAttention.ts`) | `homeModulesStore.needsAttention` + `needsAttentionStatus` | `getNeedsAttentionTasks` (`src/lib/para/queries/tasks.ts`) |
| In progress | `useInProgressTasks` (`src/hooks/useCommandCenter.ts`) | `homeModulesStore.inProgressTasks` | `getInProgressTasks` (`tasks.ts`) |
| Active projects | `useActiveProjectsWithCounts` (`useCommandCenter.ts`) | `homeModulesStore.activeProjects` | `getActiveProjectsWithOpenCounts` (`src/lib/para/queries/projects.ts`) |
| Footer stat | `useHomeStats` (`useCommandCenter.ts`) | `homeModulesStore.homeStats` + `homeStatsStatus` | `getHomeFooterStats` (`src/lib/para/queries/home-stats.ts`) |
| Starters gate | local `useState` in `LaunchpadView` | none | `hasUserCreatedData` (`home-stats.ts`) |
| Automations | direct `useCronStore` selector | `cronStore.jobs` | `cronStore.loadJobs()`, called once on mount (cron jobs are not loaded app-wide) |

`src/stores/homeModulesStore.ts` is a stale-while-revalidate cache. The launchpad unmounts on every view switch; on a revisit the cached rows render at once while each hook reloads in the background. Each loader has its own in-flight promise guard, so several hook instances and listeners never stack queries. An `epoch` counter, bumped by `reset()` (wired into `src/lib/store-reset.ts` for sign-out, see [frontend-stores.md](../../architecture/frontend-stores.md#the-sign-out-reset-contract)), discards a load that resolves after a reset. Needs-attention and home-stats fail to empty/zero with status `'error'`, which drives the Retry row; the two list modules keep their previous rows on failure.

Every hook, and the starters gate, re-runs on the `para-entity-synced` window event. The Retry button dispatches that same event.

## What happens on interaction

All handlers live in `ChatColumn.tsx` and are passed to `LaunchpadView` as props.

| User action | Handler | Effect |
|---|---|---|
| Submit the composer | `handleSend` | Same path as the docked composer: enqueues on `composerQueueStore` if the streaming session is not ready yet (or the queue is non-empty), otherwise detects slash commands and calls the streaming machine's `send`. A rejected send restores the text to the composer through `pendingPromptStore` (`autoSend: false`) with a toast. |
| Click a Needs-you-today row | `handleTaskActivate` | Scopes the chat to the task's project, then stages `Let's work on: {title}` as the composer's `initialText`. Nothing is sent; the user owns the send. |
| "Ask Orion to handle it" (row CTA) | `handleTaskHandoff` | Scopes the chat, then writes an auto-send prompt to `pendingPromptStore`; the auto-send effect in `ChatColumn` sends it once the session is ready. |
| Click an In-progress row or "Resume in chat" | `handleInProgressActivate` | Scopes the chat. If `task.sessionId` matches a `recentSessions` entry, switches to that session (`useSessionSwitch`); otherwise hands off a "continue" prompt through `pendingPromptStore`. |
| Click an Active-projects row | `handleProjectActivate` | `projectStore.enterProjectView(project.id)`. |
| Click an Automations row | `handleAutomationActivate` | `layoutStore.setViewMode('automations')`. |
| Click a staging starter | `setLaunchpadDraft` | Stages the starter text into the composer. |

"Scopes the chat" is `scopeChatToProject`: a pure Zustand update (`sessionStore.updateSessionProject` on the active conversation, plus `projectStore.setCurrentProjectId`). It makes no IPC call, so it is safe on an ephemeral session. The send path reads `activeSession.projectId`.

The launchpad composer passes `activeSession.conversationId` to `ChatInput`, so attachments dropped on the blank slate land in the bucket `handleSend` reads.

## Interaction model (AI-WITH-YOU)

- **Every item is one click into a SCOPED chat.** A plain "Needs you today" row click STAGES context (composer pre-filled; the user owns the send). The gold "Ask Orion to handle it" CTA is the explicit one-click hand-off (auto-send). An "In progress" row and its "Resume in chat" CTA do the same thing: resume the task's session, or hand off a "continue" prompt (auto-send) when that session is not in `recentSessions`. See [ai-with-you-gate.md](ai-with-you-gate.md).
- **Launchpad ↔ chat is an instant swap**: no `AnimatePresence` wrapper and no shared composer `layoutId` (both produce a React 19 Strict Mode zombie launchpad). Only the dock composer in `ChatColumn.tsx` has a short entrance. See [motion-conventions.md](motion-conventions.md) Rule 7.
- **A new session is ephemeral** (no DB row) until the first streamed delta. `promoteEphemeralOnFirstDelta` (`src/lib/sdk/streaming-session/tauri-event-handlers.ts`) then calls `ensure_session_row` and `sessionStore.promoteEphemeral`, keeping the same `conversationId`. The full pattern is in [orion-session-tables.md](../../architecture/orion-session-tables.md).

## Hard rules

1. No bottom-dock in the blank state.
2. No visible `/slash` syntax (placeholder, rows, hints).
3. No colored reason chips; no keyboard-shortcut hints.
4. No cross-project Kanban/List/Calendar boards and no hero stat line: the home is action surfaces, not a dashboard.
5. Real data only: no fabricated fixture rows.
6. Gold scarcity: affiliation pills are neutral. In `LaunchpadView` itself, gold appears only on the row CTAs ("Ask Orion to handle it", "Resume in chat", revealed on hover or focus), the load-error Retry link, the hot-project dot and count, and focus rings. The shared composer adds its own gold: the agent dot, the send glyph when there is content, and active states in its control strip (Attach and its count badge once files are attached, `ProjectControl` once a project is selected, `EffortControl` at `max`); see [chat-stream-and-composer.md](chat-stream-and-composer.md).

## Known drift

- `SectionLabel` in `LaunchpadView.tsx` renders a label plus a trailing `bg-gradient-to-r` hairline, which `DESIGN.md` §2 bans ("gradient rules, section-line dividers"); the code comment calls it a "blessed Rule-6 header".

## The `command-center` component folder

Despite its name, `src/components/command-center/` is not part of the launchpad; `LaunchpadView` imports nothing from it. Its live consumers are the project views and the command palette: `TaskDetailPanel` (`ProjectDashboard.tsx`), `InlineTaskForm` and `DateChip` (`TaskListView.tsx`), `DateChip` (`ProjectSettingsView.tsx`) and `QuickPromptInput` (`CommandPaletteModal.tsx`). `KanbanBoard`, `TaskCard` and `FilterBar` are exported from the folder's `index.ts` but no file in `src/` renders them; the project task board is `src/components/project/ProjectTasksBoard.tsx`. Regenerate the consumer list with:

```bash
rg -n "from ['\"]@/components/command-center" src
```

## Related docs

- [chat-stream-and-composer.md](chat-stream-and-composer.md): the shared `ChatInput` composer and the chat that replaces the launchpad
- [ai-with-you-gate.md](ai-with-you-gate.md): the stage-versus-hand-off rule the rows follow
- [motion-conventions.md](motion-conventions.md): why the launchpad has no motion
- [frontend-streaming-pipeline.md](../../architecture/frontend-streaming-pipeline.md): the send, queue and auto-send path behind the handlers
- [orion-session-tables.md](../../architecture/orion-session-tables.md): the ephemeral-session pattern
- [product-surface-map.md](../../architecture/product-surface-map.md): where the home sits among the other surfaces
- [orion-component-standards.md](orion-component-standards.md): section labels, pills and status dots
