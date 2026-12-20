> Last verified against code: **2026-11-11**.

# Vault index and OKF export

This doc covers Vault Index Maintenance (`src-tauri/sidecar/vault-index/`): the managed `index.md` and `log.md` regions it writes into PARA bundles, the scan and evidence pipeline behind them, the change queue, the agent write guard, and the strict OKF export planner in `src-tauri/sidecar/okf/`. Read it before changing how bundle indexes are generated or before letting an agent write `index.md`. The on-disk vault layout is in [vault-directory-conventions.md](vault-directory-conventions.md); the PARA write operations that feed the queue are in [para-runtime.md](para-runtime.md); the `orion` CLI that runs the pipeline is in [orion-cli.md](orion-cli.md); the hook adapter that hosts the guard is in [hooks.md](hooks.md).

## What it maintains

Vault Index Maintenance writes two files inside a bundle directory. It only ever replaces content between its own markers.

| File | Managed part | Marker | Written by |
| --- | --- | --- | --- |
| `<bundle>/index.md` | One region: a `## Contents` heading, a summary line, then one `###` section per proposal section, each item a Markdown link with a description | `<!-- orion:contents:start hash="sha256:..." model="..." evidence="sha256:..." -->` ... `<!-- orion:contents:end -->` | `renderIndexManagedRegion` + `upsertIndexManagedRegion` in `vault-index/render-index.mjs` |
| `<bundle>/log.md` | Dated event entries, newest first, each preceded by its own marker | `<!-- orion:log-event id="..." evidence="..." -->` | `renderLogDocument` in `vault-index/render-log.mjs` |

`upsertIndexManagedRegion` replaces an existing start/end pair in place and keeps the text before and after it; only the whitespace next to the region is normalised. With no pair present, it appends the region to the end of the file. Frontmatter and hand-written prose outside the markers are not rewritten.

When the bundle has no `index.md`, a repair creates one that holds only the managed region, with no frontmatter. From then on `readManifestState` reads that file instead of `_meta.yaml`, reports `manifest-frontmatter-unparseable`, and the bundle id falls back to the path-derived id (see Bundles). Add frontmatter to a bundle that only has `_meta.yaml` before running `repair --write` on it.

`renderLogDocument` drops proposal events whose `eventId` already has a marker in `log.md`, groups the rest by `date`, and prepends them under a new `# <bundle name> Log` heading above the existing text, so each run that adds events adds another such heading. Log events are written only when the caller passes `includeLog`.

The Rust memory indexer skips every file named `log.md` (`is_text_bearing` in `src-tauri/src/memory/indexer.rs`), so log entries are not searchable; `index.md`, including its managed region, is indexed like any other Markdown file.

No other code in the tree reads the `orion:contents` or `orion:log-event` markers: `rg -l "orion:contents|orion:log-event" src-tauri src prompts` lists only files in `src-tauri/sidecar/vault-index/`.

## Entry point: `orion para index`

The pipeline runs only through the CLI subcommand `orion para index`, routed from `cli/commands/para.mjs` (case `'index'`) to `handleIndexCommand` in `src-tauri/sidecar/cli/commands/para-index.mjs`. The CLI reads the vault root from the `vaultRoot` field of the config file named by `ORION_CLI_CONFIG` (`getConfig` in `cli/config.mjs`); outside an Orion session that variable is unset and the command fails.

| Subcommand | Writes | What it does |
| --- | --- | --- |
| `doctor [--path <bundle>] [--json]` | Nothing | With `--path`: scans that bundle, builds an evidence packet (including snapshot-diff events) and reports manifest status, counts, denied and omitted paths and the evidence hash. Without `--path`: does the same for every bundle `scanVault` discovers, without events. |
| `propose [--path <bundle>] [--tool <gemini\|codex\|claude>] [--include-log] [--json]` | Nothing | Builds the evidence packet, gets a proposal, validates it, and lists the files a repair would change (`wouldChange`). |
| `repair [--path <bundle>] (--dry-run \| --write) [--proposal-file <path>] [--tool ...] [--include-log] [--json]` | With `--write` only | Validates a proposal and, with `--write`, backs up and writes the managed regions, then saves a fresh snapshot. Without either `--dry-run` or `--write` it exits with a usage error. If both flags are given, `--write` wins (`dryRun: !write`). |

