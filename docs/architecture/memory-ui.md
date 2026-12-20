> Last verified against code: **2026-11-11**.

# Memory and Explore UI

This doc covers the webview side of memory: the Explore graph, the `/memory/near` local graph, the connections rail and its proposal review, Ask the Archive, the entity hover popover, and the Tauri commands each of them calls. Read it before changing any file under `src/components/explore/`, `src/components/memory/` or `src/lib/memory/`. The commands' backends are in [rust-memory-search.md](rust-memory-search.md) and [memory-runtime.md](memory-runtime.md). Routes and `viewMode` switching are in [frontend-app-shell.md](frontend-app-shell.md). The data these surfaces send off the device is listed in [outbound-data-flows.md](outbound-data-flows.md).

## Entry points

| Surface | How a user reaches it | Root component |
| --- | --- | --- |
| Explore | Sidebar "Explore" sets `viewMode` to `'explore'` (`src/components/sidebar/Sidebar.tsx`). `AppShell` lazy-loads `ExploreView` from `@/components/explore` in its `ActiveView` switch. | `ExploreView` (`src/components/explore/ExploreView.tsx`) |
| `/explore` | Direct URL only. Renders `ExploreView` outside the shell. | `src/app/explore/page.tsx` |
| `/memory/near?entityId=<key>` | Direct URL. The only in-app link is the "Near ..." link in the detail variant of `ConnectionsRail`, and that variant is mounted only on this page. | `MemoryNearClient` (`src/app/memory/near/MemoryNearClient.tsx`) |
| `/ask` | Direct URL only. The shell has no link to it. | `AskArchive` (`src/components/memory/AskArchive.tsx`) |
| `/memory/filter-demo` | Direct URL only. Engineering page for `FilterChipBar`. | `src/app/memory/filter-demo/page.tsx` |
| Entity hover popover | Pointer rests on any `span[data-entity-id]` in the document. Today the Tiptap wiki-link mark (`src/components/canvas/editors/extensions/wiki-link.ts`) is the only emitter. | `GlobalSurroundingPopoverHost` (`src/components/chat/GlobalSurroundingPopoverHost.tsx`), mounted once in `AppShell` |
| Settings, Memory | "Reindex now" calls `memoryReindexNow`. The same view holds the "Let Orion connect related entries automatically" toggle (see below). | `src/components/settings/MemorySettingsView.tsx` |

The Settings toggle reads and writes the preference `enrichment_edge_classifier_enabled` through `getEdgeClassifierEnabled` and `setEdgeClassifierEnabled` (`src/lib/ipc/preferences.ts`, which call `get_preference` and `set_preference`). Turning it on opens a confirmation dialog first; turning it off saves at once and reverts the switch if the save fails. No sidecar or Rust code reads that key, so the toggle does not change enrichment behaviour today. Check with `rg -n enrichment_edge_classifier_enabled src-tauri`, which prints nothing.

The navigation listener (`useEntityNavigation`) and the hover popover host are mounted only inside `AppShell`, which only the root page (`src/app/page.tsx`) renders. On the standalone `/explore`, `/ask` and `/memory/*` routes no hover popover appears and an `orion:navigate-entity` dispatch has no listener, so the Explore "Open" button and rail rows without `onNavigate` do nothing there. Test navigation through the shell's Explore view.

No frontend surface reads the dream-cycle reflection candidates: `rg -n "\.orion/reflections" src` prints nothing. The only review flow in this UI is the proposed-connection review in `ConnectionsRail` (see below).

## Command inventory

Apart from the preference commands behind the Settings toggle, every Tauri command these surfaces call goes through `src/lib/ipc/memory.ts`, `src/lib/memory/graph.ts` or `src/lib/memory/askArchive.ts`. Regenerate the list with:

```bash
rg -n -o '"memory_[a-z_]+"' src/lib/ipc/memory.ts src/lib/memory
```

