> Last verified against code: **2026-11-11**.

# App shell layout

This doc gives the layout contract of the main window as the code builds it: the regions, their widths and breakpoints, how they collapse and resize, the z-index layers, the scroll containers, and the tokens behind each size. Read it before you change a pane size, add an overlay, or add a breakpoint rule. How the shell is assembled in React (gates, providers, `viewMode` routing) is in [frontend-app-shell.md](../../architecture/frontend-app-shell.md). Canvas internals are in [canvas-panel.md](../../architecture/canvas-panel.md). The chat column's inside is in [chat-stream-and-composer.md](chat-stream-and-composer.md). Token values and the design rules are in root `DESIGN.md` §5; theme colours are in [theme-cascade.md](theme-cascade.md).

## Window and title bar

The Tauri window in `src-tauri/tauri.conf.json` (`app.windows[0]`) opens at 1280 x 800, with a minimum of 1024 x 600. It sets no `decorations`, `titleBarStyle` or `hiddenTitle` key, so the window keeps the native title bar. No element in `src/` carries `data-tauri-drag-region`, and nothing calls `startDragging`. The web content starts below the native title bar, and the app defines no drag region of its own. Check with:

```bash
rg -n "data-tauri-drag-region|startDragging|titleBarStyle|decorations" src src-tauri/tauri.conf.json
```

It prints nothing today. If you hide the native title bar, you must add drag regions yourself, or the window cannot be moved.

## Regions

`AppShellContent` in `src/components/layout/AppShell.tsx` renders one flex row: `flex h-screen bg-orion-bg max-w-[100vw] overflow-x-hidden`. From left to right:

| Region | Component | Width | Shown when |
|---|---|---|---|
| Left sidebar | `Sidebar` (`src/components/sidebar/Sidebar.tsx`) | 240 to 380px expanded, 48px collapsed, 240px as an overlay | Always (in flow, or as an overlay below 1024px) |
| Main pane | `ChatColumn` through `ChatColumnHost`, or the `ActiveView` surface | Takes the rest (`flex-1`) | Always |
| Context rail | `ContextSidebar` (`src/components/context/ContextSidebar.tsx`), or `ProjectContextSidebar` on a project landing | 280 to 520px (chat rail), 320px (project rail), 0 when collapsed | `viewMode === 'chat'` or a project landing is open |
| Canvas pane | `CanvasColumn` (`src/components/canvas/CanvasColumn.tsx`) | A resizable panel, a 480px column, or full width | `isCanvasOpen`, and the view does not suppress the canvas |

The chat column stays mounted on every view. On a view in `NON_CHAT_VIEWS` (`AppShell.tsx`), or on a project landing, its wrapper gets `hidden`, and `ActiveView` renders beside it. The context rail and canvas sit inside the main area, to the right of the chat column, not as siblings of the sidebar.

The main area is wrapped in `AppErrorBoundary` (`src/components/layout/AppErrorBoundary.tsx`). A render error inside it replaces the main area only; the sidebar stays. The fallback panel is `flex flex-col h-full` with no `flex-1`, so it takes its content width rather than the rest of the row.

Only `/` (`src/app/page.tsx`) renders `AppShell`. `/settings`, `/explore`, `/ask` and the `/memory/*` pages are separate routes that render without the sidebar or this layout.

## Breakpoints

`useBreakpoint()` in `src/hooks/useMediaQuery.ts` is the only source of layout breakpoints. It is read by `AppShellContent` and `ChatHeader`. List the queries with:

```bash
rg -n "useMediaQuery\('" src/hooks/useMediaQuery.ts
```

| Flag | Query | Effect in the shell |
|---|---|---|
| `isDesktop` | `(min-width: 1280px)` | Nothing reads it. Desktop is the case where the other flags are false. |
| `isLaptop` | `(min-width: 1024px) and (max-width: 1279px)` | `isSidebarCollapsed` (sidebar forced to 48px) and `isCanvasOverlay` |
| `isTablet` | `(max-width: 1023px)` | `isSidebarOverlay`, `isCanvasOverlay`, `isCanvasFullWidth` |
| `isMobile` | `(max-width: 767px)` | Nothing reads it. |

Rules that follow from the code:

