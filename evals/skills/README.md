# Skill Evals

Deterministic regression checks for Orion **skills**, one pack per skill. No model and no network are involved. They run by hand: no CI workflow and no root `package.json` script invokes them.

## Relationship to `evals/release-gates/`

`release-gates/` is a separate pack runner that today supports only `--list-packs` and `--dry-run` (see `evals/release-gates/README.md`). `skills/` is a sibling tree; each pack here has its own `run.mjs`. Conventions borrowed from release-gates:

- a per-pack `manifest.json` (eight packs: `id`, `name`, `owner`, `kind`, `description`, `skill`, `primitive`, `modes`, `requires`, `allowedModels`, `costClass`, `runner`, `scenarios`; `enrich-contact/manifest.json` has only `name`, `kind`, `description`, `skill`, `checks` and `runner`),
- for `create-resource` only: `fixtures/` deterministic seed data and `graders/` deterministic graders,
- for `create-resource` only: an isolated fixture vault + explicit profile DB path, **no dependency on the developer's real vault** (release-gates Gate 0),
- a JSONL transcript artifact per run.

Two kinds of pack exist:

- **CLI pack** (`create-resource`): drives the real `orion para create-entity` verb (`src-tauri/sidecar/cli/orion-cli.mjs`) against a temp vault and temp SQLite DB, grades the typed DB rows and files it produces, and also grades the SKILL.md contract.
- **Contract packs** (the other eight): read the skill's `SKILL.md` and grade it with regexes: the AI-WITH-YOU propose/confirm seam, bare tool names in `allowed-tools` (no `mcp__` prefix), controlled vocabularies, and pack-specific rules.

## Run

```bash
node evals/skills/create-resource/run.mjs          # human output, exit 0/1
node evals/skills/create-resource/run.mjs --json   # machine summary
node evals/skills/create-resource/run.mjs --keep   # keep the temp fixture vault for inspection
```

Every other pack takes `node evals/skills/<pack>/run.mjs [--json]`; `--keep` exists only for `create-resource`.

`create-resource` uses Node's built-in `node:sqlite` (no `better-sqlite3`), so it needs a Node release that ships that module; the repo pins 22.23.1 in `.nvmrc` (`nvm use`). The contract packs use only `fs`, `path` and `url`. Exit codes: `0` all pass, `1` a check failed, `2` the CLI or `SKILL.md` was not found. Any other harness failure is an uncaught exception, which also exits `1`. Transcripts land in `evals/skills/<pack>/reports/run-<timestamp>.jsonl` (gitignored by `evals/.gitignore`).

## Packs

| Pack | Skill | Primitive | Gate |
| --- | --- | --- | --- |
| `create-resource` | `prompts/skills/create-resource/SKILL.md` | `orion para create-entity` | typed `para_resources` rows (type/tags/source_url) + frontmatter + dedup detectability + SKILL.md contract, across the 5 decision cases in `fixtures/cases.json` |
| `capture-url` | `prompts/skills/capture-url/SKILL.md` | `orion para capture-resource` | SKILL.md contract (captures via the sink not WebFetch, vocab, AI-WITH-YOU seam, dedup-trust, bare names), graded by its own inline `gradeContract`. Sink fetch/dedup/write behavior is covered offline by `tests/unit/sidecar/cli/lib/para-capture-resource.spec.ts`. |
| `capture-bookmark-batch` | `prompts/skills/capture-bookmark-batch/SKILL.md` | `orion para capture-resource` | contract (loops over a list, items reviewable, resilient loop) — shared grader `lib/capture-skill-contract.mjs` |
| `capture-youtube-transcript` | `prompts/skills/capture-youtube-transcript/SKILL.md` | `orion para capture-resource` | contract (type=transcript, honest transcript-vs-placeholder) — shared grader |
| `capture-pdf-paper` | `prompts/skills/capture-pdf-paper/SKILL.md` | `orion para capture-resource` | contract (type=paper, prefer PDF URL over abstract) — shared grader |
| `contact-maintenance` | `prompts/skills/contact-maintenance/SKILL.md` | `orion para list-contacts` + `capture-contact` | contract (dedup via list-contacts, canonical-name match, propose-merge diff, no silent mutation). CLI list + no-duplicate merge upsert covered offline by `tests/unit/sidecar/cli/lib/para-db-contacts.spec.ts`. |
| `distill-resource` | `prompts/skills/distill-resource/SKILL.md` | `orion para distill-resource` | contract (MINIMUM-AI propose/accept/edit/ignore, no silent write, idempotent re-distill, merge tags). Verb merge/idempotency covered offline by `tests/unit/sidecar/cli/lib/para-distill-resource.spec.ts`. |
| `enrich-contact` | `prompts/skills/enrich-contact/SKILL.md` | `orion para capture-contact` | contract (seven-step protocol, local-first delta via `knowledge_search`, texture sections, source citations, AI-WITH-YOU staged diff, reindex after write, back-links, bare names) |
| `promote-collection` | `prompts/skills/promote-collection/SKILL.md` | `orion para create-entity` (`resourceType=collection`) | contract (create-entity collection, members by path, no link-entities, propose/accept, provenance, bare names) |

`capture-bookmark-batch`, `capture-youtube-transcript` and `capture-pdf-paper` share `evals/skills/lib/capture-skill-contract.mjs` (the common capture-skill contract grader + thin runner). Its common checks include the propose/confirm seam, sink dedup trust, the controlled vocabulary and provenance; each pack adds its own `extra` checks.

## Related docs

- [evals/README.md](../README.md): the three eval trees
- [release-gates/README.md](../release-gates/README.md): the runner whose conventions these packs borrow
- [orion-cli.md](../../docs/architecture/orion-cli.md): the `orion para` verbs the packs exercise
- [para-runtime.md](../../docs/architecture/para-runtime.md): how PARA writes reach the vault and SQLite