| Command | TS wrapper | Called by | Notes |
| --- | --- | --- | --- |
| `memory_graph_snapshot` | `fetchGlobalGraph` (`src/lib/memory/graph.ts`) | `ExploreView` via `exploreGraphStore.load` | Sends `{ query, edgeLimit }`. `DEFAULT_EDGE_LIMIT` is 200. |
| `memory_edge_query` | `getOutgoingEdges` | `ConnectionsRail`, `buildLocalGraphData` | Sends `{ fromId }`. Despite the wrapper's name, rows are incident edges in both directions (`strength > 0.2`, self-loops excluded, at most 20 by strength). Read `neighborId` for the other end, never `toId`. |
| `memory_node_degree` | `memoryNodeDegree` | `buildLocalGraphData` | Incident edge count with `strength > 0.2`. |
| `memory_edge_query_composed` | `memoryEdgeQueryComposed` | `/memory/filter-demo` only | Joined rows with path hints. |
| `memory_surrounding_neighborhood` | `getSurroundingNeighborhood` | `getNeighborhoodProse` | Hop 1, hop 2 by parent, supporting chunks. |
| `memory_pin_surrounding_prose` | `pinSurroundingProse` | popover Pin | Rejects empty prose. Otherwise inserts a new `memory_chunks` row whose id carries the entity and a seconds timestamp, so repeated pins add repeated chunks. A second pin of the same entity within the same second collides on the primary key and fails. |
| `memory_search` | `retrieveChunks` (module-private in `askArchive.ts`) | `askArchive` | `maxResults: 20`, `includeRelated: true`, `minScore: 0.25`. |
| `memory_store` | `pinArchiveAnswer`, `reportArchiveAnswer` | `AskArchive` Pin and Report | `memoryType` `archive_answer` or `archive_answer_feedback`. |
| `memory_reindex_now` | `memoryReindexNow` | `MemorySettingsView` | Resolves when the job is queued, not when indexing ends. |
| `memory_edges_audit` | `memoryEdgesAudit` | none | No UI caller. |

## The query primitive

`MemoryQuery` (`src/lib/memory/MemoryQuery.ts`) is the filter object shared by Explore, `FilterChipBar` and the two commands that take a `query` argument, `memory_graph_snapshot` and `memory_edge_query_composed`. `memory_edge_query` does not take one. Its fields are `para`, `edgeType`, `timeWindow`, `source` and `minStrength`. `defaultMemoryQuery()` returns a fresh copy of `DEFAULT_MEMORY_QUERY`: empty arrays, `timeWindow: 'all'`, `minStrength: 0`, which means "everything".

The value lists (`PARA_VALUES`, `EDGE_TYPE_VALUES`, `TIME_WINDOW_VALUES`, `SOURCE_VALUES`) mirror the Rust whitelists. Adding an edge type or source means changing both sides; the Rust half is listed in [rust-memory-search.md](rust-memory-search.md). `EDGE_TYPE_INACTIVE_TODAY` is an empty frozen array, so `FilterChipBar` renders every edge-type chip as active.

## Explore

### Data flow

1. `ExploreView` holds `query` (a `MemoryQuery`), `searchTerm`, `error` and `focusedNodeId` in local state.
2. On mount and on every `query` change, an effect calls `useExploreGraphStore.getState().load(query, fetchGraph)`. `fetchGraph` defaults to the module-level `defaultFetchGraph`, which calls `fetchGlobalGraph(q, DEFAULT_EDGE_LIMIT)`.
3. `exploreGraphStore` (`src/stores/exploreGraphStore.ts`) keys an in-flight map by `JSON.stringify(query)`. A second `load` for a key already in flight returns the same promise and does not take a new request id. Each new request takes the next value of a module counter, and only a result whose id equals the latest counter value is written to `snapshot` and `fetchedAt`. So switching from query A to B and back to A while A is still in flight leaves B's snapshot in the store: A's result is dropped as stale and no new A request is made.
4. The view renders whatever snapshot the store holds. A revisit shows the cached snapshot at once and refreshes it in the background. The first visit shows the empty snapshot until the fetch lands. A rejected `load` replaces the graph with "Could not load graph: <message>" and hides the status caption.
5. `filterSnapshot` applies the search box client-side. It keeps nodes whose `entityId`, `entityName`, `entityType` or `paraCategory` contains the lower-cased term, keeps only edges with both ends visible, and recomputes `degree` over the visible edges. It does not refetch.
6. `MemoryGraph2D` renders the filtered snapshot. If the focused node is filtered out, an effect clears `focusedNodeId`.

`exploreGraphStore.reset()` bumps the counter, clears the in-flight map and restores the empty snapshot. `resetAllStores` (`src/lib/store-reset.ts`) calls it on sign-out.

The PARA chips in the Explore toolbar change `query.para`, so they refetch. "All" restores `defaultMemoryQuery()` and clears the search term. Explore does not mount `FilterChipBar`; the edge-type, time, source and strength facets stay at their defaults there.