- The window minimum is 1024px wide, so the Tauri app only reaches the laptop and desktop layouts. The tablet layout (hamburger, overlay sidebar, full-width canvas) appears only when the frontend runs in a browser narrower than 1024px, for example `npm run dev`.
- The default window width, 1280px, is the desktop layout.
- `useMediaQuery` returns `false` until the component mounts. The first client render therefore uses the desktop layout, and switches after mount if the viewport is narrower.
- The CSS variables `--orion-breakpoint-desktop`, `--orion-breakpoint-laptop` and `--orion-breakpoint-tablet` in `design-system/styles/globals.css` are not read by the hook. Changing them changes nothing. Change the query strings in `useBreakpoint()`.

## Left sidebar

### Expanded (desktop)

The in-flow sidebar is an `<aside>` with `relative shrink-0 h-screen bg-orion-bg-secondary border-r border-orion-border`. Its width is an inline style set from `useLayoutStore.sidebarWidth` (`src/stores/layoutStore.ts`).

| Constant (`layoutStore.ts`) | Value |
|---|---|
| `SIDEBAR_WIDTH_DEFAULT` | 240 |
| `SIDEBAR_WIDTH_MIN` | 240 |
| `SIDEBAR_WIDTH_MAX` | 380 |

Resize sequence:

1. `pointerdown` on the right-edge handle (`data-testid="sidebar-resize-handle"`, `absolute top-0 right-0 h-full w-1.5 cursor-col-resize z-10`) starts the drag. The body gets `user-select: none` and `cursor: col-resize`.
2. Each `pointermove` writes `clampSidebarWidth(clientX - left)` straight to `aside.style.width`. The width transition is turned off while dragging.
3. `pointerup` calls `setSidebarWidth`, which clamps again, writes the value to `localStorage['orion-sidebar-width']`, and updates the store.
4. Double-click on the handle sets the width back to `SIDEBAR_WIDTH_DEFAULT`.

On load the store reads `localStorage['orion-sidebar-width']` and clamps it. A missing or non-numeric value gives 240. Sign-out runs `useLayoutStore.reset()` (from `src/lib/store-reset.ts`), which sets the in-memory width to 240 but leaves the stored value, so the next launch reads the old width again.

### Collapsed (laptop, or manual)

The sidebar is collapsed when `isSidebarCollapsed || isSidebarManuallyCollapsed`. Collapsed, it uses the class `w-sidebar-icon-only` (48px), drops the inline width, and hides the resize handle. It shows a gold "O" instead of the wordmark, an icon-only New Session button with a tooltip, icon-only nav items, at most 3 recent sessions, and no pinned or projects sections.