Without `--path`, `propose` and `repair` treat the vault root itself as the bundle (`scanVaultBundle` with no `path`): the scan walks the whole vault up to the entry limit, and `repair --write` writes `<vault>/index.md` (and `<vault>/log.md` with `--include-log` when there are new events). Pass `--path` to target one bundle.

## Pipeline, in order

1. **Scan.** `scanVaultBundle` (`vault-index/scanner.mjs`) resolves `--path` to a bundle directory with `bundleRelForPath`, reads the manifest state, and walks the bundle depth-first in name order.
2. **Snapshot diff.** `buildScanAndEvidence` in `para-index.mjs` loads the last saved snapshot for the bundle id (`loadSnapshot`), builds the current one (`buildSnapshotFromScan`), diffs them (`diffSnapshots`) and turns the diff into log events (`buildLogEventsFromSnapshotDiff` in `vault-index/log-events.mjs`). With no saved snapshot there are no events.
3. **Evidence packet.** `buildVaultIndexEvidencePacket` (`vault-index/evidence-packet.mjs`) bounds the scan into a packet and stamps it with `evidenceHash`.
4. **Proposal.** `proposeVaultIndexMaintenance` (`vault-index/proposal-runner.mjs`) produces `{ index: { summary, sections[] }, log: { events[] }, meta }`, or `repair --proposal-file` reads one from disk.
5. **Validation.** `validateVaultIndexProposal` (`vault-index/proposal-validator.mjs`) checks shape and evidence grounding.
6. **Plan and apply.** `planVaultIndexRepair` / `applyVaultIndexRepair` (`vault-index/reconcile.mjs`) render the regions, compare with the current files, back up and write.
7. **Snapshot save.** After a valid `--write`, `para-index.mjs` rescans the bundle and saves its snapshot with `saveSnapshot`, so the next run's events cover only later changes.

### Bundles

A bundle is the unit the scanner indexes. It is broader than a PARA entity directory (the term the other vault docs use): the category roots, any direct subdirectory of `Inbox/` and the structural `Resources/` subdirectories such as `contacts/` are bundles too. `discoverVaultBundles` returns:

| Bundle | Rule |
| --- | --- |
| Category roots | `Projects`, `Areas`, `Resources`, `Archive`, `Inbox`, when present as directories |
| Entities | Every direct child directory of `Projects/`, `Areas/`, `Resources/` and `Inbox/` |
| Archived entities | Any non-excluded directory under `Archive/`, at any depth, that holds an `index.md` or `_meta.yaml` |

For a single `--path`, `bundleRelForPath` maps a file to its directory, then to `<Category>/<name>` for `Projects`, `Areas`, `Resources` and `Inbox`, and for `Archive` to the nearest ancestor with a manifest, else `Archive/<name>`. A path outside the PARA roots is used as given. A bundle path that does not exist or is not a directory throws, and the CLI exits with that error.

The bundle id is the manifest's `id` field when present, otherwise `path:` plus the first 16 hex characters of the SHA-256 of the bundle's relative path. Snapshots are keyed by this id, so renaming a bundle without a manifest `id` starts a new snapshot history.

### Manifest handling

`readManifestState` in `scanner.mjs` reads `index.md` first and falls back to `_meta.yaml`, both through `readManifest` in `src-tauri/sidecar/para/manifest-frontmatter.mjs`. It records parse issues instead of throwing: `missing-manifest`, `manifest-frontmatter-unparseable`, `manifest-yaml-unparseable`, and `possible-double-frontmatter` (more than two `---` fence lines in `index.md`).

When it hashes `index.md` for evidence, the scanner strips the managed contents region first (`stripManagedIndexContents`), and it hashes `log.md` as empty. A repair therefore does not change the hashes it is computed from, and the next diff does not report the managed files as updated. `buildLogEventsFromSnapshotDiff` also skips any `index.md` or `log.md` path.

### Exclusion policy

`classifyVaultIndexPath` in `vault-index/ignore-rules.mjs` (policy id `VAULT_INDEX_POLICY_VERSION`, currently `vault-index-policy-v1`) decides what the scanner may see. Checks run in this order; the first match wins.