Keep `defaultFetchGraph` at module level. The fetch effect depends on `fetchGraph`; an inline default would be a new function on every render, so the effect would refetch on every render and the force layout would restart each time.

### The status caption and the cap

The header shows `snapshot.totalNodes` and `snapshot.totalEdges`. The caption over the graph shows visible versus total nodes, the visible link count when a search term is set, "view caps at 200" when `snapshot.truncated` is true, and the age of `fetchedAt`. `memory_graph_snapshot_impl` in Rust sets `truncated` when either cap is hit: the fixed 200-node limit or the `edgeLimit` that Explore sends (200).

### The graph component

`MemoryGraph2D` (`src/components/explore/MemoryGraph2D.tsx`) loads `MemoryGraph2DInner` through `next/dynamic` with `ssr: false`. `next.config.ts` sets `output: 'export'`, and the file header records that `react-force-graph-2d` touches `window` at import, so a top-level import on the static path fails the export with "window is not defined". Keep the library import inside `MemoryGraph2DInner.tsx`; importing the component there (rather than dynamic-importing the library) keeps the `ref` that registers the forces.

`MemoryGraph2DInner` behaviour:

- `snapshotToForceGraph` (`src/components/explore/graphAdapters.ts`) maps `entityId` to `id`, `fromId`/`toId` to `source`/`target`, and the edge's `source` field to `provenance`. It returns fresh objects every call because the library mutates them.
- Room assignment comes from `clusterKeyForNode` (`src/components/explore/fluidGraphHelpers.ts`): a filed PARA category wins; otherwise a `task` or a PARA-shaped id goes to `misc` ("Unfiled"); anything else is `concepts`.
- Forces: `forceX`/`forceY` pull each node toward `roomAnchor(room) * SPREAD`, plus `forceCollide` and a capped `forceManyBody`. They are re-registered and the simulation reheated whenever `graphData` changes.
- Node radius is `nodeRadius(degree)`: `min(22, 4.5 + 1.4 * degree)`.
- Edge dash comes from `edgeDash(provenance)`: `inferred` is dashed, `agent`, `yaml` and `yaml_sync` are dotted, everything else is solid. The legend in the corner labels these.
- While a node is focused, every node that is neither the focus nor a neighbour draws faded and gets no label. Otherwise labels show for the focused node, its neighbours, the top 16 nodes by degree, and every node once zoom passes 1.6.
- Dragging a node pins it where it is dropped (`fx`/`fy`) and reheats the simulation. The pin lasts until the snapshot or the search term changes, because `snapshotToForceGraph` then builds fresh node objects.
- Theme colours are read from `--orion-*` variables through a probe element and converted to `rgb()`. Canvas fills in the Tauri WebView do not paint `oklch()` values. A `MutationObserver` on `<html>` re-reads them when `class`, `data-theme` or `style` changes. Room colours are literals in `ROOM_COLOR`.
- Click handling is done in pointer-capture handlers on the container: a press and release within 5 px picks the nearest node within its hit radius, else clears focus. Buttons, links and inputs inside the container are skipped.
- `useReducedMotion()` sets the reset, zoom-button and fit durations to 0 and runs warm-up ticks instead of an animated cool-down. The info card's "Neighbors" button always animates over 500 ms.

### Focus, the info card and the rail

Clicking a node toggles `focusedNodeId` in `ExploreView`. The focused node draws in gold with a floating info card. The card's "Open" button shows only when `isOpenableProjectEntityId(id)` is true (`proj_` or `project:` prefix). "Neighbors" centres and zooms on the node.

"Open" calls `handleOpenEntity`, which dispatches `orion:navigate-entity` with `paraType: 'project'` (see Entity navigation). Non-project nodes have no destination outside Explore.

When the focused id maps to a project, area or resource (`railEntityTypeFor`: `proj_`, `area_`, `res_` prefixes, or a `project:`, `area:`, `resource:` key), `ExploreView` mounts `ConnectionsRail` with `variant="explore"` and `limit={6}`. Any other focus hides the rail.

### Retained but unmounted components

`FluidMemoryGraph`, `ExploreGraphSvg` and `ExploreNodeInfoCard` are exported from `src/components/explore/index.ts`, and `ExploreGraphSvg` uses `computeGlobalGraphLayout` from `src/lib/memory/graphLayout.ts`. None of them is rendered by any route or view. Confirm with:

