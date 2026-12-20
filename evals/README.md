# Orion eval workspace

Three independent Node harnesses, separate from Vitest. None of them is wired into CI: no workflow under `.github/workflows/` and no root `package.json` script runs an `evals/` harness (`npm run test:smoke` only imports `evals/langfuse/lib/sidecar-spawner.mjs`; see `tests/README.md`), and no release step depends on them. What CI does run is mapped in [docs/development/ci-pipeline.md](../docs/development/ci-pipeline.md).

| Path | What it is | Runs today |
| --- | --- | --- |
| `skills/` | One deterministic pack per skill. `create-resource` drives the real `orion para create-entity` CLI against a temp vault and DB; the other packs grade the skill's `SKILL.md` with regexes. | Yes, by hand. See `skills/README.md`. |
| `release-gates/` | Pack runner skeleton: pack discovery and validation, fixture isolation (Gate 0), JSONL reports. | Only `--help`, `--list-packs` and `--dry-run`; any other run exits 1. See `release-gates/README.md`. |
| `langfuse/` | Legacy trace harness: spawns the sidecar, sends scenario prompts, verifies and scores the resulting Langfuse traces. | Only `--dry-run`. A live run cannot start today's sidecar because the spawner does not set the host-birth env vars. See `langfuse/README.md`. |

## Commands

```bash
node evals/skills/create-resource/run.mjs                       # exit 0 pass, 1 check failed, 2 CLI or SKILL.md missing
node evals/skills/<pack>/run.mjs --json                         # any skill pack, machine summary
node evals/release-gates/run.mjs --dry-run                      # exit 0 ok, 1 error
node evals/release-gates/run.mjs --list-packs
ANTHROPIC_API_KEY=dummy LANGFUSE_PUBLIC_KEY=dummy LANGFUSE_SECRET_KEY=dummy \
  node evals/langfuse/run.mjs --dry-run --category knowledge-memory
```

`evals/langfuse/run.mjs` imports `dotenv`, declared in `evals/langfuse/package.json`; a root `npm install` also provides it.

Unit specs for the release-gates and langfuse libraries live in `tests/unit/evals/` and run under Vitest (`npx vitest run tests/unit/evals`).

## Generated output

Every harness writes reports under its own `reports/` directory. `evals/.gitignore` ignores `reports/`, `data/`, `.venv/`, `__pycache__/`, `*.pyc` and `.env`; `evals/langfuse/.gitignore` also ignores `node_modules/`, `.env` and `reports/*.md`.

## Python leftovers

`evals/.python-version` (3.12) and `evals/uv.lock` remain from a removed Python project (`orion-evals` 0.1.0, editable, depending on `kiln-ai`). There is no `pyproject.toml`, so `uv` has nothing to run, and no harness here uses Python.

## Related docs

- [skills/README.md](skills/README.md): the skill packs
- [release-gates/README.md](release-gates/README.md): the pack runner skeleton
- [langfuse/README.md](langfuse/README.md): the legacy trace harness and why a live run fails
- [tests/README.md](../tests/README.md): the Vitest and Playwright suites, including the `tests/unit/evals/` specs
- [docs/development/ci-pipeline.md](../docs/development/ci-pipeline.md): what CI runs (nothing in `evals/`)
- [docs/development/release-pipeline.md](../docs/development/release-pipeline.md): the gates that do block a release
