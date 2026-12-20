# Orion AI SDLC factory: platform build plan (draft, 2026-11-16)

> Draft of the epic (`wayfinder:map`) issue. Per `docs/agents/issue-tracker.md` the plan's home is the issue; this file is only the draft.
> Builds on `docs/research/2026-11-16-ai-sdlc-factory.md` (broken items B1–B16 and the stage map).
> Sources: Anthropic docs, cited inline. ✓ verified · ? inferred · ✗ UNVERIFIED.

## Owner decisions (2026-11-16)

| Decision | Choice |
|---|---|
| Billing for Claude in GitHub Actions | **Console API key** (metered, capped) |
| Claude plan | **Max/Pro (individual)** |
| On-call path | **Sentry → Claude → Slack** (+ draft fix PR when the cause is clear) |
| Slack | Existing workspace, owner is admin |
| Max vs Team (after the constraints below) | **Stay on Max and build it**: Plan A everywhere (legacy Claude Code in Slack, self-built on-call via scheduled task + Worker relay) |

## Constraints these decisions run into (read first)

1. **Claude Tag (the new Claude in Slack) is Team/Enterprise only.** It is not on Pro/Max ✓ ([overview](https://claude.com/docs/claude-tag/overview)). Claude Tag's built-in **on-call** (claude.ai/oncall, with Sentry/PagerDuty connectors) is also part of Claude Tag ✓ ([setup-oncall](https://claude.com/docs/claude-tag/admins/setup-oncall.md)). Options:
   - **A. Stay on Max:** use the legacy *Claude Code in Slack* app (Pro/Max, one PR per session, runs as you) ✓ ([slack](https://code.claude.com/docs/en/slack.md)), and build on-call ourselves (§4).
   - **B. Move to a Team plan (1 seat):** get Claude Tag + on-call + Managed Code Review + org-shared cloud environments. Much less to build and maintain.
2. **Cloud sessions and scheduled tasks need a claude.ai login.** They bill to your **subscription**, not the API key ✓ ([routines](https://code.claude.com/docs/en/routines.md)). So the API key covers GitHub Actions only, and cloud/on-call runs count against your Max usage.
3. **Cloud VMs are Linux only** (Ubuntu 24.04, 4 vCPU / 16 GB / 30 GB) ✓ ([cloud-environments](https://code.claude.com/docs/en/cloud-environments.md)). The shipped macOS Tauri app can't be built or driven there. Real-app E2E needs macOS (CI already runs E2E on `macos-latest`).
4. **In cloud sessions GitHub GraphQL is blocked:** `gh pr …` / `gh issue …` return 403, so only `gh api` REST works ✓ (cloud-environments). The mattpocock skills (`/triage`, `/implement`, `/to-spec`) and `docs/agents/issue-tracker.md` all use `gh issue`/`gh pr`. They will fail in cloud sessions unless adapted (a REST shim script, or run them in GitHub Actions instead, where `gh` works).
5. ✗ Whether `prompt: "/mattpocock-skills:implement"` can run a `disable-model-invocation: true` skill headless is undocumented. Test it first (Phase 2 spike). These skills also *ask questions*, and headless runs have no one to answer.

## Phase 0: Foundation (blocks everything; mostly you + one session)
- [ ] Merge the green PR backlog (#620–#622, #651–#653), rebase #619, decide #651.
- [ ] Fix #654 (Worker `/usage/report` auth) by hand.
- [ ] Ruleset on `main`: require PR + blocking checks, no force-push or delete, no bypass (B1). Enable repo auto-merge (B6).
- [ ] `/triage` the 26 findings; re-verify the June `ready-for-agent` issues (B4, B5).
- [ ] Cleanup: copilot-instructions rot, worktree sweep, husky wire-or-delete (B9, B15, B16).

## Phase 1: Guardrails (one PR)
- [ ] PR template: `Closes #N` / evidence (commands + output) / merge danger (B11).
- [ ] `.claude/settings.json`:
  - allow: `gh issue edit/comment`, `gh pr create`, `git commit`, `git push origin claude/*`.
  - deny: push to main, force push, `gh pr merge`, `gh secret`, `.env*` reads.
  - `Stop` hook: `tsc -p tsconfig.src.json` + changed-unit-tests, `onFailure: "block"` ([best-practices](https://code.claude.com/docs/en/best-practices.md)).
  - Update `.claude/CLAUDE.md`'s "no hooks" stance in the same PR.
- [ ] `REVIEW.md` from `.claude/rules/*`; issue forms + plugin's `triage-label.yml` (B14).

## Phase 2: Claude in CI (GitHub Actions, API key)
1. **You:** create a Console workspace "orion-ci" with a monthly spend limit, then add `ANTHROPIC_API_KEY` as a repo secret. Install the Claude GitHub App on the repo (`/install-github-app` or github.com/apps/claude) ✓ ([github-actions](https://code.claude.com/docs/en/github-actions.md)).
2. `claude.yml`: `@claude` on issues/PRs (write-access users only).
3. `claude-review.yml`: on PR open/sync, uses `plugins: code-review@claude-plugins-official` → `/code-review:code-review --comment` (advisory), and `anthropics/claude-code-security-review` on same-repo PRs. Shadow period next to CodeRabbit.
4. **Spike:** can the Action run `mattpocock-skills` `/implement` headless (plugin via its own marketplace URL)? If not, write a repo skill `.claude/skills/implement-issue/` that inlines a non-interactive version (spec = issue body, no questions, must end with a draft PR + evidence).
5. `implement-on-label.yml`: you add `agent:go` → implement → draft PR `Closes #N`, with `--max-turns`, `--max-budget-usd`, `timeout-minutes` and `concurrency`.
6. `ci-failure-auto-fix.yml` for `claude/*` branches only. `agent-approval-check.yml` as a required check (1 approval).

## Phase 3: E2E verification Claude can run itself (two tiers)
- **Tier 1, browser (Linux: cloud + `ubuntu-latest`):**
  - Next.js UI in Chromium with Tauri IPC mocked (`@tauri-apps/api/mocks` `mockIPC`), seeded with fixture responses. The Pi **faux provider** (already used by the `pi-runtime-contract` CI job) gives deterministic streams.
  - Replaces today's 4 shallow specs with real user journeys: send message → stream → tool call → permission prompt, sessions, settings.
  - Fast, cheap, runs on every PR and inside cloud sessions.
- **Tier 2, real app (macOS):**
  - Debug Tauri build + the existing dev-only agent-control bridge (`tauri_plugin_agent_control`, `127.0.0.1:9876`, `src-tauri/src/lib.rs:280`, stripped from release) ✓. Claude drives the real app through it and screenshots.
  - Runs locally (desktop sessions / `/verify`) and nightly on `macos-latest`. Not in cloud VMs (Linux).
- Rule for agents (in CLAUDE.md and the implement skill): UI changes need Tier 1 green plus a screenshot in the PR evidence.

## Phase 4: Cloud environment (claude.ai/code, subscription)
1. **You:** at claude.ai/code connect GitHub (the App, already installed in Phase 2). Edit the **Default** environment:
   - Network **Limited** + "Allow package managers".
   - Setup script: WebKitGTK/libsoup/Tauri Linux deps (list ✗, to verify), `npm ci` (root + sidecar), Playwright via the preinstalled Chrome (`CHROME_PATH`, ✗ to verify).
   - Raise `BASH_MAX_TIMEOUT_MS`.
   - Network secrets (not env vars) for any API keys.
2. A `SessionStart` hook prints which checks to run. A small `scripts/gh-rest.sh` shim covers the GraphQL block (constraint 4).
3. Smoke test: a session runs `npm run test:unit`, `tsc`, `cargo check` and the Tier 1 E2E, and reports timings (watch the 16 GB limit on cargo).
4. Use it for: `/autofix-pr` on agent PRs, `claude --cloud` fan-out of `ready-for-agent` issues, and Phase 5's scheduled tasks.

## Phase 5: On-call (Sentry → Claude → Slack)
- **Plan A (Max, build it):**
  1. Cloud scheduled task "orion-oncall" with an **API trigger** ✓ (routines). The prompt reads the `<routine-fire-payload>` as *untrusted data*, investigates with the repo + Sentry MCP connector, posts a summary to `#orion-alerts` (Slack connector), and opens a **draft** PR on `claude/` only when the root cause is clear.
  2. Sentry alert webhook → a tiny relay route on the existing Cloudflare Worker (adds the Bearer token, dedupes by issue fingerprint, rate-limits below the **30 fires/hr/task** cap) → `/fire`. The relay is needed because Sentry custom auth headers are ✗.
  3. Severity gate: only `level:error|fatal` with N+ events, or new issues in a release.
  4. Weekly scheduled tasks: ghost-work audit, `tools/freshness-report.sh`, docs drift → `needs-triage` issues.
- **Plan B (Team plan):** claude.ai/oncall with the Sentry connector + `incident-` channels. No relay to build.
- **Slack (Plan A):** legacy *Claude Code in Slack* for "@Claude fix this" in a channel (one PR per session, runs as you). The `#orion-alerts` channel receives Phase 5 summaries.

## Phase 6: Observe the factory
- Claude Code OpenTelemetry (`CLAUDE_CODE_ENABLE_TELEMETRY=1`, OTLP endpoint) in CI + cloud env → cost/tokens per run ✓ ([monitoring-usage](https://code.claude.com/docs/en/monitoring-usage.md)).
- Console workspace spend limits; `--max-budget-usd` per job.
- Monthly `/retro` → fold repeated corrections into CLAUDE.md → skills → hooks.

## What only you can do
Merge decisions · create the Console key + spend limit · install the Claude GitHub App (repo admin) · claude.ai/code onboarding · connect the Sentry and Slack connectors in claude.ai · install the Slack app · (if Plan B) upgrade to Team.