```bash
rg -n "FluidMemoryGraph|ExploreGraphSvg|ExploreNodeInfoCard" src --glob '!src/components/explore/**'
```

`fluidGraphHelpers.ts` is live: `MemoryGraph2DInner` and `graphAdapters.ts` import from it.

## The local graph at `/memory/near`

`src/app/memory/near/page.tsx` wraps `MemoryNearClient` in `<Suspense>` because the client reads `entityId` with `useSearchParams()`. A path segment such as `[entityId]` cannot serve runtime ids under static export.

1. `MemoryNearClient` reads `entityId`. With no value it renders an empty state and stops.
2. It calls `resolveEntity(entityId)` for the heading name and PARA kind. Only a `<paraType>:<id>` key resolves. A bare id such as `proj_...` returns `null`, so the heading stays "Entity", the kind stays `unknown` and no rail mounts; the local graph still loads, because `memory_edge_query` takes the raw id.
3. `LocalGraph` calls `buildLocalGraphData(entityId)` (`src/lib/memory/buildLocalGraphData.ts`):
   1. `resolveEntity` for the focus.
   2. `getOutgoingEdges(focus)`, sorted by strength, then `updatedAt`, then `neighborId`, cut to `MAX_HOP1` (8).
   3. `getOutgoingEdges(neighborId)` for each hop-1 node in parallel, each cut to `MAX_HOP2_PER_PARENT` (5).
   4. `resolveEntity` and `memoryNodeDegree` for every unique id in parallel.
   5. `computeLocalGraphLayout` (`src/lib/memory/localGraph.ts`), a pure function: a 1200 by 720 view box, focus at (700, 400), ring 1 at radius 170, ring 2 at radius 310, and the angle sector chosen by edge type (`SECTOR_ANGLES`).
4. When the resolved kind is project, area or resource, the page also mounts `ConnectionsRail` (default `variant="detail"`) in a right rail.

Failure behaviour: if the focus `getOutgoingEdges` call throws, `LocalGraph` shows "Could not load connections". A failed hop-2 fetch drops that parent's children and keeps the parent. A failed or empty resolve renders the node as "Unknown" with kind `unknown` (dashed outline); a failed degree lookup sets that node's degree to 0. The two fall back independently.

`MemoryNearClient` passes `onNavigate`, so clicking a node or rail row pushes `/memory/near?entityId=<id>` and stays on the page. The filter strip on this page is static markup with `aria-disabled="true"`; it changes nothing. Once a layout has loaded, `LocalGraph` registers a window `keydown` listener (outside text inputs): `j`/`k` walk ring 1 (ring 2 with Shift), Enter opens the focused node, `f` opens the hovered node, and Escape calls `onBack`, which this page sets to `router.back()`.

## ConnectionsRail

`ConnectionsRail` (`src/components/memory/ConnectionsRail.tsx`) lists a focus entity's neighbours.

1. On mount and when `entityId` or `limit` changes, it calls `getOutgoingEdges(entityId)`.
2. It sorts by strength, then `updatedAt`, both descending.
3. It resolves each row's `neighborId` with `resolveRailEntity`: `resolveEntity` on the raw id, then on a typed key built from a `proj_`, `area_` or `res_` prefix. Rows that do not resolve are skipped. It stops once `limit` rows resolve (default 8).
4. A thrown fetch shows the error line. No rows shows the empty state.

Each row shows the entity name and a rule-based provenance line from `provenanceLine(edge, entity)`, chosen by edge type. The `detail` variant also shows the edge type, a PARA chip, the "Near ..." link to `/memory/near`, and a keyboard legend. The `explore` variant shows a compact title with the focus name.

Clicking a row calls `onNavigate` when the parent passes one. Otherwise it dispatches `orion:navigate-entity` with the full `<paraType>:<id>` key. `ExploreView` passes no `onNavigate`.

Keys: while the rail has rows, a window-level listener handles `b` (focus the first row) anywhere outside text inputs, and `j`, `k`, Enter and Escape when focus is inside the rail. The Explore variant registers the same listener.

### Proposed-connection review

Only the `detail` variant shows the review footer.

