# What Orion Is (context for skill authors)

Read this before drafting an Orion skill. A skill written for "generic Claude"
will reinvent things Orion already does well and will miss Orion's design
constraints. The point of this file is to put you in the right frame so the
skill you author *fits* — uses Orion's primitives, respects its seams, and works
across the providers and models exposed through Pi.

## The one-sentence version

Orion is a **Pi-runtime, second-brain desktop assistant** that works *with*
a person across all of their work and life — organized as a PARA vault of files
— not a coding tool that happens to have chat.

It is a Tauri desktop app (Rust + Next.js). The agent runtime is a Node sidecar
that hosts the **Pi SDK** in-process. Model routes use `provider/model` strings
(for example `google/gemini-3-pro-preview`). Claude models remain available
through Pi's supported Anthropic transports, including Claude Pro/Max
subscription OAuth; Orion no longer embeds the Claude Agent SDK runtime.

Pi exposes Orion's tools, skills, sandbox, and `spawn_subagent` primitive across
providers. This matters for you: a skill must use the engine-neutral Orion
surface and behave consistently across Pi-backed models (see
`orion-tool-surface.md` for the load-bearing bare-tool-name rule).

## The four capability layers

Orion's power comes from four kinds of authorable building block. A skill is one
of them; know where it sits and lean on the others rather than rebuilding them.

| Layer | What it is | Authored as | When to reach for it |
| --- | --- | --- | --- |
| **Agents** | A persona + system prompt + tool set | `AGENTS.md` + `config.yaml` (folder per agent) | Reusable identity/role ("the librarian", "the architect"). A skill can *delegate to* an agent. |
| **Skills** | A procedure the model loads on demand | `SKILL.md` (folder per skill — **what you author here**) | A repeatable *workflow* ("triage my inbox", "create an automation"). |
| **Tools** | A callable function | Internal MCP servers + the `orion` CLI + external MCP | The atomic actions a skill composes. **Don't write a script when a tool exists.** |
| **Knowledge** | The user's PARA vault + a RAG index | Files in the vault; searched via `knowledge_search` | Anything that needs the user's own context, notes, projects, tasks. |

## PARA — the vault is the substrate

User data lives in a per-user vault: `~/Orion/vaults/{uid}/` with five
**uppercase** top-level folders — `Projects/`, `Areas/`, `Resources/`,
`Archive/`, `Inbox/`. A skill that touches user content reads and writes *there*,
not in some scratch dir of its own invention. Tasks, projects, and inbox items
have first-class tools (`query_para`, `manage_task`, `manage_entity`,
`manage_inbox`) and a CLI (`orion para …`) — use them; never hand-parse the
vault's YAML.

## The AI-WITH-YOU seam (Orion's product soul — non-negotiable)

This is the single most important design constraint for any skill you author.

> Orion *proposes, stages, drafts, and prepares*. It does **not** silently decide
> meaning, commit structure, or ship the user's work. Every skill keeps a
> user-owned final move: **accept, pick, name, edit, promote, finalize, or ship.**

Ask of any skill you draft: *"What is the user's last move?"* If the honest
answer is "none — the skill does it end to end," it is not an Orion skill yet.
Add the seam. Concretely:

- Show a candidate (classification, summary, draft, plan) and let the user
  accept/redirect — don't auto-file, auto-rename, or auto-send.
- One primary ("gold") action per step, pointing at the user's last move.
- Generated summaries/widgets carry provenance ("generated from …").
- Capture and edits are visible and reversible; don't silently rewrite the
  user's content.

A skill that runs a wizard with `AskUserQuestion` checkpoints and ends on a
"Ship it?" confirmation is the idiomatic shape. The bundled `create-automation`
and `create-agent` skills are good references for this.

## Editorial restraint (voice + UI)

Orion is "considered, not playful." When a skill produces user-facing text or
chooses how to present output: no emoji, no italics-as-hedging, plain legible
prose. Surface output in the chat (and the canvas, via the `canvas` tool) — Orion
has its own UI; a skill should not spin up a separate localhost viewer.

## What this means when you author

- **Compose, don't reinvent.** Before adding a `scripts/foo.py`, check whether a
  tool or `orion` CLI verb already does it (`orion-tool-surface.md`).
- **Stay provider-agnostic.** Bare tool names only; do not couple the procedure
  to one Pi-backed model or provider.
- **Keep the user's last move.** Bake the accept/finalize seam into the workflow.
- **Live in the vault.** User content goes to PARA via the PARA tools/CLI.
