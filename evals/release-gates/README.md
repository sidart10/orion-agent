# Release-gate eval runner

A pack-based eval runner skeleton. Today it discovers and validates packs, builds an isolated fixture environment, and writes a JSONL report. It does not start a sidecar, call a model or grade anything: every run other than `--help`, `--list-packs` or `--dry-run` exits 1 with `Phase 1 supports --list-packs and --dry-run only; live runtime/model execution is not implemented yet.` (`main` in `run.mjs`).

Nothing gates a release on it: no workflow under `.github/workflows/` and no root `package.json` script runs this runner (the only root script that touches `evals/` is `npm run test:smoke`, which imports the langfuse spawner). `scripts/check-mcp-release-gates.mjs` is a separate script with a similar name and is not part of this runner.

## Layout

```text
evals/release-gates/
  run.mjs                       CLI (parseArgs, main, runDryRun)
  package.json                  npm scripts: eval, eval:dry, list-packs
  lib/
    pack-loader.mjs             discoverPacks, validateManifest, selectPacks, selectScenarios
    fixture-environment.mjs     buildFixtureEnvironment, assertFixtureEnvMatches
    report-writer.mjs           JsonlReportWriter
  packs/
    knowledge-para/
      manifest.json             one placeholder scenario: harness-health-dry-run
      fixtures/  scenarios/  graders/   (empty except .gitkeep)
```

## Usage

```bash
node evals/release-gates/run.mjs --help
node evals/release-gates/run.mjs --list-packs
node evals/release-gates/run.mjs --dry-run
node evals/release-gates/run.mjs --dry-run --pack knowledge-para --mode deterministic --scenario harness-health-dry-run
```

| Flag | Effect |
| --- | --- |
| `--list-packs` | Print every pack with owner, modes and scenario count. |
| `--dry-run` | Resolve the selected packs and scenarios, build and remove a fixture environment for each pack with `requires.fixtureVault: true`, record every scenario as `skipped`, print the selection. |
| `--pack <id>` | Select one pack. An unknown id fails with `Pack not found`. |
| `--mode <mode>` | `ci` (default), `deterministic`, `model-matrix` or `live-canary`. Packs and scenarios that do not list the mode are filtered out. |
| `--scenario <id>` | Select one scenario from the selected packs. |
| `--help`, `-h` | Print usage. |

Any other argument fails with `Unknown argument`. Exit code is 0 on success and 1 on any error.

## Pack manifest

`validateManifest` in `lib/pack-loader.mjs` requires:

- `id` matching `^[a-z0-9][a-z0-9-]*$` and equal to the pack directory name
- `name` and `owner` (non-empty strings)
- `modes`: values from the four modes above
- `requires`: an object with boolean `sidecar`, `fixtureVault`, `network` and `realVault`
- `allowedModels`: an array of strings
- `costClass`: `none`, `low`, `medium`, `high` or `manual`
- optional `description` and `scenarios` (each with a unique `id` matching the same pattern, a `name`, and optional `description` and `modes`, which must be a subset of the pack's)

Every pack directory must also contain `fixtures/`, `scenarios/` and `graders/` subdirectories.

The `knowledge-para` manifest lists `allowedModels: ["claude-default", "pi-default"]`. Nothing reads these values beyond validating that they are strings.

## Gate 0: harness isolation

The only gate the code implements is fixture isolation. `buildFixtureEnvironment` creates, under the OS temp dir:

- a temp app-data dir with `bin`, `uv-cache`, `python`, `fastembed`, `sdk-sessions`
- a fixture vault with `Projects`, `Areas`, `Resources`, `Archive`, `Inbox`
- an empty profile DB file at an explicit path
- `fixture-identity.json` describing the above

It returns an `env` object (`ORION_APP_DATA_DIR`, `ORION_VAULT_ROOT`, `ORION_DB_PATH`, `FIREBASE_UID`, `FIREBASE_EMAIL`, `ORION_EVAL_RUN_ID`, `ORION_EVAL_PACK_ID`) pointing only at the fixture, so nothing depends on the developer's real vault. `assertFixtureEnvMatches` throws if an env's DB, vault or app-data path does not point at the fixture.

## Reports

`JsonlReportWriter` appends one JSON record per line to `evals/release-gates/reports/<runId>.jsonl` and `reports/latest.jsonl` (gitignored by `evals/.gitignore`). Every record carries `schemaVersion`, `runId`, `timestamp` and `type`. The runner writes these types: `runStart`, `fixtureEnvironment`, `scenarioResult`, `summary`, `packList`, and `failure` (with the serialized error) when a run fails.

## Tests

`tests/unit/evals/release-gates/` covers `pack-loader`, `report-writer`, `fixture-environment` and the dry-run path of `run.mjs`.

```bash
npx vitest run tests/unit/evals/release-gates
```

## Related docs

- [evals/README.md](../README.md): the three eval trees
- [skills/README.md](../skills/README.md): the skill packs that borrow this runner's manifest shape
- [release-pipeline.md](../../docs/development/release-pipeline.md): the gates that do block a release
- [tests/README.md](../../tests/README.md): where the `tests/unit/evals/release-gates/` specs fit