- Only the rows the rail shows (at most `limit`) are candidates. A row is "proposed" when its edge `source` is `inferred`, its `updatedAt` is at or after the baseline, and it has not been resolved this session.
- The baseline is the later of the `inferredBaseline` prop and the localStorage key `orion:memory-reviewed:<entityId>`. With neither set, every inferred edge counts.
- "Review proposed connections" opens a card per proposal with "Accept link" and "Dismiss". Both call `resolveProposed(neighborId)`, which marks the row as reviewed in component state.
- When the last proposal is resolved, the rail writes the current time to `orion:memory-reviewed:<entityId>` and calls `onReviewProposed` if given.

Neither button calls a Tauri command or changes `memory_edges`. The review state lives in component state and that one localStorage key.

## Ask the Archive

`AskArchive` holds an `idle`, `loading`, `ready` or `error` state. The input starts prefilled with the example question `EXAMPLE_QUERY`. Submit (or Cmd/Ctrl+Enter in the input) runs `askArchive(query)` from `src/lib/memory/askArchive.ts`:

1. Reject an empty query.
2. Look up the in-memory cache. The key is the model plus the query lower-cased with whitespace collapsed. Entries live 72 hours (`CACHE_TTL_MS`) and at most 50 are kept (`MAX_CACHE_ENTRIES`), least recently used first out. A hit returns with `fromCache: true`.
3. `retrieveChunks` calls `memory_search`.
4. `buildUserMessage` lists the chunks as `[N] <entity> (archive): <snippet>`. With no chunks it says so; zero chunks is not an error.
5. `callGeminiViaWorker` POSTs to `<worker>/gemini/v1beta/models/<model>:generateContent` with `ARCHIVE_VOICE_PROMPT` as the system instruction, temperature 0.3 and 1400 max output tokens. Everything up to the first `/` of the model id (`google/` for the default) is stripped for the URL. The device id from `getDeviceId()` (`src/lib/ipc/device.ts`) goes in the `x-goog-api-key` header. The worker base URL is the module constant `DEFAULT_WORKER_URL`; only the test seam `deps.workerUrl` overrides it.
6. A non-2xx response throws with the status and body. An empty candidate text throws "Empty LLM response". `AskArchive` shows the thrown message.
7. `parseAskResponse` splits the text on a `---` line, finds a `Sources:` header, and parses numbered lines into entity, timestamp and excerpt. Without a separator the whole text is the answer; with a separator but no `Sources:` header the text before the separator is the answer. Both cases return no sources.
8. `buildCitations` keeps sources whose index falls inside the retrieved chunk list and maps each to its chunk. The result is cached and returned.

The model is `DEFAULT_ASK_MODEL` (`google/gemini-2.5-flash`). `AskArchive` never passes `modelOverride`.

Answer actions:

| Action | Behaviour |
| --- | --- |
| Pin answer | `pinArchiveAnswer` stores the question, answer and sources through `memory_store` with `memoryType: 'archive_answer'`. A failure is swallowed and the button stays enabled. |
| Regenerate | Reruns with `forceRefresh: true`, skipping the cache read. |
| Report as wrong | `reportArchiveAnswer` stores an `archive_answer_feedback` chunk. Failures are swallowed. |

`AnswerProse` renders the answer with superscript markers that scroll to the `fn-<N>` ids in `CitationFootnotes`. A footnote's entity name dispatches `orion:navigate-entity` only when the citation's `chunkId` contains a colon. The chunk ids the Rust side writes (`mem_`, `chk_`, `ses_` and `pinned-surrounding-` prefixes; see `rg -n -A1 "chunk_id = format!" src-tauri/src`; the pinned id replaces `:` in the entity id with `-`) and the ids the sidecar passes to `storeChunk` (`src-tauri/sidecar/lib/memory-store-shared.mjs`; `chk_` and `chk_signal_` prefixes) contain no colon, so footnote links do not navigate.

`ARCHIVE_VOICE_PROMPT` in `askArchive.ts` is the runtime prompt. `prompts/tasks/memory-archive-voice.md` is a reference copy that is not loaded; see [prompt-source-parity.md](prompt-source-parity.md) for what the spec checks.

## Entity hover popover

`GlobalSurroundingPopoverHost` listens for `mouseover` and `mouseout` on `document` and matches `span[data-entity-id]`. It skips spans inside `[data-testid="connections-rail"]`, inside the popover, inside any `<svg>`, or inside `[data-no-surrounding-hover="1"]`.

