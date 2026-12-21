<div align="center">

<img src="docs/assets/logo.png" alt="Orion Agent" width="88" height="88" />

# Orion Agent

### Your Local-First AI Second Brain for Personal Productivity

**Plain-text PARA vault · Hybrid vector + graph memory · Sandboxed Canvas · BYOK, Claude/ChatGPT OAuth & Ollama**

[![License: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/License-PolyForm%20Noncommercial%201.0.0-D4AF37.svg?style=flat-square)](LICENSE)
[![Tauri 2](https://img.shields.io/badge/Tauri-2.x-24C8DB.svg?style=flat-square&logo=tauri&logoColor=white)](https://tauri.app)
[![Next.js 16](https://img.shields.io/badge/Next.js-16-000000.svg?style=flat-square&logo=nextdotjs&logoColor=white)](https://nextjs.org)
[![Pi SDK](https://img.shields.io/badge/Runtime-Pi%20SDK-6E56CF.svg?style=flat-square)](docs/adr/ADR-008-pi-only-runtime.md)
[![Releases](https://img.shields.io/github/v/release/sidart10/orion-agent?include_prereleases&style=flat-square&label=Download)](https://github.com/sidart10/orion-agent/releases)

[Why Orion Agent](#why-orion-agent) · [Screenshots](#visual-tour) · [Connect Your Agents](#connect-all-your-existing-agents-subscriptions--tools) · [Download & Setup](#download--installation) · [Tech Stack](#architecture--tech-stack) · [Roadmap](docs/ROADMAP.md)

<br />

<img src="docs/assets/home-dark.png" alt="Orion Agent — Obsidian Dark Workspace" width="100%" />

</div>

---

## Why Orion Agent?

Most AI tools trap your thinking inside disposable cloud chat threads. Every week you re-explain your projects, lose yesterday's research, and hand your private notes to someone else's server — or worse, "autonomous" agents silently overwrite your files without asking.

**Orion Agent is a different kind of workspace:** a **local-first AI Second Brain** that runs natively on your desktop, stores everything as plain Markdown and YAML files on your own disk, indexes your knowledge with local embeddings, and lets you plug in **every model, subscription, agent, and MCP tool you already use**.

### The Concept: *AI-With-You* + CODE + PARA

Orion Agent is built around two proven ideas from personal knowledge management:

1. **PARA on Plain Disk (`~/Orion/vaults/local/`):** Every project, life area, reference resource, archive item, and inbox capture lives in standard folders (`Projects/`, `Areas/`, `Resources/`, `Archive/`, `Inbox/`) with human-readable Markdown + YAML metadata. You own your brain forever — open it in Obsidian, VS Code, or git anytime.
2. **The CODE Asymmetry (`Capture → Organize → Distill → Express`):** Orion Agent follows an **AI-With-You** doctrine ([`prompts/system/01-thesis.md`](prompts/system/01-thesis.md)). Capture and Distill are where your judgment lives — so Orion Agent transcribes, normalizes, connects, and *stages candidates for your review*, stopping one move before completion so **you always own your thinking**.

| Stage | What Orion Agent does | What You own |
| --- | --- | --- |
| **Capture** | Pulls URLs, PDFs, YouTube transcripts, bookmarks, and quick notes into `Inbox/` | Deciding what actually resonated |
| **Organize** | Suggests PARA routing across `Projects/`, `Areas/`, `Resources/`, and `Archive/` | Accepting, redirecting, or archiving |
| **Distill** | Runs local semantic search (`sqlite-vec` + `fastembed`), maps your Explore graph, and stages nightly **Dream-Cycle** reflections | Promoting insights and editing notes |
| **Express** | Drafts briefs, interactive HTML prototypes, decks, spreadsheets, docs, and code in **Canvas** | Finalizing, shipping, and owning the output |

---

## Visual Tour

### Editorial Workspace — Obsidian Dark & Parchment Light
Built around calm, magazine-grade typography with two native themes (`Obsidian` dark & `Parchment` light), live tool visibility, session checkpoints, and explicit permission boundaries (`Sandboxed` by default).

<table>
  <tr>
    <td width="50%">
      <img src="docs/assets/home-dark.png" alt="Orion Agent — Obsidian Dark" />
      <p align="center"><sub><b>Obsidian Dark</b> — Chat, Projects, Library, Explore, Studio & Automations</sub></p>
    </td>
    <td width="50%">
      <img src="docs/assets/home-light.png" alt="Orion Agent — Parchment Light" />
      <p align="center"><sub><b>Parchment Light</b> — Warm editorial canvas for deep thinking & writing</sub></p>
    </td>
  </tr>
</table>

### Studio, AI Accounts, MCP Tools & Local PARA Vault

<table>
  <tr>
    <td width="50%">
      <img src="docs/assets/studio-dark.png" alt="Studio — Agents, Skills, Resources, Hooks & Tools" />
      <p align="center"><sub><b>Studio</b> — Manage folder-based Agents (<code>AGENTS.md</code>), Skills, Hooks & Tools</sub></p>
    </td>
    <td width="50%">
      <img src="docs/assets/settings-ai-accounts-dark.png" alt="AI Accounts — Claude OAuth, ChatGPT Codex OAuth & BYOK Keys" />
      <p align="center"><sub><b>AI Accounts</b> — Reuse Claude Pro/Max & ChatGPT subscriptions, or BYOK keys in your OS Keychain</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/assets/settings-connections-dark.png" alt="Connections — MCP Servers" />
      <p align="center"><sub><b>MCP Connections</b> — Plug in GitHub, Linear, Notion, Exa, local filesystems, or any custom MCP server</sub></p>
    </td>
    <td width="50%">
      <img src="docs/assets/settings-vault-light.png" alt="Local PARA Vault Storage" />
      <p align="center"><sub><b>Local PARA Vault</b> — Plain Markdown & YAML on your own disk, zero cloud lock-in</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/assets/settings-design-light.png" alt="57 Built-in Design Systems" />
      <p align="center"><sub><b>57 Built-In Design Systems</b> — Every Canvas prototype, doc, or deck inherits a curated house style</sub></p>
    </td>
    <td width="50%">
      <img src="docs/assets/settings-about-light.png" alt="Orion Agent Settings Overview" />
      <p align="center"><sub><b>Local-First & Auditable</b> — Built-in credential audit log, zero forced telemetry</sub></p>
    </td>
  </tr>
</table>

---

## Connect ALL Your Existing Agents, Subscriptions & Tools

You don't need to migrate away from the AI subscriptions, custom agents, or MCP tools you already love — **Orion Agent plugs directly into all of them:**

### 1. Models & Subscriptions (Zero Orion Account Required)
- **Claude Pro / Max (OAuth):** Sign in directly with your existing Anthropic subscription in **Settings → AI Accounts**.
- **ChatGPT Plus / Pro (Codex OAuth):** Sign in directly with your existing OpenAI subscription (reuses existing Codex CLI credentials if present).
- **Bring Your Own API Keys (BYOK):** Anthropic, OpenAI, Google Gemini, OpenRouter (GLM, Qwen, Llama, etc.), Groq, xAI, Mistral, DeepSeek, and Cerebras. Keys are stored natively in your **macOS Keychain / Windows Credential Manager / Linux secret store** and stripped from agent Bash environments.
- **100% Offline Local Models (Ollama):** Automatic detection of your local Ollama server and installed models in **Settings → AI Models**.

### 2. Bring Your Existing Agents (`AGENTS.md` Folder Standard)
Orion Agent uses a clean folder-per-agent layout so you can drop in your own custom agents without touching app source code:

```text
~/Orion/vaults/local/agents/<your-agent-slug>/
├── config.yaml    # Name, description, default model, thinking level, tool scope
├── AGENTS.md      # Core instructions & operating contract
├── SOUL.md        # Optional voice / persona (top-level chat only)
└── MEMORY.md      # Optional persistent agent memory
```

User vault agents override built-in agents cleanly, and you can browse or edit them directly in **Studio → Agents**.

### 3. Plug In Any MCP Server (HTTP, SSE, stdio, OAuth 2.1)
Add any Model Context Protocol server via **Studio → Tools** or `~/Orion/vaults/local/.mcp.json`:

```json
{
  "mcpServers": {
    "github": {
      "type": "http",
      "url": "https://api.githubcopilot.com/mcp"
    },
    "filesystem-notes": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/path/to/notes"]
    }
  }
}
```

- Supports **OAuth 2.1 + PKCE**, keychain-backed `${ORION_CONNECTOR_*}` secrets, and strict host-secret isolation (untrusted MCP configs can never read host API keys).

### 4. Skills, Hooks, Plugins & Messaging Bridges
- **Skills (`SKILL.md`):** Ships with 26 built-in second-brain skills (`inbox-triage`, `capture-url`, `capture-pdf-paper`, `capture-youtube-transcript`, `distill-resource`, `tag-garden`, `vault-audit`, `create-agent`, `create-automation`, and more) — plus drop custom skills in `~/Orion/vaults/local/.orion/skills/`.
- **Plugins:** Install local or GitHub plugin packs from **Marketplace**.
- **Telegram & Discord Bots:** Optionally connect a bot token in **Settings → Messaging** to capture notes and query your local Second Brain from your phone.

---

## How You Can Use Orion Agent Every Day

- **Instant Knowledge Capture:** Drop a URL, PDF paper, YouTube link, or brain dump into chat or `Inbox/`. Orion extracts clean Markdown, suggests tags and PARA placement, and waits for your approval.
- **Project Command Center:** Open any PARA Project to see its Home brief, Tasks, past Sessions, and Files side-by-side — every new chat inside that project automatically carries its `CLAUDE.md` context.
- **Explore Your Knowledge Graph:** Visually inspect how your notes, projects, contacts, and resources connect across your vault using hybrid `sqlite-vec` vector search + SQLite FTS5.
- **Nightly Dream-Cycle Compounding:** An optional local cron job consolidates your episodic journal into reflection candidates staged in `.orion/reflections/` so insights compound across weeks without silent edits.
- **Turn Notes into Deliverables in Canvas:** Generate interactive HTML prototypes, slide decks, spreadsheets, reports, and code previews side-by-side — styled automatically with any of **57 built-in design systems**.
- **Scheduled Local Automations:** Run recurring morning digests, weekly PARA archive reviews, or research briefs in **Automations** using your chosen model and timezone.

---

## Download & Installation

### Option 1 — Download the Desktop App (Recommended)

Grab the latest prebuilt desktop installer directly from **[GitHub Releases](https://github.com/sidart10/orion-agent/releases/latest)**:

| Platform | Installer | Notes |
| --- | --- | --- |
| **macOS (Apple Silicon, macOS 12+)** | `.dmg` | Drag **Orion Agent** to Applications. On unsigned community builds, run `xattr -cr "/Applications/Orion Agent.app"` once in Terminal to clear Gatekeeper. |
| **Windows (x64)** | `-setup.exe` | NSIS installer (click *More info → Run anyway* if Windows SmartScreen prompts on unsigned community builds). |
| **Linux (x64, experimental)** | `.deb` / `.AppImage` | Ubuntu 22.04/24.04+ (`chmod +x *.AppImage` to run directly). |

All releases include a verified `SHA256SUMS.txt` checksum file.

---

### Option 2 — Build & Run From Source (2 Commands)

#### Prerequisites
| Dependency | Required Version | Install |
| --- | --- | --- |
| **Node.js** | `22.23.1+` (pinned in [`.nvmrc`](.nvmrc)) | `nvm install 22 && nvm use` (needed for `better-sqlite3` ABI) |
| **Rust & Cargo** | `1.88+` | [rustup.rs](https://rustup.rs) |
| **Platform deps** | macOS 12+ · Windows x64 · Linux (experimental) | [Tauri 2 Prerequisites](https://v2.tauri.app/start/prerequisites/) |

#### Quick Setup & Launch

```bash
# 1. Clone the repository
git clone https://github.com/sidart10/orion-agent.git
cd orion-agent

# 2. Run the one-command setup script
#    Checks Node 22 + Rust, installs root & sidecar deps, and stages Tauri bundle resources
nvm use
npm run setup

# 3. (macOS only, once per machine) Avoid repeated macOS Keychain prompts during dev
npm run setup:dev-signing

# 4. Launch the desktop app
npm run tauri:dev
```

To build a standalone installable `.dmg` / `.app` / `.exe` / `.AppImage` locally:

```bash
npm run tauri:build
```

#### First-Run Setup (60 Seconds)
1. **Personalize your local profile** — no email, no account signup, no cloud login.
2. **Connect at least one model source** in **Settings → AI Accounts** (or **AI Models** for Ollama):
   - Click **Sign in with Anthropic** (Claude Pro/Max) or **Sign in with ChatGPT** (Codex), **or**
   - Paste an API key (Anthropic, OpenAI, Gemini, OpenRouter, Groq, xAI, DeepSeek, Mistral), **or**
   - Start **Ollama** locally (`ollama serve`) for 100% offline use.
3. *(Optional)* Connect external MCP servers in **Studio → Tools**.
4. Start capturing, organizing, and building in your local vault at `~/Orion/vaults/local/`.

> **Tip:** Prefer env vars over the UI? Copy [`.env.example`](.env.example) to `.env.local` and set `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, etc.

---

## Architecture & Tech Stack

```mermaid
flowchart LR
  subgraph Desktop["Orion Agent Desktop App"]
    ui["Next.js 16 + React 19 UI\nTailwind v4 · XState v5 · Zustand"]
    rust["Tauri 2 / Rust Shell\nIPC · Vault · SQLite · OS Keychain · fastembed"]
    sidecar["Node.js Sidecar (Pi SDK)\nQuery Pipeline · Sandbox · MCP · Dream-Cycle · Cron"]
  end

  subgraph Machine["100% Local Data"]
    vault[("PARA Vault\nMarkdown + YAML")]
    db[("SQLite + sqlite-vec + FTS5")]
  end

  subgraph Providers["Your Models & Tools"]
    llms["Claude/Codex OAuth · BYOK APIs · Ollama"]
    mcp["External MCP Servers · Skills · Bots"]
  end

  ui <--> rust
  rust <--> sidecar
  rust <--> vault
  rust <--> db
  sidecar <--> vault
  sidecar <--> llms
  sidecar <--> mcp
```

| Layer | Technologies |
| --- | --- |
| **Desktop Shell** | **Tauri 2** (Rust `1.88+`), native OS Keychain (`keyring`), `portable-pty`, `tokio` |
| **Frontend UI** | **Next.js 16** (static export), **React 19**, **Tailwind CSS v4**, **XState v5** (streaming state machine), **Zustand**, **TipTap** (rich Markdown), **Recharts**, **react-force-graph-2d**, **xterm.js**, **Shiki**, **Motion** |
| **Agent Runtime** | **Node.js 22 sidecar** running the **Pi SDK** (`@earendil-works/pi-ai` + `@earendil-works/pi-coding-agent`, [ADR-008](docs/adr/ADR-008-pi-only-runtime.md)), `@modelcontextprotocol/sdk`, `@carderne/sandbox-runtime`, `croner` |
| **Local Data & Memory** | **SQLite** (`rusqlite` + `better-sqlite3` + **Drizzle ORM**), **`fastembed`** (local ONNX embeddings), **`sqlite-vec`** (vector search), **FTS5**, plain-text **PARA** Markdown + YAML |
| **Canvas & Artifacts** | Sandboxed `iframe` + allow-listed **Comlink** RPC bridge, **DOMPurify**, **Sucrase**, **pdf-lib** / **react-pdf**, **exceljs**, **57 vendored Design Systems** |
| **Messaging (Optional)** | **grammY** (Telegram) & **discord.js** (Discord) |
| **Testing & Quality** | **Vitest** (unit + integration), **Playwright** (E2E/visual), **ast-grep**, prompt & registry linters |

---

## Common Developer Commands

| Command | Purpose |
| --- | --- |
| `npm run setup` | Full first-time local setup (Node/Rust check, deps, staged bundle dirs) |
| `npm run tauri:dev` | Run the full desktop app in development |
| `npm run dev` | Run the Next.js UI alone on `http://localhost:3000` |
| `npm run build` | Build Next.js static export + regenerate skill/agent/tool/hook registries |
| `npm run tauri:build` | Build an installable desktop binary |
| `npx tsc -p tsconfig.src.json --noEmit` | Type-check `src/` (0-error bar) |
| `npm run test:unit` / `test:integration` | Run Vitest suites |
| `cargo check --manifest-path src-tauri/Cargo.toml` | Type-check Rust shell |
| `npm run lint:prompts` | Validate shipped prompts, agents, skills & generated registries |
| `npm run check:tauri-pairing` | Verify `tauri` crate matches `@tauri-apps/api` |
| `npm run update-models` | Refresh the vendored model catalog from `models.dev` |

---

## Security & Privacy

- **Zero hosted account & zero forced telemetry:** No cloud backend, no billing/Stripe dependency, and Sentry/Langfuse stay completely off unless you explicitly configure your own keys locally.
- **OS keychain + Bash isolation:** Provider API keys live in your OS keychain and are stripped from every agent Bash child environment.
- **Sandboxed Canvas & MCP guardrails:** HTML artifacts execute in a sandboxed iframe behind an allow-listed RPC bridge, external URL previews enforce SSRF IP/redirect protection, and `.mcp.json` `${VAR}` expansion is allow-listed to `ORION_CONNECTOR_*` and safe non-secret path variables.

See [SECURITY.md](SECURITY.md) for responsible disclosure instructions.

---

## Documentation, Roadmap & Contributing

- **[docs/ROADMAP.md](docs/ROADMAP.md)** — known issues, Linux/Windows status, and upcoming milestones
- **[CONTRIBUTING.md](CONTRIBUTING.md)** — PR gates, commit conventions, and migration workflow
- **[docs/development/local-setup.md](docs/development/local-setup.md)** — deep troubleshooting & toolchain guide
- **[docs/adr/](docs/adr/README.md)** — architecture decision records
- **[DESIGN.md](DESIGN.md)** — editorial design system contract
- **[NOTICE](NOTICE)** — third-party open-source attributions

---

## License

Orion Agent is licensed under the **[PolyForm Noncommercial License 1.0.0](LICENSE)** (`PolyForm-Noncommercial-1.0.0`).

- **Permitted:** Personal use, hobby projects, research, study, experimentation, and use by charitable, educational, public research, and noncommercial organizations.
- **Not permitted without a separate commercial license:** Any commercial use, commercial hosting, or commercial redistribution.

For commercial licensing inquiries, please reach out via GitHub.

```text
Required Notice: Copyright (c) 2026 Sid Dani / Orion Agent (https://github.com/sidart10/orion-agent)
```
