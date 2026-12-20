> Last verified against code: **2026-11-11**.

# Markdown & File Rendering

**Context:** any surface that shows a markdown document or a source file renders it: frontmatter as a key/value table, the body as styled markdown, code with syntax highlighting. No surface should dump file text into a raw `<pre>` or a read-only `<textarea>` (the one current exception, `ContentViewer`, is listed under Consumers below).

## The Rule

**Never render markdown or a source file as a raw `<pre>{text}</pre>` or read-only `<textarea>`.** Use the shared rendering layer in `src/components/markdown/`.

| Need | Use | Notes |
| --- | --- | --- |
| Render any markdown string | `<MarkdownView source={md} />` | `src/components/markdown/MarkdownView.tsx`: the shared renderer for new surfaces |
| A capability/file pane (Read + Raw/Edit) | `<CapabilityFileViewer .../>` | `src/components/markdown/CapabilityFileViewer.tsx` |
| Frontmatter as a key/value table | `<FrontmatterTable data={fm} />` | `src/components/markdown/FrontmatterTable.tsx` |
| Split `---` frontmatter from body (parsed) | `splitFrontmatter(text)` | `src/components/markdown/frontmatter.ts` |
| Split frontmatter verbatim, for editors that must re-attach it on save | `splitRawFrontmatter(text)` | same file; `fmRaw + body === text` |
| Syntax-highlight a code/config file | `<ShikiCodeBlock code={src} language="yaml" />` | `src/components/canvas/editors/ShikiCodeBlock.tsx` (singleton highlighter) |

## How it works

- **MarkdownView** = `react-markdown` + `remark-gfm` (GFM tables, task lists, strikethrough) inside a `prose prose-sm` wrapper. The `.prose` rule in `src/app/globals.css` (under the "PROSE DARK-MODE OVERRIDES — MUST BE UNLAYERED" header) maps the typography plugin's `--tw-prose-*` variables to Orion tokens, so headings, links (gold), tables, code and blockquotes are styled in light and dark with no extra work. Fenced code goes to `ShikiCodeBlock`, which is lazy-loaded so `shiki` stays out of the chat startup chunk (a plain `<pre><code>` shows while it loads). Inline code renders as `bg-orion-bg-tertiary` text.
- **CapabilityFileViewer** is the file pane. It treats `.md` and `.mdx` as markdown. `READ` mode (the default): markdown → `FrontmatterTable` (when the file has frontmatter) + `MarkdownView(body)`; any other file → `ShikiCodeBlock`, with the language picked from the extension. `RAW` mode: an editable file shows a source `<textarea>` (`onChange` goes to the caller, which owns the debounced save) and its toggle reads "Edit"; a read-only file shows its source through `ShikiCodeBlock`. The viewer owns its header: filename, the Read/Raw toggle, and a caller `rightSlot`.
- **FrontmatterTable** humanizes keys (`allowed-tools` → "Allowed tools"), renders `allowed-tools` / `tools` values as square chips (`bg-orion-bg-tertiary`, no radius class), and separates rows with 1px containment borders.
- **ShikiCodeBlock** loads the languages in `SUPPORTED_LANGS` once and falls back to `text` for anything else. `markdown` is not in that list, so the read-only RAW view of a markdown file is not highlighted.

## Consumers

| Surface | Uses |
| --- | --- |
| Studio Agents and Skills (`src/components/studio/AgentWorkspace.tsx`, `SkillWorkspace.tsx`) | `CapabilityFileViewer`. AGENTS.md / SOUL.md / MEMORY.md / SKILL.md render as markdown; `config.yaml`, scripts and references render through Shiki. `rightSlot` is the "Edit" (duplicate-to-vault) button for built-ins or a `SaveIndicator` for editable files. |
| Studio Hooks and Tools (`HookWorkspace.tsx`, `ToolWorkspace.tsx`) | `MarkdownView` |
| Settings → Automations (`src/components/settings/AutomationSettingsView.tsx`) | `MarkdownView` |
| Library contact page (`src/components/library/contacts/ContactDetailPage.tsx`) | `MarkdownView` |
| Library file preview (`src/components/library/FilePreview.tsx`) | `CapabilityFileViewer` for code and text files; HTML files open in its own `HtmlFileEditor`; markdown files open in a Tiptap editor with `FrontmatterTable` above and `splitRawFrontmatter` preserving the frontmatter on save |

These components render markdown with `react-markdown` directly instead of `MarkdownView`:

| Component | Why it matters |
| --- | --- |
| `src/components/chat/AgentMessage.tsx` | The chat assistant renderer. Same `prose prose-sm` + `remark-gfm` base, plus chat-only components (clickable file paths, executable blocks). |
| `src/components/chat/ActivityStreamV3/ThinkingItemV3.tsx` | Thinking rows. |
| `src/components/command-center/TaskDetailPanel.tsx` | Task notes. |
| `src/components/marketplace/ContentViewer.tsx` | Rendered/Source toggle. Breaks this rule: the Source view is a raw `<pre className="text-xs font-mono">`, and the rendered view adds `prose-headings:font-serif`. |

## Design constraints (honored by the layer)

- `.prose` styling complies with `DESIGN.md` §2: Inter headings (no serif), gold links, tokens only. The blockquote keeps the gold left border from the shared `.prose` theme, the same as chat; `DESIGN.md` §2 names it as the sole exemption from the no-decorative-lines lock.
- Structural radius is 0 (sharp corners): do not add `rounded-*` to code blocks or tables.
- Shiki theme is `tokyo-night`, with the theme's navy editor background `#1a1b26` remapped to Orion near-black `#0b0b0d` via `SHIKI_COLOR_REPLACEMENTS`. `SHIKI_THEME` and `SHIKI_COLOR_REPLACEMENTS` are exported from `ShikiCodeBlock.tsx`, the only place to change the theme; the canvas `CodePreview.tsx` imports the same constants.

## When adding a new file-viewing surface

Compose `CapabilityFileViewer` (or `MarkdownView` + `ShikiCodeBlock` directly). Do NOT reimplement a renderer. If you need a new fenced-code language, add it to `SUPPORTED_LANGS` in `ShikiCodeBlock.tsx`. If you need a new frontmatter value renderer (e.g. a date), extend `FrontmatterTable`.

## Related docs

- [tailwind-v4-conventions.md](tailwind-v4-conventions.md): `@plugin "@tailwindcss/typography"` and the unlayered `.prose` rule
- [orion-design-tokens.md](orion-design-tokens.md): the tokens the `.prose` rule maps to
- [chat-stream-and-composer.md](chat-stream-and-composer.md): the chat assistant turn and its chat-only markdown components
- [canvas-widget-rendering.md](canvas-widget-rendering.md): the canvas Tiptap `document` mode is an editor path, not a read renderer
- [studio.md](../../architecture/studio.md): the Studio workspaces that use `CapabilityFileViewer`
