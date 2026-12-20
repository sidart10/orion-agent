# Phase 3: Provision — PARA Home, Connectors, Register

This phase runs the persona provisioning sub-steps **in order** after the files
are written (Phase 2). A **utility** skips this entire phase except the final
register + validate steps — it has no PARA home and no connectors.

Provisioning is a flow, not 4 dropped files:

```
files (Phase 2) → PARA home (3b) → connectors (3c) → register (3d) → validate (3e)
```

## 3b — PARA home (persona only)

A persona's work lives in a real PARA bundle. Create it with the CLI, then stamp
the returned path into `config.yaml`.

```bash
# Create the home bundle (atomic disk + DB; rolls the dir back if the DB insert fails).
orion para create-entity --type project --name "<persona name>" --json
# (use --type resource for a reference-style persona)
```

Expected JSON shape:

```json
{ "id": "<id>", "slug": "<slug>", "name": "<name>", "path": "<absolute path>" }
```

The `path` is ABSOLUTE — e.g. `$ORION_VAULT_ROOT/Projects/<slug>` (or
`/Resources/<slug>`). Capture `.path`, then stamp it into `config.yaml`:

```yaml
home: <path returned by create-entity>
```

Use `Edit` to set `home:` in the already-written `config.yaml`. Stamp the absolute
path exactly as returned (no consumer normalizes it yet, and absolute is
unambiguous).

> **Do not over-promise.** `home:` is declarative provisioning intent — nothing
> currently maps `home` to the session's project scope, so selecting the persona in
> a plain chat does NOT auto-scope the session to its home. State the home as
> "where its work lives", not "where every session runs".

> **EDIT mode:** do NOT auto-create a home when editing an existing persona that is
> missing one — offer to provision it as a separate, user-confirmed step. Edit only
> changes what the user named (AI-WITH-YOU: the user owns the move).

Utilities skip 3b entirely (no `home:` field).

## 3c — Connectors: STAGE + DETECT (persona only — NEVER OAuth)

For each connector slug the user declared (`connectors:` in `config.yaml`):

### STAGE — write the vault `.mcp.json` entry

The vault `.mcp.json` at `$ORION_VAULT_ROOT/.mcp.json` is engine-loaded and merged
LAST (so a vault entry wins the merge). Add an entry under `mcpServers`:

```jsonc
// $ORION_VAULT_ROOT/.mcp.json
{
  "mcpServers": {
    "<server-slug>": {
      // stdio server:
      "command": "<binary>", "args": ["..."]
      // OR http/sse server:
      // "url": "https://<server>/mcp"
    }
  }
}
```

Read the existing `.mcp.json` first (if present) and MERGE — do not clobber other
servers. Each entry needs a `command` (stdio) or a `url` (http/sse) to load.

> **AVOID the reserved server names** — `services`, `canvas`, `orion`,
> `orion-tools`, `shadcn`, `docs`, `claude-code-docs`. The runtime rejects a vault
> entry using any of these.

### DETECT — read the on-disk token file

Connection status is readable skill-side from the token file:

```bash
cat "$ORION_VAULT_ROOT/.orion/mcp-oauth/<server-slug>/tokens.json" 2>/dev/null
```

- File present with `access_token` or `refresh_token` ⇒ **connected**.
- File absent (or no token) ⇒ **needs_auth**.

### NEVER trigger OAuth

The skill runs inside the sidecar agent. It CANNOT complete sign-in:

- `start_oauth_flow` and `add_mcp_server_entry` are **Rust IPCs** — not callable
  from the sidecar.
- There is **no `orion mcp add` CLI verb**.

So for any `needs_auth` connector, tell the user to complete sign-in in **Settings
→ Connections** (the user-owned seam). Never launch a browser, never claim the
connector is signed in, never imply headless/skill-driven OAuth (AI-WITH-YOU gate:
no end-to-end delivery without the user's seam).

Utilities skip 3c entirely (no `connectors:`).

## 3d — Register

Warm the derived `agents` DB index row so the agent appears in Studio and the chat
picker. The skill cannot call Rust IPC, so the CLI verb is how the folder becomes
loader-visible:

```bash
orion agent sync <slug> --json
```

Expected JSON on success:

```json
{ "success": true, "id": "agent_<slug>", "slug": "<slug>", "name": "<name>", "visibility": "<visibility>" }
```

If it FAILS, the folder is invalid — typically a missing `config.yaml`/`AGENTS.md`,
an empty `name`/`description`, or a `visibility` outside `{chat, subagent, both}`.
Fix the folder and re-run. `orion agent sync` is idempotent, so re-running after a
fix is safe. (For an idle Studio/Library, the picker refreshes on the
`agentsReloaded` event after sync.)

## 3e — Validate

Before reporting success, confirm the convergence criteria:

- `config.yaml` has `name`, `description`, and `visibility ∈ {chat, subagent, both}`.
- `type ∈ {persona, utility}`.
- **Persona:** `visibility: both`; all 4 files; `home:` stamped; declared
  connectors STAGED + DETECTED; `AGENTS.md` is a complete standalone capability.
- **Utility:** `type: utility` and NO `SOUL.md` (the loader would strip it).
- Bare tool names only — zero `mcp__…__` prefixes anywhere.

## Report to the user

After a successful `orion agent sync`:

```
Your <persona | utility> "<slug>" is ready.

Location:    $ORION_VAULT_ROOT/agents/<slug>/
Visibility:  <both | chat | subagent>
Tools:       <bare tool list>
Home:        <PARA path>                         (persona only)
Connectors:  <server: connected | needs_auth>    (persona only)

It now appears in Studio and the chat picker. To change it later, run
`/create-agent <slug>`.
```

For any `needs_auth` connector, add a clear line: "Sign in to <server> in
Settings → Connections to finish wiring it" — the user owns that move.
