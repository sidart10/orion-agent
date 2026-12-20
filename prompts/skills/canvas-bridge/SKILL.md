---
name: canvas-bridge
description: "OrionBridge API (window.orion) for canvas-to-host RPC, the <canvas_selection> visual-editor block, and the propose-never-apply vault-write seam. Auto-invoked when canvas/HTML-lane code needs to read the vault, call a tool, persist state, react to a visual-editor selection, or save a file back to the vault."
user-invocable: false
version: "1.0"
---

# Canvas Bridge

This skill governs **how canvas (HTML-lane) code talks back to the Orion host** through
`window.orion` — the typed RPC surface — plus the two host-driven seams that ride on it: the
`<canvas_selection>` visual-editor block (the host hands YOU a DOM selection) and the
propose-never-apply vault-write rule (the canvas asks to save a file, the user owns Apply).

It is the companion to `canvas-patterns` (HTML composition + library palette). Read this
skill when the canvas needs to **leave its own sandbox**; read `canvas-patterns` when you are
deciding *how* to lay content out.

The rest of this file is, in order: (1) the OrionBridge API — 10 methods, when to use the bridge,
the approval policy, and which methods work in the shipped canvas; (2) Visual Editor Selections — the `<canvas_selection>` block; (3) Vault
Writes — Always Propose, Never Apply; (4) See-also.

---

## OrionBridge API

Inside the HTML lane, the iframe exposes `window.orion` — a typed RPC surface back into the Orion
app. It lets canvas code read the user's vault, call MCP tools, persist its own state, react to
events, and propose vault writes. Every method is `async` and returns a Promise of a discriminated
union: a success object `{ ok: true, ... }` OR an error object `{ ok: false, error: { code, message } }`,
where `code` is one of `notImplemented | invalidInput | denied | notFound | internal`. ALWAYS check
`if (result.ok)` before reading the success fields. A call refused by the approval policy rejects
the promise instead (see "Approval policy and what works in the shipped canvas"). All `path` inputs are vault-root-relative and
reject `..` traversal, absolute / drive / UNC paths, and URL schemes at the boundary.

### When to use the bridge

