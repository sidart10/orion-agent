# Contributing to Orion Agent

Thank you for your interest in contributing! For setup and architecture context, see [`README.md`](README.md), [`AGENTS.md`](AGENTS.md), [`DESIGN.md`](DESIGN.md), and [`docs/architecture/`](docs/architecture/).

## Setup

```bash
nvm use                         # Node 22 — pinned in .nvmrc; better-sqlite3 requires Node 22 ABI
npm ci --legacy-peer-deps
npm run install:sidecar:locked  # the Node sidecar has its own lockfile
npm run setup:dev-signing       # macOS only, once per machine: avoids repeated keychain prompts
npm run tauri:dev               # full desktop app (or `npm run dev` for the web UI only)
```

## Before you open a PR

Run the validation gates matching your change:

| Gate | Command |
| --- | --- |
| `src/` type-clean | `npx tsc -p tsconfig.src.json --noEmit` → **0 errors** |
| Unit tests | `npm run test:unit` |
| Rust compiles | `cargo check --manifest-path src-tauri/Cargo.toml` |
| `tauri` crate == `@tauri-apps/api` | `npm run check:tauri-pairing` |
| No Claude Agent SDK in sidecar | `npm run check:claude-absence` |
| Generated registries current | `npm run check:generated` |
| Design primitives (when touching `src/components/ui`) | `npm run design:primitives-lint` |
| Pi runtime contract (when touching `sidecar/engine/**` or `query/**`) | `npm run check:pi-runtime-contract` |

**Database migrations:** Add `applyMigrationNNNN` in `src/db/migrations/runner.ts`, chain it in `applyMigrations()`, bump `LATEST_MIGRATION_VERSION`, and commit the matching `.sql` pair (`npm run db:generate:ts`).

## Branches, Commits & PRs

- Work on a focused branch and open a pull request against `main`.
- Keep PRs scoped to one concern and reference the relevant issue (`Closes #N`).
- Use conventional commit prefixes (`feat:`, `fix:`, `docs:`, `test:`, `chore:`) with a scope, e.g. `fix(sidecar): ...`.
- By submitting a contribution, you agree that your contribution may be licensed under the repository's [LICENSE](LICENSE) (PolyForm Noncommercial 1.0.0) and any commercial licenses granted by the maintainer.

## Two folders people confuse

- **`prompts/`** — Orion's *shipped* runtime config: agents, skills, system prompts, and design systems bundled into the app.
- **`.claude/`** — Developer harness settings for working on this repository. Product runtime config never goes here.

## Getting help

Open an issue on [GitHub Issues](https://github.com/sidart10/orion-agent/issues). For security vulnerabilities, see [SECURITY.md](SECURITY.md).