1. After the pointer rests 300 ms (`HOVER_IN_MS`), it resolves the entity name and kind, falling back to the span's `data-label`, `data-entity-label` or text.
2. It calls `getNeighborhoodProse(entityId)` (`src/lib/memory/neighborhoodProse.ts`), which calls `memory_surrounding_neighborhood`, hashes the focus, sorted neighbour ids and sorted chunk ids with SHA-256, and checks an in-memory LRU of 100 entries keyed by entity and hash.
3. On a miss it POSTs to the Worker `/gemini` route with the same header scheme as Ask the Archive, model `gemini-2.5-flash`, temperature 0.2 and 220 max output tokens. The user message (`buildUserMessage` in `neighborhoodProse.ts`) is JSON holding the focus id, name and kind, the hop-1 and hop-2 edges, and the id, entity and text of every supporting chunk. This request fires on hover alone; no click is needed. It splits off the trailing `// cited:` line into `citedChunkIds`.
4. A generation counter drops results that arrive after the target changed. Leaving the span or popover hides it after 200 ms (`HOVER_OUT_MS`).

Popover actions: "Open" dispatches `orion:navigate-entity` with the key split at the first colon. "Pin" calls `memory_pin_surrounding_prose`; the host swallows a failure, and the popover shows "Pinned" for 1.5 s either way. "Regenerate" reruns with `forceRegenerate`.

The inline `FALLBACK_PROMPT` is the runtime prompt; `prompts/tasks/memory-surrounding-prose.md` is a reference copy.

## Entity navigation

`orion:navigate-entity` is a window `CustomEvent` with `detail: { paraType, id }`. `useEntityNavigation` (`src/hooks/useEntityNavigation.ts`), mounted once in `AppShell`, is its only listener.

| Dispatcher | `paraType` | `id` |
| --- | --- | --- |
| `ExploreView` "Open" | always `project` | the `proj_` id, or the suffix after `project:` |
| `ConnectionsRail` row (no `onNavigate`) | resolved kind | full `<paraType>:<id>` key |
| `LocalGraph` node (no `onNavigate`) | resolved kind | node id |
| `CitationFootnotes` | text before the first colon of `chunkId` | text after it |
| Hover popover "Open" | text before the first colon of the entity id | text after it |

The listener:

1. Ignores the event when `paraType` or `id` is missing or `paraType` is `unknown`.
2. Builds a key with `toEntityKey`, which accepts either a suffix or a full key.
3. Logs and returns for any `paraType` other than `project`.
4. Calls `resolveEntity(key)`. If it returns `null`, logs a warning and returns.
5. Calls `useProjectStore.getState().enterProjectView(<suffix>)` and sets `viewMode` to `'chat'`, which shows the project landing.

So every non-project dispatch is a no-op. In Explore, clicking an area or resource row in the rail does nothing.

## Entity resolution

`resolveEntity(key)` (`src/lib/memory/resolveEntity.ts`) splits `<prefix>:<suffix>` and calls `getProjectById`, `getAreaById`, `getResourceById` or `getContactById` from `src/lib/para/queries/`. An `archive:` key tries projects, then areas. It returns `null` for a key without a colon, an unknown prefix, a missing row, or a thrown query.

Results, including `null`, are memoized in a module-level `Map`. The map is cleared by `clearEntityCache()` or a window `orion:para-mutation` event. `neighborhoodProse.ts` also clears its cache on `orion:para-mutation` and `orion:memory-edge-mutation`. No code under `src/` dispatches either event or calls a clear function outside its own module, so a cached `null` (including one caused by a thrown query) or a renamed entity stays cached until the webview reloads. Re-check with:

```bash
rg -n "orion:para-mutation|orion:memory-edge-mutation|clearEntityCache|clearNeighborhoodProseCache|clearAskArchiveCache" src
```

## Changing this safely

- **New Tauri command for a memory view.** Add the wrapper to `src/lib/ipc/memory.ts` (or `graph.ts` for the snapshot), with a TS type that matches the Rust struct's camelCase serde. Register the command per [tauri-command-surface.md](tauri-command-surface.md).
- **Edge-row consumers.** Read `neighborId`. Rows from `memory_edge_query` include reverse edges, where `toId` is the focus itself; using `toId` resolves the focus as its own neighbour and makes the local graph expand the focus again.
- **New edge type or source.** Update `MemoryQuery.ts`, the Rust whitelists, `edgeDash` in `graphAdapters.ts`, `SECTOR_ANGLES` in `localGraph.ts` and `provenanceLine` in `ConnectionsRail.tsx`.
- **Graph library imports.** Keep `react-force-graph-2d` and `d3-force-3d` imports inside `MemoryGraph2DInner.tsx`. Only `MemoryGraph2D` may import that file, and only through `next/dynamic` with `ssr: false`.
- **Module caches.** `resolveEntity`, `askArchive` and `neighborhoodProse` keep caches in module scope, outside Zustand, so `resetAllStores` does not clear them.
- **A new navigation target.** Change `useEntityNavigation`, not the dispatchers. It is the only listener; a second listener would navigate twice.
- **AI seams.** Each AI surface here keeps a user action (Pin, Regenerate, Report, Accept or Dismiss, Open). See [../design/reference/ai-with-you-gate.md](../design/reference/ai-with-you-gate.md).