`isSidebarManuallyCollapsed` is toggled by Cmd+[ (`KeyboardShortcutProvider`), the sidebar button in `ChatHeader` (hidden when the sidebar is an overlay), and the "Toggle sidebar" command-palette entry. It is not persisted. At the laptop breakpoint the sidebar stays collapsed whatever this flag says, because the breakpoint flag is OR-ed in.

The width change animates with `transition-all duration-300 ease-luxury`.

### Overlay (below 1024px)

1. `AppShellContent` renders a fixed header (`data-testid="tablet-header"`, `fixed top-0 left-0 h-18 z-30`, 72px tall) holding `HamburgerMenu` (a 44 x 44px button).
2. The sidebar becomes `fixed left-0 top-0 h-screen z-50 w-sidebar` (240px; the user width does not apply), sliding with `translate-x-0` / `-translate-x-full` over `duration-300 ease-luxury`.
3. `Backdrop` (`src/components/layout/Backdrop.tsx`) covers the window at `z-40` with `bg-black/50`. Clicking it closes the sidebar.
4. Esc closes the sidebar. On open, focus moves to the first focusable element inside it. Tab is not confined to the sidebar.
5. When the viewport grows past 1023px while the overlay is open, an effect in `AppShellContent` closes it.

## Main pane

The chat column (`<main>` in `src/components/chat/ChatColumn.tsx`) is `flex-1 min-w-0 flex flex-col h-full overflow-hidden relative`. `min-w-0` lets the resizable split, not the chat content, set the width floor. Top to bottom it holds:

- `ChatHeader`: `h-header` (80px, from `--height-header` / `--orion-header-height`), `bg-orion-bg/50`, `shrink-0`, no bottom border.
- `CompactBoundaryToast` and `AgentInterruptStack` (each renders only when it has something to show).
- `MessageArea`: the chat scroll container (`flex-1 overflow-y-auto overflow-x-hidden`), with an inner `max-w-4xl mx-auto` column. With no messages, no pending question and no error it holds `LaunchpadView`, whose composer is centred inside the scroll area.
- The bottom slot: `A2UIQuestionSurface` while a question is pending; otherwise the dock `ChatInput`, rendered only once the chat has messages.
- `FloatingPermissionOverlay`, when `FEATURES.ENABLE_FLOATING_PERMISSIONS` is on and permissions are pending: `absolute bottom-[88px] left-4 right-4 z-[45]`, positioned against the `relative` chat column.
- `TerminalOverlay` when `isTerminalOpen`: `absolute bottom-0 left-0 right-0 z-30`, height `terminalHeight`% of the chat column. `setTerminalHeight` clamps it to 20 to 80; the default is 45. `terminalHeight` lives in the non-persisted `useLayoutStore`, so it returns to 45 on reload. Cmd+` toggles the terminal.

Full-page surfaces render through `ActiveView` in the same slot. Their inner grids are inline `gridTemplateColumns` values: `280px 1fr` in the Studio tabs and `LibraryColumn`, and `200px 1fr` or `220px 1fr` in the Studio workspaces. List them with:

```bash
rg -n "gridTemplateColumns" src/components/studio src/components/library/LibraryColumn.tsx
```

The `/settings` route uses `SettingsLayout` (`src/components/settings/SettingsLayout.tsx`): it is `flex h-screen overflow-hidden` with `SettingsNav` (`w-[240px] shrink-0 sticky top-0 h-screen`) and a `main` that scrolls (`flex-1 overflow-y-auto`). The app sidebar is not rendered there.

## Context rail

`ContextSidebar` is an `<aside>` with `relative flex flex-col shrink-0 overflow-hidden bg-orion-bg-secondary border-l border-orion-border`. Its width is an inline style: 0 when collapsed, otherwise `useRailUiStore.width` (`src/stores/railUiStore.ts`).

| Constant (`railUiStore.ts`) | Value |
|---|---|
| `RAIL_MIN_WIDTH` | 280 |
| `RAIL_MAX_WIDTH` | 520 |
| `RAIL_DEFAULT_WIDTH` | 320 |

- The left-edge handle (`absolute left-0 inset-y-0 w-1.5 z-20 cursor-col-resize`) resizes on `mousedown`/`mousemove`. Each move calls `setWidth`, which clamps. Dragging left widens the rail.
- The store is a zustand `persist` store under `localStorage['orion-rail-ui']`. Width, the Files card lens and the collapsed card flags survive reloads and remounts. Sign-out does not reset it.
- Collapse fades the rail (`opacity-0`) and sets width 0 with `transition-all duration-300`; during a drag only opacity transitions.
- The card stack inside is the rail's scroll container (`flex-1 overflow-y-auto p-[10px] flex flex-col gap-2`).

`ProjectContextSidebar` (`src/components/project/ProjectContextSidebar.tsx`) uses the fixed class `w-context` (320px), has no resize handle, and returns `null` when collapsed.

`isContextSidebarCollapsed` lives in `useLayoutStore` and is not persisted. The `ChatHeader` rail button toggles it. Opening the canvas collapses the rail; closing the canvas expands it again only if the rail was expanded when the canvas opened (`contextWasExpandedRef` in `AppShellContent`).

## Canvas pane

`AppShellContent` picks one of two layouts:

```ts
const isFullPageMode = viewMode === 'canvas-app';
const canvasSuppressed = isCanvasSuppressedView(viewMode);
const useResizableLayout =
  isCanvasOpen && !isCanvasOverlay && !isFullPageMode && !canvasSuppressed;
```

### Resizable split (desktop, canvas open)

A `react-resizable-panels` `Group` (`orientation="horizontal"`, `className="flex-1"`) with two panels and `CanvasResizeHandle` between them.

| Panel | `id` | `defaultSize` | `minSize` | Other |
|---|---|---|---|---|
| Chat + `ActiveView` + context rail | `chat` | 50 | 40 when `isFullPageLeftPanel`, else 20 | `collapsible` |
| Canvas (`CanvasColumn isResizable`) | `canvas` | 50 | 30 when `isFullPageLeftPanel`, else 50 | |

- The code passes bare numbers for `defaultSize` and `minSize`, and its `setLayout` calls use values that sum to 100. The unit of a bare number in a size prop is defined by `react-resizable-panels` (`^4.12.2` in `package.json`); read that version's documentation before you rely on these minimums or change them.
- `isFullPageLeftPanel` is true for `gallery`, `marketplace` and `automations`. All three are in `FULL_PAGE_VIEWS`, so `isCanvasSuppressedView` is true for them and the split is never built on those views. The split appears only on `chat` (including a project landing) and `resources` (Library), which is in neither set.
- `useDefaultLayout({ id: 'orion-canvas-split-v1' })` persists the split. `handleLayoutChanged` skips persistence while the canvas is fullscreen.
- Canvas fullscreen (`canvasStore.isCanvasFullscreen`) calls `groupRef.current.setLayout({ chat: 0, canvas: 100 })`. Leaving it sets `{ chat: 50, canvas: 50 }`. Leaving the resizable layout (for example by crossing a breakpoint) turns fullscreen off.
- `CanvasResizeHandle` (`src/components/canvas/CanvasResizeHandle.tsx`) is a `Separator`, `w-1.5`, transparent with a gold tint on hover and drag, and a `w-0.5 h-8` grip.
- In this mode `CanvasColumn` is `h-full bg-orion-surface border-l border-orion-border overflow-hidden`; the panel sets the size.

### Flat layout (every other case)

A `flex-1 flex relative overflow-hidden` row holds the chat host, `ActiveView`, the rail, and `CanvasColumn` with `isOverlay={isCanvasOverlay}` and `isFullWidth={isCanvasFullWidth}`. `CanvasColumn` is skipped when the view suppresses the canvas.

| Case | `CanvasColumn` classes | Backdrop |
|---|---|---|
| Desktop, canvas closed, or `canvas-app` view | `absolute top-0 right-0 h-full w-canvas z-40`, slid off with `translate-x-full` when closed | None |
| Laptop (overlay) | `fixed top-0 right-0 h-screen z-50 w-canvas` (480px) | `fixed inset-0 bg-black/20 z-40`, click closes |
| Below 1024px (overlay, full width) | Same, with `w-full` | Same |

In overlay mode `useFocusTrap` traps focus in the canvas, Esc closes it, and focus returns to the trigger. In every mode the global Esc shortcut in `KeyboardShortcutProvider` also closes the canvas, but only after the command palette, the bug report and the terminal are closed (it closes one per press, in that order). The overlay and absolute variants slide with `transition-transform duration-300 ease-luxury`. The canvas opens and closes from the `ChatHeader` canvas button and Cmd+] (`KeyboardShortcutProvider`).

Two guards keep the canvas off full-page views: `setViewMode` closes the canvas when entering a `FULL_PAGE_VIEWS` mode, and `isCanvasSuppressedView` blocks rendering however `isCanvasOpen` became true. Both live in `src/stores/layoutStore.ts`. A view list copied elsewhere instead of calling `isCanvasSuppressedView` lets a stale canvas render on top of a full-page view.

## Z-index layers

No z-index CSS variables exist; layers are Tailwind `z-*` classes, a few arbitrary values (`z-[45]`, `z-[100]`) and a few inline `zIndex` styles. Find the arbitrary and inline ones across the app with:

```bash
rg -n "\bz-\[|zIndex:" src --glob "*.tsx" --glob "!**/*.test.*" --glob "!**/*.stories.*"
```

Regenerate the shell's part of the scale-class inventory with:

```bash
rg -n "\bz-(10|20|30|40|50)\b" src/components/layout src/components/sidebar/Sidebar.tsx src/components/canvas/CanvasColumn.tsx src/components/context/ContextSidebar.tsx src/components/terminal/TerminalOverlay.tsx src/components/ui/dialog.tsx src/components/ui/tooltip.tsx src/components/ui/dropdown-menu.tsx src/components/credentials/ByokFailureBanner.tsx
```

The `Backdrop` z-index is a prop (`zIndex`, default `'z-40'`), so the command shows its type and default rather than a class string.

| Layer | Elements |
|---|---|
| `z-10` | Sidebar resize handle (inside the sidebar) |
| `z-20` | Context rail resize handle (inside the rail) |
| `z-30` | Tablet hamburger header (fixed); `TerminalOverlay` (absolute inside the chat column) |
| `z-40` | Sidebar `Backdrop` (`bg-black/50`); canvas overlay backdrop (`bg-black/20`); desktop flat-layout `CanvasColumn` (absolute) |
| `z-[45]` | `FloatingPermissionOverlay` (absolute inside the chat column, above `TerminalOverlay`) |
| `z-50` | Overlay sidebar; overlay `CanvasColumn`; `DialogOverlay` (`bg-black/80 backdrop-blur-xs`) and `DialogContent` (`max-w-lg`, `p-6`); `TooltipContent`; `DropdownMenu` content; `ByokFailureBanner` (`fixed top-0 left-0 right-0`) |
| `z-[100]` | `ImageLightbox`, `PDFPreviewDialog` and the `PDFAttachmentActions` dialogs (`fixed inset-0`, rendered in place, no portal) |

`KillSwitchOverlay` and `UpdateRequiredOverlay` are also `fixed inset-0 z-50`, but `AppShell` returns them instead of the shell (gate early returns), so they never stack with it.

The shell's own overlays and the shared Radix primitives sit at `z-50`, so between two `z-50` layers the later one in the DOM wins. Radix dialogs, tooltips and menus render through portals at the end of `body`, so they land above the in-tree `z-50` overlays. The chat lightbox and PDF dialogs use `z-[100]`, which puts them above every `z-50` layer as long as none of their ancestors creates a stacking context (a `transform`, `opacity` below 1 or a `z-index` on a positioned ancestor would trap them). When the overlay sidebar is open, the backdrop (`z-40`) covers the hamburger header (`z-30`); closing is by backdrop click or Esc.

## Scroll containers

| Container | Element | Classes |
|---|---|---|
| Shell row | `data-testid="app-shell"` | `h-screen overflow-x-hidden`; no vertical scroll |
| Sidebar list | `data-testid="sidebar-nav"` | `flex-1 overflow-y-auto` (pinned, projects, recent sessions) |
| Chat messages | `MessageArea` | `flex-1 overflow-y-auto overflow-x-hidden` |
| Context rail cards | Inner div of `ContextSidebar` | `flex-1 overflow-y-auto` |
| Project rail cards | Inner div of `ProjectContextSidebar` | `flex-1 overflow-y-auto` |
| Settings content | `main` in `SettingsLayout` | `flex-1 overflow-y-auto` |

Each region that scrolls sets `h-full`/`h-screen` and `overflow-hidden` on its parent. A new region that drops `min-w-0` or `overflow-hidden` on its flex parent pushes the row wider than the window; the shell's `overflow-x-hidden` then clips it instead of showing a scrollbar.

## Tokens

Layout sizes come from the `@theme` block in `src/app/globals.css`. Each shell size is defined twice there: a `--width-*` or `--height-*` entry with a literal px value, and a `--spacing-*` entry that reads the matching `--orion-*` variable in `design-system/styles/globals.css`. Both carry the same value today. Find the classes in use with:

```bash
rg -n -o "\b(w|h)-(sidebar-icon-only|sidebar|canvas|context|header)\b" src/components
```

| Class | Value | Variables (literal; via `--orion-*`) | Consumer |
|---|---|---|---|
| `w-sidebar` | 240px | `--width-sidebar`; `--spacing-sidebar` → `--orion-sidebar-width` | Overlay sidebar only |
| `w-sidebar-icon-only` | 48px | `--width-sidebar-icon-only`; `--spacing-sidebar-icon-only` → `--orion-sidebar-icon-only` | Collapsed sidebar |
| `w-canvas` | 480px | `--width-canvas`; `--spacing-canvas` → `--orion-canvas-width` | Flat-layout and laptop canvas |
| `w-context` | 320px | `--width-context`; `--spacing-context` → `--orion-context-width` | `ProjectContextSidebar` |
| `h-header` | 80px | `--height-header`; `--spacing-header` → `--orion-header-height` | `ChatHeader` |
| `h-18` | 72px | `--spacing-18` | Tablet hamburger header |
| `ease-luxury` | `cubic-bezier(0.4, 0, 0.2, 1)` | `--ease-luxury` → `--easing-luxury` | Sidebar, rail, canvas and backdrop transitions |

The `@theme` block also defines `--width-sidebar-collapsed` (72px), `--width-rail` (64px), `--width-chat` (480px), `--height-header-compact` (70px), `--max-width-content` (850px) and `--max-width-content-wide` (1200px). None has a consumer in `src/` today; check with:

```bash
rg -n "\b(w|h)-(sidebar-collapsed|rail|chat|header-compact)\b|max-w-content" src
```

The resizable widths (sidebar 240 to 380px, chat rail 280 to 520px) are TypeScript constants in the stores, not tokens. A token change reaches only the class consumers in the table; the in-flow sidebar follows `SIDEBAR_WIDTH_*` and the chat rail follows `RAIL_*_WIDTH`. To change a token width, change the `--width-*`/`--height-*` value and the `--orion-*` variable together, so the two definitions cannot disagree.

## Changing the layout safely

- **Sidebar width bounds.** Edit `SIDEBAR_WIDTH_*` in `src/stores/layoutStore.ts`. Stored widths outside the new range are clamped on next load. The overlay sidebar uses `w-sidebar`, not these constants; keep `--width-sidebar` and `--orion-sidebar-width` equal to the default if you want the overlay to match.
- **Rail width bounds.** Edit `RAIL_*_WIDTH` in `src/stores/railUiStore.ts`. The persisted width is clamped only on the next `setWidth` call, so a stored value outside a narrowed range renders as-is until the user drags.
- **Split defaults.** Change `defaultSize`/`minSize` in `AppShell.tsx` and the `setLayout` calls together. Users with a saved split keep it; bump the `orion-canvas-split-v1` id to discard saved splits.
- **New full-page view.** Follow [frontend-app-shell.md](../../architecture/frontend-app-shell.md); also decide whether it belongs in `FULL_PAGE_VIEWS`, which decides whether the split can appear beside it.
- **New overlay.** Put window-level overlays at `z-50` and render them after the shell, or through a portal. Use `z-30`/`z-40` only for layers that must stay under dialogs. Anything at `z-[100]` (the lightbox and PDF dialogs) covers a new `z-50` overlay; check that ordering is what you want.
- **Breakpoints.** Edit the query strings in `useBreakpoint()`. The tablet layout cannot be seen in the Tauri window unless `minWidth` in `tauri.conf.json` drops below 1024.
- Verify layout changes in the running app at 1280px and 1024px window widths. Check which worktree's dev server holds port 3000 first (see `AGENTS.md`, Repo workflow).

## Key files

| Path | Owns |
|---|---|
| `src/components/layout/AppShell.tsx` | Shell row, layout choice, resizable split, rail auto-collapse, tablet header |
| `src/components/layout/Backdrop.tsx` | Sidebar overlay backdrop |
| `src/components/layout/HamburgerMenu.tsx` | Tablet sidebar trigger |
| `src/components/sidebar/Sidebar.tsx` | Sidebar widths, resize handle, collapsed and overlay modes |
| `src/stores/layoutStore.ts` | `SIDEBAR_WIDTH_*`, collapse flags, `viewMode`, `FULL_PAGE_VIEWS`, `isCanvasSuppressedView`, terminal height |
| `src/stores/railUiStore.ts` | Context rail width bounds and persisted rail UI state |
| `src/hooks/useMediaQuery.ts` | `useBreakpoint()` queries and derived flags |
| `src/components/context/ContextSidebar.tsx` | Chat context rail sizing and resize |
| `src/components/project/ProjectContextSidebar.tsx` | Project rail (fixed `w-context`) |
| `src/components/canvas/CanvasColumn.tsx` | Canvas variants: resizable, overlay, absolute |
| `src/components/canvas/CanvasResizeHandle.tsx` | Split handle |
| `src/components/chat/ChatColumn.tsx`, `src/components/chat/ChatHeader.tsx`, `src/components/chat/MessageArea.tsx` | Main pane frame, header height, chat scroll container |
| `src/components/terminal/TerminalOverlay.tsx` | Terminal bottom sheet |
| `src/components/settings/SettingsLayout.tsx`, `src/components/settings/SettingsNav.tsx` | `/settings` layout |
| `src/components/ui/dialog.tsx` | Dialog overlay and content sizing |
| `src/app/globals.css` | `@theme` layout tokens |
| `design-system/styles/globals.css` | `--orion-*` layout variables |
| `src-tauri/tauri.conf.json` | Window size and minimum |

## Related docs

- [frontend-app-shell.md](../../architecture/frontend-app-shell.md): gates, providers, `viewMode` routing
- [canvas-panel.md](../../architecture/canvas-panel.md): canvas store and panel contents
- [chat-stream-and-composer.md](chat-stream-and-composer.md): chat column contents
- [frontend-stores.md](../../architecture/frontend-stores.md): store inventory
- [theme-cascade.md](theme-cascade.md): colour tokens per theme
- [motion-conventions.md](motion-conventions.md): durations and easing
- [tailwind-v4-conventions.md](tailwind-v4-conventions.md): `@theme` and layer rules
- Root [DESIGN.md](../../../DESIGN.md) §5: spacing, grids and shell width rules
