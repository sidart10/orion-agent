# Langfuse trace harness (legacy)

**Status: a live run cannot start today's sidecar.** `lib/sidecar-spawner.mjs` spawns `src-tauri/sidecar/sdk-runner.mjs` with an explicit env allowlist (`PATH`, `HOME`, `NODE_PATH`, `ANTHROPIC_API_KEY`, the Langfuse keys and the variables from `lib/eval-environment.mjs`). None of the three host-birth variables is in it: `ORION_ACTIVE_DATABASE_PUBLICATION_V1`, `ORION_PROCESS_GENERATION`, `ORION_HOST_ROLE`. `sdk-runner.mjs` `main()` calls `readHostBirthAttestation()` (`src-tauri/sidecar/protocol/host-birth.mjs`) before it writes `hello`, and that call throws when any of them is missing. The rejected `main()` is only logged by the sidecar's `unhandledRejection` guard, so no `hello` is ever written; the spawner rejects (on process exit, or after its 30 s hello timeout) and `run.mjs` reports `Failed to start sidecar`. In the desktop app, Rust sets these variables in `stage_host_birth_env` (`src-tauri/src/sidecar/config.rs`). This was established by reading the code, not by running the harness. `--dry-run` does not spawn the sidecar and still works. The birth variables and the handshake a headless spawn has to satisfy are in [host-protocol.md](../../docs/architecture/host-protocol.md#spawning-a-host-headlessly).

The same spawner is imported by `tests/smoke/handler-decompose-smoke.mjs`. Plain `npm run test:smoke` only lists its scenarios; its live mode (`ALLOW_SMOKE_RUN=1 npm run test:smoke`) spawns the sidecar through this spawner and cannot complete the handshake either.

No CI workflow and no root `package.json` script runs this harness.

## What it does

`run.mjs` loads scenarios from `scenarios/index.mjs`, sends each prompt to a spawned sidecar as a `query` command, then (unless told not to) waits 45 s, fetches each trace from Langfuse, runs structural and behavioural checks on it, writes scores back to Langfuse and writes a Markdown report.

```
run.mjs
  -> lib/eval-environment.mjs   temp vault, SQLite DB and app-data dir, seeded PARA data, env vars
  -> lib/sidecar-spawner.mjs    spawns sdk-runner.mjs, waits for `hello`, sends `query`, collects events until `complete`/`error`
  -> lib/langfuse-client.mjs    @langfuse/client, resolved from src-tauri/sidecar/node_modules
  -> lib/trace-verifier.mjs     TraceVerifier.verify: 20 checks per trace
  -> lib/trace-scorer.mjs       TraceScorer.scoreTrace: Langfuse scores
  -> lib/judge-scorer.mjs       JudgeScorer: LLM-as-judge with the prompts in judges/
  -> lib/reporter.mjs           EvalReporter: console summary + reports/latest.md + reports/<timestamp>.md
```

The `query` options in `SidecarSpawner.sendQuery` (`model: 'claude-sonnet-4-6'`, `permissionMode: 'bypassPermissions'`, `sandbox: { enabled: false }`, `disallowedTools`) match the option shape of the removed Claude Agent SDK runtime (ADR-008); whether today's Pi query path honours each of them has not been checked. `lib/eval-environment.mjs` also still creates an `sdk-sessions` dir and sets `COMPOSIO_ENTITY_ID` / `COMPOSIO_BASE_URL`, although the Worker has no `/composio` route.

## Setup

```bash
npm install --prefix evals/langfuse          # dotenv (a root npm install also provides it)
npm install --prefix src-tauri/sidecar       # run.mjs checks for @langfuse/client here before a live run
cp evals/langfuse/.env.example evals/langfuse/.env
```

`run.mjs` loads `.env` from its own directory. `ANTHROPIC_API_KEY`, `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` are required: `validateEnv` exits 1 without them, including for `--dry-run` (dummy values are enough there). The other variables are listed in `.env.example`.

`lib/langfuse-client.mjs` finds the sidecar through `ORION_SIDECAR_DIR`, else `CLAUDE_PROJECT_DIR`, else the current directory, so run from the repo root unless one of those is set.

## Usage

```bash
node evals/langfuse/run.mjs --dry-run                      # list scenarios, no sidecar
node evals/langfuse/run.mjs --category simple-question     # one category
node evals/langfuse/run.mjs --scenario simple-greeting     # one scenario
node evals/langfuse/run.mjs                                # every scenario
```

| Flag | Effect (`parseArgs` in `run.mjs`) |
| --- | --- |
| `--category <id>` | Keep scenarios with this `category`. |
| `--scenario <id>` | Keep the scenario with this `id`. |
| `--dry-run` | Print the selected scenarios grouped by category and exit 0. |
| `--max-total-cost <usd>` | Stop after the cumulative query cost exceeds this. Default `150.00`; an unparseable value falls back to `5.00`. |
| `--no-verify` | Skip the Langfuse wait, verification, scoring and judging. |
| `--no-score` | Verify, but do not write `TraceScorer` scores. |
| `--no-judge` | Skip `JudgeScorer`. |
| `--restart-every <n>` | Restart the sidecar after every `n` queries. |
| `--delay <ms>` | Wait between queries. |
| `--skip-vault`, `--skip-composio` | Filter on `requiresVault` / `requiresComposio`. No scenario sets either field, so these remove nothing. |

`run.mjs` exits 1 if any scenario failed or errored, else 0. `evals/langfuse/package.json` wraps three of these as `npm run eval`, `eval:simple` and `eval:dry`.

## Scenarios

`scenarios/index.mjs` exports `allScenarios`. Count them with:

```bash
node -e "import('./evals/langfuse/scenarios/index.mjs').then(m=>{const c={};for(const s of m.allScenarios)c[s.category]=(c[s.category]||0)+1;console.log(m.allScenarios.length,c)})"
```

Each scenario has `id`, `name`, `category`, `prompt`, optional `options` (merged into the `query` options) and `expectations` (read by `TraceVerifier`). Most scenarios set `expectations.tolerateToolErrors: true`. Some set `expectations.flaky_ok`, but nothing reads it: the only reader is `formatDryRunOutput`, which checks a top-level `flaky_ok` that no scenario sets. Some expected tool names are stale (for example `mcp__orion__remember_memory`; the tool in `src-tauri/sidecar/memory/tools.mjs` is `remember`).

## Checks

`TraceVerifier.verify` runs these checks. The behavioural ones pass automatically when the scenario does not set the matching expectation.

| Check | Validates |
| --- | --- |
| `has_root_agent_span` | The trace has a name, or a SPAN/AGENT observation named `chat-query` exists |
| `generation_span_count` | Number of generation spans is within the expected range |
| `tool_span_count` | Number of tool spans is within the expected range |
| `has_trace_output` | Trace output is non-empty |
| `has_usage_metadata` | Generation spans carry token counts |
| `has_required_tags` | Expected tags are on the trace |
| `trace_duration` | Duration is under the threshold |
| `no_unexpected_errors` | No error-level observations unless tolerated |
| `tool_error_present` | Error scenarios produced an error tool span |
| `has_trace_metadata` | A conversation id (trace `sessionId` or metadata) and a model (metadata or a `model_*` tag) are present |
| `expected_tools` | Every listed tool was called |
| `expected_tools_any` | At least one listed tool was called |
| `expected_bash_contains` | Bash input contains the listed substrings |
| `expected_tool_absent` | Listed tools were not called |
| `expected_tool_present` | At least one required tool was called |
| `output_must_not_contain` | Output excludes the listed strings (case-insensitive) |
| `output_must_contain` | Output includes the listed strings (case-insensitive) |
| `expected_subagent_type` | The expected subagent type was spawned |
| `expected_skill_name` | The expected skill was triggered |
| `expected_tool_input_contains` | The named tool's input contains the listed substring, per `{ tool, contains }` entry |

## Scores

`TraceScorer.scoreTrace` always writes five scores:

| Score | Type | Value |
| --- | --- | --- |
| `eval-structural-pass` | BOOLEAN | 1 when every check passed |
| `eval-completeness` | NUMERIC | Fraction of checks passed |
| `eval-latency` | NUMERIC | Trace latency in ms |
| `eval-cost` | NUMERIC | Trace cost in USD |
| `eval-tool-accuracy` | BOOLEAN | 1 when `tool_span_count` and `no_unexpected_errors` both passed (it does not compare against expected tools) |

It adds one BOOLEAN score per behavioural check that actually ran: `eval-identity-keywords` (`output_must_not_contain`), `eval-cli-routing` (`expected_bash_contains`), `eval-delegation-attempted` (`expected_tool_present`), `eval-no-overdelegation` (`expected_tool_absent`), `eval-subagent-routing` (`expected_subagent_type`), `eval-skill-routing` (`expected_skill_name`), plus `eval-tool-selection` when any tool-selection check ran.

`JudgeScorer` adds LLM-judge scores from the prompts in `judges/` unless `--no-judge` is set or `ANTHROPIC_API_KEY` is empty.

## Other files

- `setup-langfuse.mjs`: creates Langfuse score configs and datasets from the scenarios (`--scores-only`, `--datasets-only`, `--dry-run`).
- `scripts/extract-traces.mjs`: exports failing (or all) traces to JSON for `review/index.html`.
- `scripts/label-traces.mjs`: interactive human labelling of traces for judge validation.
- `scripts/setup-annotation-queues.mjs`: creates score configs and fills Langfuse annotation queues.
- `scripts/validate-judge.mjs`: measures judge accuracy against human labels.
- `golden/`: exported human annotations.

## Tests

Unit specs for the harness libraries live in `tests/unit/evals/*.spec.ts`. When `CI` is set, `vitest.config.ts` excludes `langfuse-client.spec.ts`, `langfuse-runner.spec.ts` and `langfuse-scenarios.spec.ts`.

```bash
npx vitest run tests/unit/evals
```

## Related docs

- [evals/README.md](../README.md): the three eval trees
- [tests/README.md](../../tests/README.md): the smoke harness that shares this spawner
- [host-protocol.md](../../docs/architecture/host-protocol.md): the host-birth handshake the spawner does not perform
- [langfuse-tracing-architecture.md](../../docs/architecture/langfuse-tracing-architecture.md): how the app writes the traces this harness reads
- [environment-variables.md](../../docs/development/environment-variables.md): the eval variables and `evals/langfuse/.env`
