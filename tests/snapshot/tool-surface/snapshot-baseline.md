# Tool-surface snapshots

This folder holds two JSON snapshots of the agent-facing tool surface. A change to either file means a tool was added, removed or renamed, or its status changed. Read this before you accept a snapshot update.

## The files

| File | Content | Produced by |
| --- | --- | --- |
| `claude-surface.json` | `{ mcp: { orion, canvas, "orion-tools" }, builtin }` | `buildToolManifest().claude` |
| `pi-surface.json` | `{ direct, bridged_proxy_on, bridged_proxy_off }` | `buildToolManifest().pi` |

Every entry is `{ name, source, status }`. `buildToolManifest()` lives in `src-tauri/sidecar/engine/tool-manifest.mjs`; no production code imports it.

The `claude` key is a legacy name from the dual-engine era. The Claude Agent SDK runtime was removed (ADR-008); every query runs on Pi. The `claude` half is still built and still asserted:

- `mcp` reflects `extractMcpToolDefs()` in `src-tauri/sidecar/engine/mcp-bridge.mjs`, keeping only the `orion`, `canvas` and `orion-tools` servers. `extractMcpToolDefs()` also returns `orion-social`, but `buildClaudeMcpSurface()` drops it, so `orion-social` tools appear only in `pi-surface.json`.
- `builtin` reflects `getBuiltinToolNames()` in `src-tauri/sidecar/tool-naming.mjs`.

The `pi` half:

- `direct` is `createOrionTools()` in `src-tauri/sidecar/engine/pi-tools.mjs`, called with stub dependencies so every conditional tool is registered, and no MCP bridging.
- `bridged_proxy_on` and `bridged_proxy_off` are `buildPiCustomTools()` in `mcp-bridge.mjs` with `proxyInternalMcp` set to `true` and `false`. With the proxy on, internal MCP tools sit behind the `mcp` proxy tool and the list holds only direct tools. With it off, each internal MCP tool is bridged as `mcp__<server>__<tool>`.

Print the current counts instead of keeping a table here:

```bash
node -e "const c=require('./tests/snapshot/tool-surface/claude-surface.json'),p=require('./tests/snapshot/tool-surface/pi-surface.json');for(const k in c.mcp)console.log('claude.mcp.'+k,c.mcp[k].length);console.log('claude.builtin',c.builtin.length);for(const k in p)console.log('pi.'+k,p[k].length)"
```

## Who asserts them

| Spec | Vitest project | CI | What it checks |
| --- | --- | --- | --- |
| `tests/unit/sidecar/tool-surface-snapshot.spec.ts` | `unit` | blocking (`unit-tests` shards) | Two tests. Each builds the manifest, checks the expected keys exist, then compares a key-sorted JSON string of `manifest.claude` / `manifest.pi` with `toMatchFileSnapshot()` against `claude-surface.json` / `pi-surface.json`. |
| `tests/integration/sidecar/neutral-mcp-parity.spec.ts` | `integration` | non-blocking (`integration-tests` has `continue-on-error: true`) | For the chat (depth 0 and 1), agent and cron session types: the per-server tool names from `buildNeutralMcpCatalog()` must equal the names in `claude-surface.json`'s `mcp` section (plus `spawn_session` on `orion` for chat depth 0), and every `bridged_proxy_off` entry whose name also appears in that `mcp` section must still come out of `extractMcpToolDefs()`. |

Both specs read the files by path. Do not rename or move them.

## Status values

`MANIFEST_STATUS_VOCAB` in `tool-manifest.mjs` fixes the four values. `annotateToolEntry()` assigns them by the bare name (the segment after the last `__`):

| Status | Assigned when |
| --- | --- |
| `internal` | bare name is in `INTERNAL_BARE_NAMES`: `mcp`, the Pi proxy tool |
| `compat` | bare name is in `COMPAT_BARE_NAMES`: `manage_task`, `manage_entity`, `manage_inbox`, `link_entities` (each superseded by `manage_para`) |
| `canonical` | every other name |
| `deprecated` | in the vocabulary, but nothing assigns it |

## Base-name dedup

When `createOrionTools()` bridges internal MCP tools, it skips a bridged tool whose bare name matches a direct Pi tool already registered (the `existingNames` check in `src-tauri/sidecar/engine/pi-tools.mjs`). That is why `bridged_proxy_off` lists `knowledge_search` and never `mcp__orion__knowledge_search`. Tools from `plugin-*` servers are never deduplicated by base name. `tests/unit/sidecar/engine/pi-tools-dedup.spec.ts` covers this behaviour directly.

The authoring rule that follows from it (prompts and skills name tools by their bare name) is in [docs/architecture/skill-authoring.md](../../../docs/architecture/skill-authoring.md), section "THE BARE-TOOL-NAME RULE", and is enforced by `npm run lint:prompts`.

## Updating the snapshots

```bash
npx vitest run tests/unit/sidecar/tool-surface-snapshot.spec.ts      # verify
npx vitest run tests/unit/sidecar/tool-surface-snapshot.spec.ts -u   # rewrite both files
```

Then run `npx vitest run tests/integration/sidecar/neutral-mcp-parity.spec.ts`: CI does not block on it, so a parity break would otherwise go unnoticed.

A PR that changes either file states in its description which tools were added, removed or renamed and which statuses changed. A reviewer rejects the update when:

- a `bridged_proxy_off` entry is `mcp__<server>__<tool>` while `<tool>` is also in `direct` (the dedup stopped working);
- `claude.mcp.canvas` regrows `render_widget` or `get_state` as separate tools (both were removed; the `canvas` tool takes an `action` instead, and `BANNED_PATTERNS` in `scripts/lib/tool-name-validation.mjs` rejects the old names in prompts);
- a tool disappears with no replacement and no note on what callers use instead.