| Category | Matches |
| --- | --- |
| `session-log` | Any path under `.orion/logs`, or with a segment named `session-logs`, `session_logs`, `transcripts`, `chat-history`, `chat_history`, `lifecycle-cache` or `lifecycle_cache` |
| `internal` | `.orion/vault-index-maintenance/` and `.orion/backups/vault-index-maintenance/` |
| `secret` | Any segment matching `SECRET_FILE_RE`: `.env` and `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa`, `id_ed25519`, `credentials.json`, `secret(s).y(a)ml`, `token.json` |
| `noisy` | Any segment in `NOISY_DIRS` (`.orion`, `.git`, `node_modules`, `dist`, `build`, `target` and others; read the set in the file) |
| `hidden` | A directory starting with `.`, or a file starting with `.` other than `.keep` |

Excluded files go to `denied`; excluded directories go to `omittedFolders` and are not descended. Secret-like entries in the evidence packet's `denied.examples` carry only the reason and category, never the path (`sanitizeDeniedExample`). `omittedFolders.examples` and `excludedSessionSources` are not sanitised: they carry the relative paths of excluded directories, including secret-like and session-log directory names (never their contents).

### Scan and packet limits

| Limit | Default | Where |
| --- | --- | --- |
| Entries walked per bundle (files and folders) | 250, then `truncated: true` | `scanDirectory` option `maxEntries` |
| Snippet bytes per text file | 1600 | `scanDirectory` option `maxSnippetBytes` |
| Largest file that gets a snippet and parsed title | 256,000 bytes | `scanDirectory` option `maxFileBytes` |
| Entries in the evidence packet | 120 | `buildVaultIndexEvidencePacket` option `maxEntries` |
| Snippets in the evidence packet | 24 | `buildVaultIndexEvidencePacket` option `maxSnippets` |

Snippets are taken from files whose extension is in `TEXT_SNIPPET_EXTS` (`.md`, `.txt`, `.html`, `.json`, `.yaml`, `.csv` and their variants). Titles and descriptions come from `parseMetadataFromText` in `vault-index/entry-metadata.mjs`: frontmatter `title`/`name` and `description`/`summary`, YAML keys, HTML `<title>`, the first `#` heading, the first 240 characters of body text, and finally the file name. Every entry carries an `evidenceId` (`file:` or `folder:` plus a 16-character hash prefix); log events carry `event:` ids.

### Proposals

`proposeVaultIndexMaintenance` picks one of three sources:

| Condition | Source |
| --- | --- |
| `modelClient` function passed (programmatic callers only) | That function, with the maintainer messages and schema name `vault-index-maintenance-proposal-v1` |
| `--tool <name>` | `execute` from `src-tauri/sidecar/ccw/cli/executor.mjs` in `analysis` mode, cwd set to the bundle, timeout 120 s; a non-success result throws |
| Neither | `buildEvidenceOnlyProposal`: no model call; one `Contents` section listing up to 12 entries and up to 8 snapshot events |

With `--tool`, the prompt is the maintainer system prompt followed by the whole evidence packet as JSON (`buildVaultIndexMaintainerMessages`), so file paths, titles, descriptions and up to 24 snippets of up to 1600 bytes each go to that CLI tool and its model provider. The evidence-only path makes no external call. Model output is parsed with `parseLlmJson` (`cli/lib/parse-llm-json.mjs`); unparseable output throws. The maintainer system prompt is `prompts/skills/vault-index-maintenance/SKILL.md`, which `resolveMaintainerSkillPath` resolves under the directory three levels above `vault-index/` (the repo root in a source checkout); when that file is absent, `FALLBACK_PROMPT` in `vault-index/maintainer-prompt.mjs` is used. The CCW tool path is covered in [ccw.md](ccw.md).

### Validation contract

`validateVaultIndexProposal` rejects a proposal (each error carries a `code`) when:

- `index.summary`, a section `heading`, an item `title` or `path` is empty, or an item or log event has no `evidenceIds` (`MALFORMED_PROPOSAL`, `MISSING_EVIDENCE_ID`).
- An item path or event `affectedPaths` entry, resolved against the bundle path, is not in the evidence (`UNKNOWN_PATH`).
- An `evidenceIds` value is not an id in the packet (`UNKNOWN_EVIDENCE_ID`).
- A path is secret-like or session-log-like (`DENIED_REFERENCE`, `SESSION_LOG_REFERENCE`), or text mentions `.orion/logs`, session logs, chat history, transcripts or lifecycle caches (`SESSION_LOG_REFERENCE`).
- A path points at a `log.md` (`GENERATED_LOG_REFERENCE`).
- A log event has no `eventId`, or a section or `items` value has the wrong type (`VALIDATION_ERROR`).

The code is derived from the error message by a chain of regular expressions in which the last match wins, so a path that contains words such as `chat` or `transcript` can turn an `UNKNOWN_PATH` error into `SESSION_LOG_REFERENCE`. Match on `valid`, not on a specific code.

Log events are always validated, with or without `includeLog`: a proposal whose events cite unknown ids or paths is invalid even when the log would not be written. `includeLog` only controls whether `log.md` is rendered. `enforceIncludeLog` (no caller in `src-tauri` sets it) additionally rejects any event when `includeLog` is false. An invalid proposal makes `planVaultIndexRepair` return `valid: false` with no changes, and nothing is written.

### Writes and backups

`applyVaultIndexRepair` writes nothing unless `dryRun` is false. For each changed file it:

1. Copies the current file to `<vault>/.orion/backups/vault-index-maintenance/<timestamp>/<file name>`, if the file exists. The timestamp is the ISO time with `:` and `.` replaced by `-`, taken per file, so `index.md` and `log.md` from one run can land in different directories.
2. Writes the new content to `<path>.tmp-<pid>-<ms>` and renames it over the target (`atomicWrite`).

The result lists every written path with its backup path. Backups are never pruned by this module.

## Incremental versus full

There is no background rebuild. Every run is triggered by a person or agent calling `orion para index`.

- A run covers one bundle (`--path`, or the vault root without it); `doctor` without `--path` is the only command that walks every bundle.
- The managed region is regenerated in full from the current evidence on each repair; the only incremental part is the log, whose events come from the diff against the snapshot saved by the last `repair --write`.
- Snapshots live at `<vault>/.orion/vault-index-maintenance/snapshots/<safe id>.json` (`snapshotPathFor` in `vault-index/snapshot-store.mjs`), where the safe id is the bundle id with every run of characters outside `[a-zA-Z0-9_.-]` replaced by `_`, cut to 120 characters. A file whose hash and size both match a removed file is reported as `Moved`, not as an add plus a remove.
- Snapshots record only the files the bounded scan reached, so in a bundle past the 250-entry limit, files beyond it never produce events.
- `loadSnapshot` parses the file without a `try`; a corrupt snapshot makes `doctor --path`, `propose` and `repair` for that bundle exit with the parse error until the file is deleted.

## Change queue

PARA writes record which bundles have changed in `<vault>/.orion/vault-index-maintenance/queue/pending.json` (`queuePath` in `vault-index/reconcile-queue.mjs`).

| Producer | When | Gated by `ORION_VAULT_INDEX_QUEUE_HOOKS` |
| --- | --- | --- |
| `enqueueVaultIndexChange` in `src-tauri/sidecar/para/operations.mjs` | After entity create, update, archive and file writes; vault root from `getOrionHome()` (`ORION_VAULT_ROOT`, else `~/Orion`) | No |
| `enqueueCliVaultIndexChange` in `src-tauri/sidecar/cli/commands/para.mjs` | After the equivalent `orion para` CLI writes | No |
| `createVaultIndexPostToolUseHook` in `vault-index/hook-enqueue.mjs`, called from the `tool_result` handler in `engine/pi-hook-adapter.mjs` | After a successful `write` or `edit` tool call whose input carries a `file_path` inside `ORION_VAULT_ROOT` | Yes, `=== '1'` |

The hook reads the target only from `tool_input.file_path` (or `input.file_path`, `filePath`). Orion's Pi `write` and `edit` tools take their target as `path` (`wrapWriteTool` and `wrapEditTool` in `engine/pi-sandbox/fs-wrappers.mjs` read `params.path`), so for those tools the hook finds no path and enqueues nothing. The write guard below also accepts `path`.