**Use OrionBridge when the canvas needs to leave its own sandbox** — read vault files (list or read
the user's real images/videos/documents), invoke an MCP tool (e.g. generate an image), persist
user-provided data so it survives a re-render, react to the user picking an element for visual
editing, or propose writing a generated file back into the vault. **Use bridge for** anything that
touches state the user owns or capabilities only the parent app has. **Don't use the bridge for
self-contained interactivity** — animations, in-canvas component state, layout, hover effects,
client-side computation, and form validation are all handled by vanilla JS / React inside the
iframe. The bridge is the seam to the host; everything that stays inside the canvas needs no bridge.
Several methods are not usable in the shipped canvas today; check the table under "Approval policy
and what works in the shipped canvas" before you rely on one.

### Method reference

There are **10 methods** across the root surface and 5 namespaces (`vault`, `tools`, `state`,
`events`, `selection`). Signatures below are copied verbatim from `src/lib/canvas/bridge/types.ts`
and `src/lib/canvas/bridge/schemas.ts` (the single source of truth) — do not paraphrase them.

#### `resolveMedia({ path })`

```js
const r = await window.orion.resolveMedia({ path: 'Resources/media/images/logo.png' })
if (r.ok) {
  document.getElementById('logo').src = r.assetUrl
}
```

Signature: `resolveMedia(input: { path: string }): Promise<{ ok: true, assetUrl: string } | BridgeError>`.
Returns a resolvable `assetUrl` (`asset://`, `http(s)://`, `blob:`, or `data:`) for a vault-relative path.

#### `vault.list({ category, query?, limit? })`

```js
const r = await window.orion.vault.list({ category: 'images', query: 'logo', limit: 20 })
if (r.ok) {
  for (const item of r.items) {
    console.log(item.name, item.path, item.category)
  }
}
```

Signature: `vault.list(input: { category: 'images' | 'videos' | 'audio' | 'documents' | 'all', query?: string, limit?: number }): Promise<{ ok: true, items: Array<{ path, name, category, sizeBytes?, modifiedAt? }> } | BridgeError>`.
Returns an array of vault entries; each item has `path`, `name`, `category`, and optional `sizeBytes` / `modifiedAt`. `limit` is bounded 1..500.

#### `vault.readMedia({ path })`

```js
const r = await window.orion.vault.readMedia({ path: 'Resources/media/videos/demo.mp4' })
if (r.ok) {
  document.getElementById('player').src = r.assetUrl
  console.log(r.mimeType, r.sizeBytes)
}
```

Signature: `vault.readMedia(input: { path: string }): Promise<{ ok: true, assetUrl: string, mimeType?: string, sizeBytes?: number } | BridgeError>`.
Returns a resolvable `assetUrl` for a single vault media file plus optional `mimeType` / `sizeBytes`.

#### `vault.proposeWrite({ path, contents, summary? })`

```js
const r = await window.orion.vault.proposeWrite({
  path: 'Resources/notes/recipe.html',
  contents: document.documentElement.outerHTML,
  summary: 'Save this recipe page to the vault',
})
if (r.ok) console.log('Proposal staged:', r.proposalId, r.status) // status is always 'pending'
```

Signature: `vault.proposeWrite(input: { path: string, contents: string, summary?: string }): Promise<{ ok: true, proposalId: string, status: 'pending' } | BridgeError>`.
Returns a `proposalId` with `status: 'pending'` — it NEVER writes the file; it only stages a proposal the user must Apply / Edit / Discard. `contents` is capped at 5 MB. See the "Vault Writes" section below for the full rule. In the shipped canvas this method returns `notImplemented`.

#### `tools.invoke({ name, args? })`

```js
const r = await window.orion.tools.invoke({
  name: 'mcp__canvas__canvas',
  args: { action: 'html', html: '<h1>Generated</h1>' },
})
if (r.ok) console.log('Tool result:', r.result)
```

Signature: `tools.invoke(input: { name: string, args?: Record<string, unknown> }): Promise<{ ok: true, result: unknown } | BridgeError>`.
Returns the MCP tool's `result` when the host wires a tool-call dependency. In the shipped canvas this method returns `notImplemented`, so generate media from the chat turn, not from canvas code.

#### `state.save({ key, value })`

```js
const r = await window.orion.state.save({ key: 'form.draft', value: { title: 'Untitled', tags: [] } })
if (r.ok) console.log('Saved:', r.saved) // true
```

Signature: `state.save(input: { key: string, value: JsonValue }): Promise<{ ok: true, saved: true } | BridgeError>`.
Persists a JSON value scoped to THIS artifact (keys are namespaced per session + artifact, so no cross-canvas leakage). `value` is capped at ~1 MB serialized. In the shipped canvas this call is refused (see the availability table below), so keep state in the iframe.

#### `state.load({ key })`

```js
const r = await window.orion.state.load({ key: 'form.draft' })
if (r.ok && r.found) {
  populateForm(r.value)
}
```

Signature: `state.load(input: { key: string }): Promise<{ ok: true, found: boolean, value?: JsonValue } | BridgeError>`.
Returns `found` (distinguishes "no value" from a stored `null`) plus the `value` when present. Read this on mount to restore prior state.

#### `events.emit({ name, payload? })`

```js
const r = await window.orion.events.emit({ name: 'formSubmit', payload: { ok: true, id: 42 } })
if (r.ok) console.log('Emitted:', r.emitted) // true
```

Signature: `events.emit(input: { name: string, payload?: JsonValue }): Promise<{ ok: true, emitted: true } | BridgeError>`.
Fire-and-forget event from the iframe to the parent app. In the shipped canvas this call is refused (see the availability table below).

#### `events.on({ name }, handler)`

```js
const r = await window.orion.events.on({ name: 'theme.changed' }, (payload) => {
  applyTheme(payload)
})
if (r.ok) console.log('Subscribed:', r.subscriptionId)
```

Signature: `events.on(input: { name: string }, handler: (payload: unknown) => void): Promise<{ ok: true, subscriptionId: string } | BridgeError>`.
Subscribes to a parent → iframe event stream; the `handler` callback runs on each event. Returns a `subscriptionId`.

#### `selection.select({ selector, computedStyle?, dataAttrs?, sourceFile?, textContent? })`

```js
el.addEventListener('click', async () => {
  const r = await window.orion.selection.select({
    selector: '#hero-title',
    textContent: el.textContent,
    computedStyle: { color: getComputedStyle(el).color },
  })
  if (r.ok) console.log('Selection forwarded:', r.accepted) // true
})
```

Signature: `selection.select(input: { selector: string, computedStyle?: Record<string,string>, dataAttrs?: Record<string,string>, sourceFile?: string, textContent?: string }): Promise<{ ok: true, accepted: true } | BridgeError>`.
Forwards a DOM selection (visual-editor / Cursor pattern) from the iframe to the agent so the user can point at an element to edit. Returns `accepted: true`. The host serializes this same payload into a `<canvas_selection>` block on YOUR side — see the next section.

### Approval policy and what works in the shipped canvas

The bridge is **sandbox-by-default** (source of truth: `src/lib/canvas/bridge/policy.ts`,
`DEFAULT_ALLOW` / `DEFAULT_DENY`). The read-only `DEFAULT_ALLOW` methods never need approval:

- `resolveMedia`
- `vault.list`
- `vault.readMedia`
- `state.load`
- `events.on`

The five **`DEFAULT_DENY`** methods need an approval from the host's `requestApproval` callback
before they run:

- `tools.invoke` (approval is per tool name)
- `state.save`
- `events.emit`
- `selection.select`
- `vault.proposeWrite`

The shipped canvas (`buildBridgeDeps` in `src/components/canvas/editors/HtmlPreview.tsx`) wires the
bridge like this, and it shows no approval prompt to the user:

| Method | Behaviour in the shipped canvas |
|--------|---------------------------------|
| `resolveMedia` | Works. |
| `vault.list` | Returns `ok: true` with an empty `items` array (the renderer has no media-listing IPC). |
| `vault.readMedia` | Returns `{ ok: false, error: { code: 'internal' } }` (no filesystem dependency in the renderer). |
| `state.load`, `events.on` | Work when a chat session and a canvas tab are both active; otherwise return `notImplemented`. |
| `state.save`, `events.emit` | Refused. `requestApproval` approves nothing but `selection.select`, so the call rejects with a permission-denied error (or returns `notImplemented` when no session and tab are active). |
| `selection.select` | Its first approval requires the user to be picking an HTML element with the visual editor; otherwise it rejects. The policy caches that approval for the session, so later calls do not re-check pick mode. Leave selection handling to the canvas's own pick-mode script. Without a session and tab it returns `notImplemented`. |
| `tools.invoke`, `vault.proposeWrite` | Always return `{ ok: false, error: { code: 'notImplemented' } }`: the shipped canvas passes neither the `invokeToolFn` nor the `enqueueWriteProposal` dependency (`createParentEndpoint` in `src/lib/canvas/bridge/index.ts`). |

A policy refusal throws inside the host handler, so the promise in the iframe **rejects** instead of
resolving to an `ok: false` object. Wrap every call in `try/catch` and also handle the `!result.ok`
branch. Do not build a canvas whose core function depends on `state.save`, `events.emit`,
`tools.invoke` or `vault.proposeWrite`: keep that state in the iframe, and ask in chat for anything
that must reach the vault or a tool.

---

## Visual Editor Selections

When the user clicks an element in the canvas using the **visual editor** (the Cursor-style
point-at-an-element gesture), the host captures that DOM element and hands it to YOU on the next
chat turn as a `<canvas_selection>` block prepended to the user's message. You do not request this
block — the host injects it. Your job is to PARSE it, understand which element the user pointed at,
and apply the transformation they asked for.

### Block format

The exact format is produced by `buildSelectionContextBlock` in
`src/lib/sdk/streaming-session.ts`:

```
<canvas_selection>{...JSON}</canvas_selection>

<the user's actual message text>
```

The block is a single line: the literal tag `<canvas_selection>`, then `JSON.stringify(selection)`
verbatim (no pretty-printing, no lossy projection), then the closing tag, then a blank line, then
the user's message. The JSON inside is the captured `SelectionSelectInput` payload — the SAME shape
`selection.select` accepts (`src/lib/canvas/bridge/schemas.ts`,
`SelectionSelectInputSchema`):

| Field | Type | Notes |
|-------|------|-------|
| `selector` | `string` (required) | CSS selector identifying the element (e.g. `#hero-title`) |
| `computedStyle` | `Record<string,string>` (optional) | Captured computed styles (e.g. `{ "color": "rgb(0,0,0)" }`) |
| `dataAttrs` | `Record<string,string>` (optional) | `data-*` attributes on the element |
| `sourceFile` | `string` (optional) | Vault-relative source file the element came from, if known |
| `textContent` | `string` (optional) | The element's text content |

A concrete block as you will receive it:

```
<canvas_selection>{"selector":"#hero-title","textContent":"Welcome","computedStyle":{"color":"rgb(26,26,26)","fontSize":"48px"}}</canvas_selection>

make this bolder and gold
```

To act on it: parse the JSON, use `selector` to locate the element in the HTML you previously
rendered, read `computedStyle` / `textContent` to understand its current state, then re-render the
HTML lane (`canvas` tool, `action: "html"`) with the requested change applied to that element. Do
NOT echo the block back to the user — it is context, not content.

### Example: color tweak

The user selects a heading and types "make this gold".

```
<canvas_selection>{"selector":"#section-heading","textContent":"Highlights","computedStyle":{"color":"rgb(26,26,26)"}}</canvas_selection>

make this gold
```

Locate `#section-heading` in your prior HTML and re-render with the Orion gold token, keeping
everything else byte-for-byte identical:

```html
<h2 id="section-heading" class="text-orion-gold">Highlights</h2>
```

### Example: layout fix

The user selects a row that is wrapping awkwardly and types "keep these on one line".

```
<canvas_selection>{"selector":".metrics-row","computedStyle":{"display":"block"},"dataAttrs":{"data-role":"metrics"}}</canvas_selection>

keep these on one line
```

Use the `selector` + `dataAttrs` to find the container and re-render it as a non-wrapping flex row:

```html
<div class="metrics-row flex flex-nowrap gap-4" data-role="metrics"><!-- metric cards --></div>
```

### Example: copy edit

The user selects a paragraph and types "tighten this to one sentence".

```
<canvas_selection>{"selector":"#intro-copy","textContent":"Orion is your second-brain workspace. It helps you across every domain of your life, not just code, and it always keeps you in the loop."}</canvas_selection>

tighten this to one sentence
```

Read `textContent` to know the current copy, rewrite it, and re-render that one element with the
new text, preserving its existing classes and structure:

```html
<p id="intro-copy">Orion is your second-brain workspace across every domain of your life — always keeping you in the loop.</p>
```

---

## Vault Writes — Always Propose, Never Apply

When canvas-generated content targets a file in the user's vault (the user says "save this as
`Resources/notes/recipe.html`", "export this to the vault", "keep this page"), you **Always Propose,
Never Apply**. The canvas NEVER writes a vault file directly. The bridge seam for this is
`window.orion.vault.proposeWrite(...)`: when the host wires it, it stages a `pending` proposal that
the Vault Write Preview panel shows as a diff, and the user owns the last move: **Apply / Edit /
Discard**. The handler never touches the filesystem; it only enqueues a proposal
(`createProposeWriteHandler` in `src/lib/canvas/bridge/handlers.ts`).

**In the shipped canvas `vault.proposeWrite` returns `notImplemented`** (see the availability table
above). Do not build a canvas whose save button depends on it. When the user asks to keep canvas
content, handle the save in the chat turn instead: say which vault path you will write, and let the
user confirm before you write it with your own file tools.

This is the AI-WITH-YOU gate in action (`docs/design/reference/ai-with-you-gate.md`, violation #7
`silent-capture-or-edit`): **Orion proposes; the user owns Apply.** Orion is the co-worker who
prepares the write and stages it for review — it does not silently capture, rewrite, or commit the
user's files.

```js
// WRONG: never call a direct write IPC (e.g. Tauri writeTextFile / fs.writeFile)
// from canvas code — that silently mutates the vault and skips the user's Apply seam.
import { writeTextFile } from '@tauri-apps/plugin-fs'
await writeTextFile('Resources/notes/recipe.html', document.documentElement.outerHTML) // FORBIDDEN
```

The bridge form, for a host that wires `proposeWrite` (it stages a proposal for the user to Apply,
and handles the `notImplemented` result the shipped canvas returns):

```js
// Save the whole generated page to the vault (staged, not written).
const r = await window.orion.vault.proposeWrite({
  path: 'Resources/notes/recipe.html',
  contents: document.documentElement.outerHTML,
  summary: 'Save this recipe page to the vault',
})
if (r.ok) {
  console.log('Proposal staged for the user to review:', r.proposalId, r.status) // 'pending'
} else {
  console.warn('Proposal was denied or invalid:', r.error.code, r.error.message)
}
```

```js
// Save just the serialized form data the user entered (still a proposal).
const draft = collectFormState()
const r = await window.orion.vault.proposeWrite({
  path: 'Resources/notes/intake-draft.json',
  contents: JSON.stringify(draft, null, 2),
  summary: 'Save the intake form as a draft note',
})
if (!r.ok) {
  showInlineNotice('Could not stage the save — ' + r.error.message)
}
```

Notes:
- `proposeWrite` always returns `status: 'pending'` on success — it is staged, NOT written. Never
  tell the user "saved" on an `ok` result; say "ready to apply" / "staged for review".
- `path` is vault-root-relative and rejects `..`, absolute / drive / UNC paths, and URL schemes at
  the boundary. `contents` is capped at 5 MB.
- `proposeWrite` is on the `DEFAULT_DENY` list, so even a wired handler runs only after the host's
  `requestApproval` callback approves it; a refusal rejects the promise. Wrap the call in
  `try/catch`.

---

## See also

- `prompts/skills/canvas-patterns/SKILL.md` — the pre-loaded library palette and HTML
  composition guidance. Read it to decide HOW to lay content out; read THIS skill for how canvas code
  talks back to the host.
- `docs/design/reference/ai-with-you-gate.md` — the AI-WITH-YOU gate (rule #7 grounds the
  propose-never-apply vault-write seam above).
