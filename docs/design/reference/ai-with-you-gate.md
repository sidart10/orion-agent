> Last verified against code: **2026-11-11**.

# AI WITH You Gate

**Context:** Orion stops one move before completion so the user keeps judgment, ownership, and trust. Every agent, skill, canvas artifact, automation and UI surface is held to this gate. Repo-root `DESIGN.md` §1 (AI-WITH-YOU) states the principle; this doc is its long form.

## Critical Rule

AI may propose, stage, draft, and prepare. It may not silently decide meaning, commit structure, or ship the user's work without an explicit user-owned seam.

## The Singular Test

```text
Ask: "What is the user's last move?"

If the answer is "none — agent does it end-to-end" it is not Orion.
If the answer is "accept, pick, name, edit, promote, finalize, or ship," it passes the first gate.
```

## The 7 Violations

Code comments cite these by number (for example `autopilots.rs` cites #1 and #2, the canvas bridge cites #7). Keep the numbering and row order stable.

| # | Violation | Fails when | Example failure | Required seam |
| --- | --- | --- | --- | --- |
| 1 | `classify-without-accept` | Orion classifies, summarizes, links, or files user material without acceptance | A note is auto-filed into a Project and linked to related notes at save time | Show a candidate classification or summary and require accept or redirect |
| 2 | `app-initiated-push` | The app starts notifications, nudges, or interventions the user did not invoke | A daily "what you should focus on" push appears without a user request | User-invoked review, digest, or explicitly enabled automation only |
| 3 | `widget-without-provenance` | A generated widget or card appears with no source, derivation, or confidence trail | A "weekly themes" widget appears with no note references or provenance caption | Show provenance, source notes, or "generated from" caption inline |
| 4 | `end-to-end-delivery-without-seam` | Orion delivers a finished artifact with no ownership handoff | A deck is generated and marked ready to send with no user finalize step | Keep a finalize, ship, or approve seam owned by the user |
| 5 | `CODE-stage-skipping` | Orion collapses one CODE stage into another and removes the user's cognition | Capture is auto-summarized into a final note body, or note body is auto-linked during Distill | Respect stage boundaries and keep Distill at candidate level |
| 6 | `>1-gold-per-view` | More than one action claims primary attention in the same view | A modal highlights "Accept," "Auto-file," and "Generate brief" in gold at once | One gold action per view, tied to the current last move |
| 7 | `silent-capture-or-edit` | Orion captures, rewrites, or mutates user-owned content without an explicit visible step | A pasted note is silently cleaned up, renamed, or rewritten after ingest | Make capture and edits visible, reversible, and user-confirmed when meaning changes |

## CODE Asymmetry

CODE = Capture, Organize, Distill, Express. AI intensity scales inversely with the cognitive value of the stage.

| Stage | AI level | What Orion may do | What the user must do | Why this level exists |
| --- | --- | --- | --- | --- |
| Capture | LOW | Transcribe, OCR, normalize, tag form | Decide what resonated later | Capture is about preserving raw material, not deciding worth |
| Organize | MEDIUM | Suggest routing, detect actionability transitions, prepare review digests | Accept, reject, or redirect every move | PARA state changes with context and cannot be auto-committed |
| Distill | MINIMUM | Surface candidate bolds, highlights, or summaries beside the source | Click to accept, promote, edit, or ignore | Distill is the danger zone because the click is the thinking |
| Express | MAXIMUM | Orchestrate briefs, decks, emails, packets, and draft deliverables | Finalize, ship, and own the output | By Express, the leverage is high but authorship still belongs to the user |

## Design Language → Product Language

Cross-reference: repo-root `DESIGN.md` §1–§2.

| Design signal | Product meaning |
| --- | --- |
| Inter only (no serif) | Legible, considered |
| No italics | No hedging |
| Gold scarcity | Only the one action |
| Sharp structural corners | Opinionated |

## Examples Reviewers Should Reject

- `classify-without-accept`: "Auto-file into Area based on similarity" with no accept button.
- `app-initiated-push`: "Daily insight" notifications enabled by default.
- `widget-without-provenance`: An AI sidebar block that cannot show which notes produced it.
- `end-to-end-delivery-without-seam`: "Generate and send client recap" as one action.
- `CODE-stage-skipping`: Auto-bolding and auto-highlighting inside the note body during first capture.
- `>1-gold-per-view`: A page with two or three gold CTAs competing for the same decision.
- `silent-capture-or-edit`: Silent title rewrites, body cleanup, or hidden metadata mutation after ingest.

## Where the code enforces it

Most of the gate is a design and review rule. These code paths enforce parts of it mechanically:

| Surface | What is gated | Code |
| --- | --- | --- |
| Autopilots | `acceptance_mode` defaults to `'suggest'`. `create_autopilot` and `update_autopilot` reject `'auto'` unless the request carries `explicit_user_opt_in = true` (`assert_auto_opt_in`). Any value other than `suggest`/`auto` is rejected. | `src-tauri/src/commands/autopilots.rs` (#1, #2) |
| Autopilot runs | A `suggest` autopilot only writes an `autopilot_runs` row with `status='proposed'`; the user accepts or dismisses it. Only an opted-in `auto` autopilot goes straight to `auto_enqueued` → run. | `src-tauri/sidecar/autopilot/runner.mjs`; full flow in [task-runs.md](../../architecture/task-runs.md) |
| Auto-archive rules | `save_auto_archive_rule` applies the same `assert_auto_opt_in` check. The stale-detection sweep writes only proposed `autopilot_runs` candidates and never moves a file, for `suggest` and `auto` rules alike; the user reviews the candidates. | `src-tauri/src/commands/archive.rs`, `src-tauri/sidecar/cron/stale-detection.mjs`; regression spec `tests/integration/sidecar/auto-archive-aiwithyou.spec.ts` |
| Canvas HTML bridge | Bridge methods that act or write are `DEFAULT_DENY` (`tools.invoke`, `state.save`, `events.emit`, `selection.select`, `vault.proposeWrite`). `vault.proposeWrite` only enqueues a proposal and never writes; the write happens when the user clicks Approve in the `diff` tool panel, `DiffApprovalPanel` (`canvasStore.applyProposal`). `VaultWritePreviewPanel.tsx` also exists but nothing renders it. The shipped `HtmlPreview` does not pass the `enqueueWriteProposal` seam to the bridge, so in the canvas today `vault.proposeWrite` returns `notImplemented`. | `src/lib/canvas/bridge/policy.ts`, `handlers.ts` (`createProposeWriteHandler`, #7), `src/stores/canvasStore.ts` |
| MCP config | `validateServerConfig` reports a misconfigured-looking `.mcp.json` entry as a warning and still loads it; the loader never rewrites the file. It skips (and logs) an entry only when the user marked it `disabled: true` or when it references an environment variable that is not set (`serverHasRequiredEnvVars`). | `src-tauri/sidecar/config/mcp-loader.mjs` (#7) |
| Launchpad | A "Needs you today" row click stages a draft; its gold "Ask Orion to handle it" CTA auto-sends. (An "In progress" row resumes its session, or auto-sends a "continue" prompt when the session is not in `recentSessions`.) | `src/components/chat/ChatColumn.tsx` (`handleTaskActivate` vs `handleTaskHandoff`, `handleInProgressActivate`); see [new-chat-launchpad.md](new-chat-launchpad.md) |

The singular test, the provenance rule (#3), the one-gold rule (#6) and the CODE asymmetry have no automated check; reviewers apply them.

## Review rule

- Ask the singular test of any change that touches AI output, note mutation, generated cards, automation or delivery flows. No template or CI step asks it for you.
- If any row in the violations table matches, the feature fails the gate until the user-ownership seam is restored.
- Provenance is mandatory for generated summaries, patterns, digests, and cards.
- The gold action points to the user's last move, not the agent's convenience.
- Cron jobs and autopilots may prepare, enrich, and stage. They may not complete user meaning or shipment on the user's behalf.

## Related docs

- Repo-root [DESIGN.md](../../../DESIGN.md) §1 (AI-WITH-YOU) and §2 (one gold per view).
- [task-runs.md](../../architecture/task-runs.md): autopilot suggest/auto acceptance and proposed runs
- [canvas-bridge.md](../../architecture/canvas-bridge.md): the bridge policy and the `vault.proposeWrite` seam; the agent-facing skill is `prompts/skills/canvas-bridge/SKILL.md`
- [canvas-panel.md](../../architecture/canvas-panel.md): `DiffApprovalPanel`, where a proposed write is applied
- [new-chat-launchpad.md](new-chat-launchpad.md): stage-versus-hand-off on the home rows
- [mcp-config-pipeline.md](../../architecture/mcp-config-pipeline.md): the `.mcp.json` loader that warns but never rewrites