Every producer swallows queue errors, so a failed enqueue never fails the write that caused it.

`enqueueVaultIndexMaintenance` scores each change with `scoreVaultIndexChange` (`vault-index/relevance-score.mjs`): manual +6, entity event +5, add/remove/move/rename +4, frontmatter +2, metadata +1, a material file kind (`markdown`, `manifest`, `html`, `pdf`, `data`, `media`, `text`) +3. Excluded and generated paths score 0, and a hook write whose tool input contains `orion:contents:start`, `orion:log-event` or `vault-index-maintenance` is tagged `generated_vault_index_write` and scores -5; both are skipped. `classifyVaultIndexQueueAction` maps the total: manual is `run-immediately`, 2 or less is `noop` (not queued), 3 to 5 is `mark-stale`, above 5 is `enqueue-soon`. A bundle already in the queue keeps the higher score and the union of reasons, and its action is recomputed from that score without the manual flag, so a later change can turn a `run-immediately` entry into `mark-stale` or `enqueue-soon`.

Each producer derives the queue's `bundlePath` key with its own rule: the PARA operations and the CLI use `bundlePathForVaultRelativePath` (the first four segments under `Archive`, else the first two), and the hook uses the first two segments. Neither matches `bundleRelForPath` for archived entities, so a queue key is not guaranteed to name a scanner bundle.

Nothing reads the queue to trigger work: `readReconcileQueue` has no caller other than `enqueueVaultIndexMaintenance` itself. The file records staleness only; a repair still needs an explicit `orion para index repair`.

## Agent write guard

When `ORION_VAULT_INDEX_QUEUE_HOOKS` is `1`, the `tool_call` handler in `engine/pi-hook-adapter.mjs` runs `createVaultIndexPreToolUseGuard` (`vault-index/write-guard.mjs`) before every `Write` or `Edit`, ahead of the `PreToolUse` hooks from settings. `classifyVaultIndexWriteIntent` denies:

- A target inside `ORION_VAULT_ROOT` that the exclusion policy excludes (session logs, maintenance state, secret-like, noisy or hidden paths).
- An `index.md` or `log.md` at least three segments deep under a PARA root (for example `Projects/<name>/index.md`), with a message pointing at `orion para index repair --write`.

The guard takes the target from `tool_input.file_path` or `tool_input.path` and resolves a relative value against the sidecar process working directory (`resolve(filePath)`), not against the session's working directory; a relative path that does not resolve inside `ORION_VAULT_ROOT` is allowed. A denial blocks the tool call with that reason. If the guard module throws, the adapter logs `vault-index pre-write guard failed` and lets the call continue to the normal hooks. No code in the tree sets `ORION_VAULT_INDEX_QUEUE_HOOKS`; it is listed in [environment-variables.md](../development/environment-variables.md).

## OKF export

`src-tauri/sidecar/okf/export.mjs` exports two functions. Neither has a production caller; `rg -l "exportStrictOkf|planStrictOkfExport" src-tauri src` lists only the module, and its only consumer is `tests/unit/sidecar/okf/export.spec.ts`.

| Function | Behaviour |
| --- | --- |
| `planStrictOkfExport({ vaultRoot, outDir })` | Throws without both arguments. Runs `scanVault` and returns `{ liveVaultMutated: false, vaultRoot, outDir, bundleCount, bundles[] }`, each bundle as `{ sourcePath, conceptId, name, entityType }` taken from the scanned bundle's path, id, name and entity type. |
| `exportStrictOkf({ vaultRoot, outDir, dryRun = true })` | Returns the plan with `written: []` when `dryRun` is true. Otherwise throws `Refusing to write strict OKF export inside the live vault` if the manifest path is inside or equal to the vault root, else creates `outDir` and writes the plan as `okf-export-manifest.json`. |

The export writes only that manifest. It copies no bundle content and never modifies the vault. The code does not expand the acronym; Rust comments in `src-tauri/src/sidecar/registry/para_invoke.rs` and `task_invoke.rs` also use "OKF" for the `index.md` frontmatter manifest format.