Tests: `ls tests/unit/components/explore tests/unit/components/memory tests/unit/lib/memory tests/unit/memory tests/integration/explore tests/integration/memory tests/unit/hooks/useEntityNavigation.spec.ts` lists the folders that hold the specs for these files. `tests/unit/memory` also holds specs for the memory backend; the ones for this UI are `askArchive.spec.ts` and `archive-voice-prompt.spec.ts`.

## Key files

| Path | Owns |
| --- | --- |
| `src/components/explore/ExploreView.tsx` | Explore page: toolbar, client-side search, focus, rail mount, project "Open" dispatch |
| `src/components/explore/MemoryGraph2D.tsx` | SSR-safe dynamic wrapper |
| `src/components/explore/MemoryGraph2DInner.tsx` | Force graph, drawing, theme colours, info card, zoom controls |
| `src/components/explore/graphAdapters.ts` | Snapshot-to-force-graph mapping, radius, room anchors and colours, edge dash |
| `src/components/explore/fluidGraphHelpers.ts` | Room classification and labels |
| `src/stores/exploreGraphStore.ts` | Cached snapshot, in-flight dedupe, latest-request-wins |
| `src/lib/memory/graph.ts` | `fetchGlobalGraph` and snapshot types |
| `src/lib/memory/MemoryQuery.ts` | Shared filter primitive, labels, serializer |
| `src/components/memory/ConnectionsRail.tsx` | Neighbour list, provenance lines, proposed-connection review |
| `src/app/memory/near/MemoryNearClient.tsx` | `/memory/near` page shell |
| `src/components/memory/LocalGraph.tsx` | Two-hop SVG graph and its keys |
| `src/lib/memory/buildLocalGraphData.ts` | Fetch and resolve for the local graph |
| `src/lib/memory/localGraph.ts` | Pure radial layout |
| `src/lib/memory/resolveEntity.ts` | Entity key to name and PARA kind, memoized |
| `src/components/memory/AskArchive.tsx` | Ask page and answer actions |
| `src/lib/memory/askArchive.ts` | Retrieval, prompt, Worker call, parsing, cache, pin and report |
| `src/components/memory/AnswerProse.tsx`, `CitationFootnotes.tsx` | Answer body and sources list |
| `src/components/chat/GlobalSurroundingPopoverHost.tsx` | Document-wide hover listener |
| `src/components/memory/SurroundingPopover.tsx` | Popover UI |
| `src/lib/memory/neighborhoodProse.ts` | Neighbourhood fetch, hash cache, Worker call |
| `src/hooks/useEntityNavigation.ts` | The single `orion:navigate-entity` listener |
| `src/components/memory/FilterChipBar.tsx` | Facet chip bar (filter-demo page) |
| `src/lib/ipc/memory.ts` | Memory command wrappers and row types |
| `src/components/settings/MemorySettingsView.tsx` | Settings, Memory: reindex button and the edge-classifier toggle |

## Related docs

- [frontend-app-shell.md](frontend-app-shell.md): routes, `viewMode` and lazy views
- [frontend-stores.md](frontend-stores.md): store inventory, including `exploreGraphStore`
- [rust-memory-search.md](rust-memory-search.md): the memory commands, edges and graph snapshot in Rust
- [memory-runtime.md](memory-runtime.md): sidecar memory runtime
- [outbound-data-flows.md](outbound-data-flows.md): what the Ask and hover features send to the Worker
- [prompt-source-parity.md](prompt-source-parity.md): the inline prompts and their reference copies
- [tauri-command-surface.md](tauri-command-surface.md): registering commands
- [../design/reference/ai-with-you-gate.md](../design/reference/ai-with-you-gate.md): the user-owned seam rule
