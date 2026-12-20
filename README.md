# Orion Agent (for Productivity)

> **A local-first AI Second Brain for personal productivity** — PARA knowledge vault, compounding hybrid memory, interactive knowledge graph, projects, and canvas artifacts that stay 100% on your machine.

[![CI Pipeline](https://github.com/sidart10/orion-agent/actions/workflows/test.yml/badge.svg)](https://github.com/sidart10/orion-agent/actions/workflows/test.yml)
[![License: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/License-PolyForm%20Noncommercial%201.0.0-blue.svg)](LICENSE)
[![Tauri 2](https://img.shields.io/badge/Tauri-2-blue.svg)](https://tauri.app)
[![Next.js 16](https://img.shields.io/badge/Next.js-16-black.svg)](https://nextjs.org)

**Orion Agent** is a desktop Second Brain workspace built with **Tauri 2 (Rust)**, **Next.js 16 / React 19**, and a **Node.js Pi agent runtime**. Instead of trapping your thinking inside ephemeral chat threads, every conversation, note, bookmark, task, project, and distilled reflection lives as plain files in a local **PARA vault** paired with a **SQLite + vector (`sqlite-vec` / `fastembed`) memory index**.

- **100% local-first:** Your files, SQLite database, and embeddings stay on disk. Zero hosted account, zero cloud lock-in, and zero telemetry by default.
- **AI-With-You, not AI-For-You (CODE):** Follows the **Capture → Organize → Distill → Express** loop — Orion Agent surfaces candidates, drafts, and connections, while *you* own the classification and final move.
- **Bring Your Own Intelligence:** Connect your own API keys (Anthropic, OpenAI, Gemini, OpenRouter, Groq, xAI, Mistral, DeepSeek — stored in your OS keychain), sign in with your Claude or ChatGPT Codex subscription, or run completely offline with **Ollama**.

---

## Core Second Brain Surfaces

| Surface | What it does |
|---------|--------------|
| **PARA Vault & Projects** | Plain-text Markdown + YAML vault (`Projects/`, `Areas/`, `Resources/`, `Archive/`, `Inbox/`) under `~/Orion/vaults/local/`. Each project combines Home, Tasks, Sessions, Files, and behavioral context (`CLAUDE.md`). |
| **Memory & Explore Graph** | Local semantic + full-text hybrid search (`sqlite-vec` + `fastembed` + SQLite FTS), interactive knowledge graph over your vault entities, and nightly **Dream-Cycle** reflections that stage insights for your review. |
| **Library & Distillation** | File tree, preview pane, pinned references, contacts, media library, inbox triage, and archive rules so captured material actually gets distilled instead of rotting in folders. |
| **Chat (Grounded in Your Vault)** | Streams responses with live tool-call visibility, session checkpoints/rewind, file attachments, and explicit permission prompts (`Sandboxed` by default; `Unrestricted` only with recorded consent). |
| **Canvas & Artifacts** | Side-by-side workspace to view, edit, and export deliverables generated from your knowledge: sandboxed HTML previews (with an allow-listed bridge), rich text, code, PDF, PPTX, spreadsheets, images, audio, and video. |
| **Studio, MCP & Automations** | Customize Agents, Skills, Design Systems, Hooks, external MCP servers, CLI tools, scheduled local jobs, and optional Telegram/Discord bridges. |

---

## Architecture

```mermaid
flowchart LR
  subgraph App["Orion Agent Desktop"]
    ui["Next.js 16 / React 19 UI\nPARA · Explore · Library · Chat · Canvas"]
    rust["Tauri 2 / Rust Shell\nVault · SQLite · sqlite-vec · fastembed · OS Keychain"]
    sidecar["Node.js Sidecar (Pi SDK)\nQuery Pipeline · Permissions · Dream-Cycle · MCP · Skills"]
  end

  subgraph Local["Your Machine"]
    vault[("PARA Vault\nMarkdown + YAML")]
    db[("SQLite + Vector Index")]
  end

  subgraph Models["Your Models (BYOK / OAuth / Local)"]
    llm["Anthropic · OpenAI · Gemini · OpenRouter · Ollama"]
  end

  ui <--> rust
  rust <--> sidecar
  rust <--> vault
  rust <--> db
  sidecar <--> vault
  sidecar <--> llm
```

The React frontend communicates with the Rust shell over typed Tauri IPC commands. Rust owns the local vault, SQLite database, OS keychain credentials, local `fastembed` + `sqlite-vec` indexing, and sidecar lifecycle, exchanging camelCase JSON lines with the Node.js sidecar over stdin/stdout. Every agent turn runs in-process on the **Pi SDK** ([ADR-008](docs/adr/ADR-008-pi-only-runtime.md)).

### Repository Map

| Path | What lives there |
|------|------------------|
| `src/` | Frontend: Next.js 16 static export, React 19, Tailwind CSS 4, Zustand stores, XState v5 streaming machine, Drizzle SQLite schema & migrations. |
| `src-tauri/src/` | Rust shell: Tauri commands, SQLite, PARA vault, OS keychain credentials, `fastembed` + `sqlite-vec` memory index, sidecar manager. |
| `src-tauri/sidecar/` | Node.js agent host: Pi engine, query pipeline, permission middleware, dream-cycle & cron jobs, plugins, built-in MCP servers, and CLI tools. |
| `prompts/` | Bundled runtime configuration: Second Brain identity/CODE thesis prompts, agents, skills (`capture-*`, `distill-resource`, `inbox-triage`, `tag-garden`, `vault-audit`), craft rules, and design systems. |
| `design-system/` | Shared CSS tokens and theme primitives (`Parchment` & `Obsidian`). |
| `tests/` | Vitest unit/integration suites and Playwright E2E/visual tests. |
| `evals/` | Local evaluation harnesses (`skills/`, `release-gates/`, `langfuse/`). |
| `docs/` | Architecture decision records (`docs/adr/`), subsystem docs (`docs/architecture/`), public roadmap ([docs/ROADMAP.md](docs/ROADMAP.md)), and design system contract ([DESIGN.md](DESIGN.md)). |

---

## Prerequisites

- **Node.js 22** (pinned in `.nvmrc`; `better-sqlite3` native bindings require Node 22).
- **Rust 1.88+** (`rust-version` in `src-tauri/Cargo.toml`) and [Tauri 2 system prerequisites](https://v2.tauri.app/start/prerequisites/).
- **OS:** macOS 12+ (Apple Silicon primary target). Linux and Windows are experimental — see [docs/ROADMAP.md](docs/ROADMAP.md).
- **Model access:** At least one API key (Anthropic, OpenAI, Gemini, OpenRouter, etc.), a Claude/ChatGPT subscription login, or a local [Ollama](https://ollama.com) installation.

## Quick Start

```bash
git clone https://github.com/sidart10/orion-agent.git
cd orion-agent

nvm use                          # Node 22 from .nvmrc
npm ci --legacy-peer-deps        # Install root dependencies
npm run install:sidecar:locked   # Install sidecar dependencies
npm run setup:dev-signing        # macOS only, once per machine (avoids repeated keychain prompts)
npm run tauri:dev                # Launches Next.js + Rust shell + Node sidecar
```

Once Orion Agent opens:
1. Complete the brief Second Brain setup wizard (or jump to **Settings → AI Accounts**).
2. Add an API key (saved to your OS keychain), connect your Claude / ChatGPT account via OAuth, or configure Ollama under **Settings → AI Models**.
3. Start capturing notes, organizing PARA projects/areas, and exploring your memory graph under `~/Orion/vaults/local/`.

> **Note:** `npm run dev` serves only the Next.js UI at `http://localhost:3000` without the Rust shell or sidecar. Use `npm run tauri:dev` for the full desktop app. See [docs/development/local-setup.md](docs/development/local-setup.md) for staging gitignored bundle directories before a fresh Rust build.

## Common Commands

| Command | Purpose |
|---------|---------|
| `npm run tauri:dev` | Run the full desktop app in development |
| `npm run dev` | Run the web UI alone on port 3000 |
| `npm run build` | Build the Next.js static export + generated registries |
| `npm run tauri:build` | Build an installable desktop binary |
| `npx tsc -p tsconfig.src.json --noEmit` | Type-check `src/` (0-error bar) |
| `npm run lint` / `npm run lint:sidecar` | ESLint over frontend / sidecar |
| `npm run test:unit` | Run Vitest unit tests |
| `npm run test:integration` | Run Vitest integration tests |
| `cargo check --manifest-path src-tauri/Cargo.toml` | Type-check Rust shell |
| `npm run check:generated` | Verify generated skill, agent, tool, and hook registries |
| `npm run check:tauri-pairing` | Verify `tauri` crate matches `@tauri-apps/api` |
| `npm run check:claude-absence` | Verify no removed legacy runtime references remain |
| `npm run update-models` | Refresh the vendored model catalog from `models.dev` |

## Security & Privacy

- **Local-first by default:** No hosted account, no payment/billing backend, and no telemetry unless you explicitly configure your own Sentry/Langfuse keys locally.
- **OS keychain isolation:** API keys and connector secrets live in your OS keychain and are stripped from agent Bash child environments.
- **Sandboxed Canvas & MCP isolation:** HTML previews run in a sandboxed iframe over an allow-listed Comlink bridge, external URL previews block internal/private IP ranges (SSRF protection), and MCP `${VAR}` expansion is restricted to allow-listed connector/path variables.

See [SECURITY.md](SECURITY.md) for responsible disclosure instructions.

## Documentation & Contributing

- [docs/ROADMAP.md](docs/ROADMAP.md) — known issues and public engineering roadmap
- [CONTRIBUTING.md](CONTRIBUTING.md) — setup, PR gates, commit style, and migration workflow
- [AGENTS.md](AGENTS.md) — architecture and conventions for AI coding agents
- [DESIGN.md](DESIGN.md) — design system contract
- [docs/index.md](docs/index.md) — full documentation index
- [NOTICE](NOTICE) — third-party open-source attributions

## License

Orion Agent is licensed under the **[PolyForm Noncommercial License 1.0.0](LICENSE)** (`PolyForm-Noncommercial-1.0.0`).

- **Permitted:** Personal use, hobby projects, research, study, experimentation, and use by charitable, educational, public research, and noncommercial organizations.
- **Not permitted without a separate commercial license:** Any commercial use, commercial hosting, or commercial redistribution.

For commercial licensing inquiries, please reach out to the maintainer via GitHub.

Required Notice: Copyright (c) 2026 Sid Dani / Orion Agent (https://github.com/sidart10/orion-agent)