## Changing it safely

- Keep the marker strings identical across `render-index.mjs`, `render-log.mjs`, `scanner.mjs` (`MANAGED_CONTENTS_RE`, `MANAGED_LOG_EVENT_RE`) and `hook-enqueue.mjs`. If they drift, repairs append a second region instead of replacing the first, the scanner hashes managed text as user content, and every repair shows up as a change in the next diff.
- A new evidence field that should invalidate old proposals must go into the `hashInput` object in `buildVaultIndexEvidencePacket`; fields outside it do not change `evidenceHash`.
- Widening what the scanner reads means editing `classifyVaultIndexPath`. The write guard, the hook enqueue and the queue scorer call the same function, so the change moves them too; the validator calls `isSecretLikePath`, `isSessionLogLikePath` and `isVaultIndexLogPath` directly, so a change to the noisy or hidden rules does not reach it. Bump `VAULT_INDEX_POLICY_VERSION` with any policy change; it is part of `evidenceHash`.
- Keep queue writes best-effort. The PARA producers rely on the `try`/`catch` around `enqueueVaultIndexMaintenance` so a full disk or bad JSON in `pending.json` does not fail a user write.
- Tests: `npx vitest run tests/unit/sidecar/vault-index tests/unit/sidecar/okf`.

## Key files

| Path | Owns |
| --- | --- |
| `src-tauri/sidecar/cli/commands/para-index.mjs` | `orion para index doctor\|propose\|repair`; snapshot load and save around a repair |
| `src-tauri/sidecar/vault-index/scanner.mjs` | Bundle discovery, manifest state, bounded directory walk |
| `src-tauri/sidecar/vault-index/ignore-rules.mjs` | Exclusion policy, file-kind classification, path normalisation |
| `src-tauri/sidecar/vault-index/entry-metadata.mjs` | Entry titles and descriptions |
| `src-tauri/sidecar/vault-index/evidence-packet.mjs` | Evidence packet, `evidenceHash`, evidence id and path sets |
| `src-tauri/sidecar/vault-index/snapshot-store.mjs` | Per-bundle snapshots and diffs |
| `src-tauri/sidecar/vault-index/log-events.mjs` | Snapshot diff to log events |
| `src-tauri/sidecar/vault-index/proposal-runner.mjs` | Proposal source selection and evidence-only fallback |
| `src-tauri/sidecar/vault-index/maintainer-prompt.mjs` | Maintainer prompt loading and fallback |
| `src-tauri/sidecar/vault-index/proposal-schema.mjs` | Proposal normalisation and shape checks |
| `src-tauri/sidecar/vault-index/proposal-validator.mjs` | Evidence-grounding validation |
| `src-tauri/sidecar/vault-index/render-index.mjs`, `render-log.mjs` | Managed region and log rendering |
| `src-tauri/sidecar/vault-index/reconcile.mjs` | Repair plan, backups, atomic writes |
| `src-tauri/sidecar/vault-index/reconcile-queue.mjs`, `relevance-score.mjs` | Change queue and scoring |
| `src-tauri/sidecar/vault-index/write-guard.mjs`, `hook-enqueue.mjs` | Agent write guard and hook enqueue |
| `src-tauri/sidecar/engine/pi-hook-adapter.mjs` | Calls the guard and the enqueue hook on `Write`/`Edit` |
| `src-tauri/sidecar/okf/export.mjs` | Strict OKF export plan and manifest |
| `prompts/skills/vault-index-maintenance/SKILL.md` | Maintainer prompt and proposal JSON contract |

## Related docs

- [vault-directory-conventions.md](vault-directory-conventions.md): on-disk vault layout, including `.orion/vault-index-maintenance/`
- [para-runtime.md](para-runtime.md): PARA operations that enqueue changes
- [orion-cli.md](orion-cli.md): the `orion` CLI and `ORION_CLI_CONFIG`
- [hooks.md](hooks.md): the Pi hook adapter and settings-registered hooks
- [ccw.md](ccw.md): the CCW executor used by `--tool`
- [environment-variables.md](../development/environment-variables.md): `ORION_VAULT_INDEX_QUEUE_HOOKS`, `ORION_VAULT_ROOT`
