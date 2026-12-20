# DESIGN.md — Orion Agent Design Source of Truth

**Status:** AUTHORITATIVE. The single canonical design document for Orion Agent. Last verified against code on **2026-11-11**.
Earlier design documents (`BRAND.md`, the V3 locked-source-of-truth docs, `CANONICAL-COMPONENTS.md`, `PAGE-SPECS.md` and the HTML mockup set) no longer exist in the tree and carry no authority. They are recoverable from git tags `archive/2026-08-19/pre-github-only` and `archive/2026-11-11/pre-docs-purge`. No archived document may drive new implementation.

---

## §0 Status & Authority

**Tie-break order** when sources disagree:

1. **Shipped code — token VALUES.** `design-system/styles/globals.css` + `design-system/styles/themes.css` + `src/app/globals.css` (+ `src/lib/motion/tokens.ts` for JS motion). If this doc and code disagree on a hex/px/ms, code wins and the discrepancy belongs in §15.
2. **This doc — design language, rules, and locks.** What gold means, where radius applies, what a page may never do. When code breaks a lock, the lock stands and the break is listed as Known drift under the section (and in §15) until someone fixes the code or the owner changes the lock.
3. **`docs/design/orion.design.md`** — the machine token contract (mirrors `design-system/styles/*.css`; an unsuffixed colour is the Parchment value, a `-dark` colour the Obsidian value; feeds `design:lint` / `design:export:dtcg` / `design:export:tailwind`). Prose authority defers to this doc.

**Governance:**

- Single writer per edit. Edit code first, mirror here. History lives in git (`git log -- DESIGN.md`), not in this file.
- Implementation gate: UI work starts from a GitHub issue that names the surface, the governing section of this doc (or a `docs/design/reference/` doc) and the source file, and it ends with a screenshot of the running app as the verification target (check which worktree's dev server owns port 3000 first — see `AGENTS.md`).
- Mechanical gates that exist today (full inventory, CI status and how to fix each failure: [`docs/design/reference/design-gates.md`](docs/design/reference/design-gates.md)):
  - `npm run design:check` (local only) = `design:lint` (parses `docs/design/orion.design.md`) + `design:primitives-lint` (`scripts/design-primitives-lint.mjs`: raw Tailwind colours, `dark:` variants and undefined `orion-*` utilities, in `src/components/ui/**` only).
  - CI: `.github/workflows/brand-gate-check.yml` runs `scripts/brand-gate-check/scanner.mjs --blocking` on pull requests that touch `src/components/ui/**`.
  - CI (unit job): `tests/unit/design-system/css-token-sync.spec.ts` guards the 4-block token architecture (§3.3); the layer specs (`unlayered-selectors`, `css-layer-components`) and the `tests/unit/tokens/`, `fonts/` and `dark-mode/` specs not on the `vitest.config.ts` CI quarantine list also run there.
  - No token or brand gate scans UI outside `src/components/ui/`. (`tests/unit/design-system/batch-d-rounded-audit.spec.ts` only pins the removal of Tailwind `rounded-*` classes in a fixed list of component files.)
- Design truth must be repo-local, versioned, mechanically checkable. Code comments cite a section of this doc or a `docs/design/reference/` doc, never an HTML mockup.

---

## §1 Brand Identity & Philosophy

**Editorial 2026 Modernism.** Orion Agent is a local-first AI Second Brain for the user's *whole life* — its surface reads like a well-set magazine, never a developer console, agent ops panel, or SaaS dashboard. Quiet confidence over decoration. Generous whitespace over density. Typography — not borders, backgrounds, or chrome — carries hierarchy.

- **One font** (Inter), **one gold** (#D4AF37), **asymmetric radius** (structural 0, interactive 6–12px) — that asymmetry IS the shape language.
- **Tonal-first depth:** surfaces step up the neutral ladder; shadows are reserved for things that truly float.
- **AI-WITH-YOU:** every AI surface preserves a user-owned seam (accept / pick / name / edit / promote / finalize / ship). The singular test: *"What is the user's last move?"* If the answer is "none — agent does it end-to-end," it is not Orion. Enforcement authority: `docs/design/reference/ai-with-you-gate.md` (7 violations + CODE asymmetry). Ties directly to the One Gold Rule — the gold action IS the user's last move.
- **Real data always** — never lorem ipsum, never fabricated fixtures. Dummy text hides layout problems.

---

## §2 Hard Locks (dated, non-negotiable — override any archived doc)

| Lock | Rule | Date |
|---|---|---|
| Gold | Brand gold = `#D4AF37` only. Never antique/muted variants (`#C4A052`, `#E8C547` etc.) as brand gold. | 2026-04+ |
| Text on gold | Always `#1A1A1A`. Never white (white on `#D4AF37` is 2.10:1, `#1A1A1A` on `#D4AF37` is 8.28:1 — WCAG relative-luminance ratios computed from the `--orion-gold` and `--orion-fg` values in `design-system/styles/globals.css`). | standing |
| One gold per view | Max ONE gold primary action per view, tied to the user's last move. | standing |
| No serif | Cardo KILLED 2026-07-04. No Playfair. `--font-serif`/`font-serif` remain valid class names but resolve to Inter. | 2026-07-04 |
| No italics | NO italics anywhere in UI (any font). Emphasis by weight only (400/500/600/700). | 2026-04-17 |
| No mono | No monospace outside syntax-highlighted rendered code blocks (Shiki). Model names, file paths, counts = Inter + `tabular-nums`. | standing |
| No letter monograms | No letter-monogram gutters/markers anywhere. The ban is total. | standing |
| No decorative lines | No accent strips, divider hairlines, gradient rules, section-line dividers, colored `border-left` side-stripes. Containment borders (panel/card edges) stay. **Sole exemption:** markdown blockquote gold left-border. | 2026-07-04 |
| Radius | Structural 0, interactive 6–12px, pills 100px, dots 50%. Tailwind `rounded-*` is silently stripped — carve-out classes only (§6). | 2026-04-19 |
| No keyboard-shortcut hints | Keybindings may work; never show them in UI. | standing |
| Studio | Exactly 4 tabs: Agents / Skills / Hooks / Tools. Agent Teams removed — never reintroduce. | standing |
| Canvas | Chat-attached side panel, never a standalone top-level workspace. | 2026-05-27 |
| Home | Chat-first Command Center (composer hero + command grid). No cross-project boards, no widget dashboards in chat. | 2026-06-13 |
| Engine framing | Single Pi engine. Engine metadata belongs in detail views, not default chrome. All dual-engine parity gates are dead (ADR-008). | 2026-08 |

**Known drift (code breaks a lock; the lock stands):**

- **No mono:** `font-mono` ships outside Shiki in permission previews, `AddMcpDialog.tsx`, `CommandPaletteModal.tsx`, `ContentViewer.tsx`, `AppLogo.tsx`, `PairingConfirmDialog.tsx` and others. List them: `rg -n "font-mono" src/components src/app -g '!*.stories.tsx' -g '!*.spec.*' -g '!*.test.*'`. No `--font-mono` override exists, so Tailwind's default monospace stack renders.
- **No letter monograms:** first-letter tiles and initials ship in `studio/ConnectorLogo.tsx` (tier-3 "MONOGRAM" fallback), `settings/AppLogo.tsx` (letter labels on raw Tailwind colour fills), `settings/AccountSection.tsx` (initials avatar), `sidebar/SidebarProfileBar.tsx` (first-letter avatar), `settings/ModelProviderSettings.tsx`, `marketplace/MarketplaceItemCard.tsx`, `PreInstallDetail.tsx`, `PreInstallSidebar.tsx`, `InstalledRow.tsx`, `sections/OverviewSection.tsx`, `install-dialog/InstallConfirmDialog.tsx`, the contact avatars (`library/contacts/ContactDetailPage.tsx`, `ContactEditDialog.tsx`, via `contactInitials`), and the project assignee avatars (`project/_primitives/AssigneeAvatar.tsx`, `ProjectTaskCard.tsx`, `ProjectHomeView.tsx`, `SessionsTabView.tsx`).
- **No decorative lines:** `SectionLabel` in `src/components/ui/section-label.tsx` defaults `showLine = true` (label + trailing `bg-gradient-to-r` hairline), and the local `SectionLabel` in `src/components/chat/LaunchpadView.tsx` always draws it. Beyond the markdown blockquote, `.ProseMirror blockquote` (`src/app/globals.css`) and `.thinking-block` (`design-system/styles/globals.css`, no component uses the class) also carry a gold left border.
- **No keyboard-shortcut hints:** `<kbd>` hints ship in `modals/CommandPaletteModal.tsx`, `chat/permission/PermissionActions.tsx` (`+Enter`, `Esc`), `memory/ConnectionsRail.tsx` and `memory/LocalGraph.tsx` (j/k/⏎/esc legends); text hints in `onboarding/wizard/StepReady.tsx` ("Press ⌘K…"), `library/archive/ArchiveRestoreDialog.tsx` ("⌘↵ to restore") and `chat/ChatInput.tsx` ("Esc to stop" in the controls row while streaming, kept deliberately; the composer's Stop button also shows then). The `ShortcutHint` / `ShortcutHintCompact` primitives (`src/components/ui/shortcut-hint.tsx`) are exported from the `ui` barrel and have no app consumers.
- **Studio:** Studio ships 5 tabs — Agents / Skills / Resources / Hooks / Tools (`StudioTab` in `src/stores/studioStore.ts`, `TABS` in `src/components/studio/StudioTabBar.tsx`). §15 #7.
- **No serif:** the app UI renders no serif (`--font-serif` resolves to Inter in `src/app/globals.css` `@theme`). Playfair Display survives in one non-app-chrome place: the canvas HTML-artifact template falls back to it when an artifact carries no design-system font (`DEFAULT_DISPLAY_FONT` / `DEFAULT_BODY_FONT` in `src/lib/canvas/html-artifact-template.ts`). The unused `OrionLogo` primitive draws a serif "O".

---

## §3 Color System

**Which layer renders.** `<html>` always carries `data-orion-theme` (`parchment` or `obsidian`): `src/app/layout.tsx` renders it with `parchment` as the default and its pre-hydration script sets it from `localStorage`, `applyThemeToDocument` in `src/lib/themes.ts` sets it on every theme change. `src/app/globals.css` imports `design-system/styles/globals.css`, then `design-system/styles/themes.css`, then Tailwind. The theme selectors (`html[data-orion-theme="…"]`) have the same specificity as `html.dark` / `html.light` and come later, so the OKLch values in `themes.css` win for every token they define. The hex values in `design-system/styles/globals.css` are fallbacks and the home of the theme-invariant constants (gold family, agent palette, layout, radius, motion). Full trace: [`docs/design/reference/theme-cascade.md`](docs/design/reference/theme-cascade.md).

### 3.1 Gold family (brand constants — `--orion-gold`/`--orion-primary` identical in every theme)

| Token | Value | Use |
|---|---|---|
| `--orion-gold` / `--orion-primary` / `--orion-accent` | `#D4AF37` | THE gold. Primary buttons, active nav, selected items, brand dot, pins, `@mention`, the one CTA. (⚠ `themes.css` redefines `--orion-accent` to `oklch(0.76 0.14 82)` ≈ `#dda734` in both themes — §15 #6.) |
| `--orion-gold-bright` | `#e5c04e` | Primary-button hover ONLY. Not a decorative variant. |
| `--orion-gold-accessible` | `#B8972F` | Gold-as-TEXT (use wherever gold spells a word rather than fills a control). Contrast: 2.64:1 on cream `#FAF8F5`, 2.80:1 on white — below both the 4.5:1 body and the 3:1 large-text WCAG AA bars. |
| `--orion-primary-muted` | `rgba(212, 175, 55, 0.12)` | Active/selected background tint ("gold-soft"). |
| `--orion-primary-light` | `rgba(212, 175, 55, 0.05)` | Hover tint ("gold-hover"). |

Contrast figures in this section are WCAG relative-luminance ratios computed from the hex values in `design-system/styles/globals.css`; the rendered parchment background (`oklch(0.98 0.005 60)` ≈ `#fbf8f5`) gives the same ratios within 0.01. For reference: `#D4AF37` as text is 1.98:1 on cream and 9.12:1 on the obsidian background (`#0f0f0f`).

**The One Gold Rule.** Gold appears on ≤ one action per view. Its rarity IS its meaning — a second gold element halves the value of the first. Never gold on inactive borders, icons at rest (single documented affordance exception: category-card icons), or decorative fills. (The `ProjectPill` comment in `src/components/chat/LaunchpadView.tsx` cites this rule by name.)

**The Gold-as-Text Rule.** Gold filling a button = `#D4AF37` with `#1A1A1A` text. Gold *spelling a word* = `#B8972F`. Different hexes for one reason: contrast.

**Gold allowlist** (strict): primary buttons · active nav items · selected list items · brand dot · pin indicators · `@mention` highlights · the primary CTA inside a dialog. Never as decoration, non-active accents, resting icon color, or inactive-item borders/fills.

**Known drift:**

- `#B8972F` does not reach AA on cream (2.64:1), so the Gold-as-Text Rule does not deliver the contrast it exists for. §15 #9.
- The rule is not followed: `text-orion-gold` (`#D4AF37`, 1.98:1 on cream) is the common gold text class; `text-orion-gold-accessible` has three component consumers (`sidebar/Sidebar.tsx`, `chat/permission/PermissionCollapsed.tsx`, `explore/ExploreView.tsx`). Compare: `rg -c "text-orion-gold\b" src/components` vs `rg -l "text-orion-gold-accessible" src/components`.
- `--orion-gold-bright` is also a link-hover colour: `.ProseMirror a:hover` (`src/app/globals.css`) and `marketplace/AgentDetailPage.tsx`; its button-hover consumers are `chat/shared/PermissionItem.tsx` and `marketplace/sections/OverviewSection.tsx`.

**Deprecated / scoped:**
- `--orion-gold-muted: #C4A052` — banned antique-gold variant; absent from `src/` and `design-system/`. Never reintroduce. (It survives in `orion-worker/src/download.ts` and `help.ts` — §15 #3.)
- `--orion-primary-hover: #C9A431` — absent. Canonical primary hover = `#e5c04e` (`--orion-gold-bright`) or opacity 0.88.
- `--color-palette-*` (12 tokens in the `src/app/globals.css` `@theme` block, including `--color-palette-gold: #C8A84E`) — intended as a scoped exception for a dark-only slash-palette surface; no component uses any of them. §15 #10.

### 3.2 Neutrals — the shipped `--orion-*` app palette

Rendered values come from `design-system/styles/themes.css`. The sRGB hexes below are converted from the OKLch source (OKLab → linear sRGB → gamma-encoded, rounded) and are approximate; the OKLch value in `themes.css` is the truth. The last column is the hex fallback in `design-system/styles/globals.css` (light `:root` / `html.light`; dark `@media (prefers-color-scheme: dark)` / `html.dark`), which renders only if no theme attribute is present.

| Token | Parchment (renders) | Obsidian (renders) | Hex fallback light / dark |
|---|---|---|---|
| `--orion-bg` / `-bg-primary` | `oklch(0.98 0.005 60)` ≈ `#fbf8f5` | `oklch(0.168 0 0)` ≈ `#0f0f0f` | `#FAF8F5` / `#121212` |
| `--orion-bg-secondary` | ≈ `#f4efeb` | ≈ `#141414` | `#F3F0EB` / `#1E1E1E` |
| `--orion-bg-tertiary` (alias `--orion-bg-2`) | ≈ `#eee6e0` | ≈ `#1a1a1a` | `#EAE6DF` / `#2A2A2A` |
| `--orion-bg-quaternary` | ≈ `#e5dcd5` | ≈ `#222222` | `#E0DCD5` / `#333333` |
| `--orion-surface` | `#ffffff` | ≈ `#181818` | `#FFFFFF` / `#1A1A1A` |
| `--orion-surface-elevated` / `-bg-elevated` | `#ffffff` | ≈ `#1e1e1e` | `#FFFFFF` / `#242424` |
| `--orion-bg-raised` | `#ffffff` | ≈ `#222222` | `#FFFFFF` / `#1E1E1E` |
| `--orion-bg-white` | `#ffffff` | ≈ `#181818` | `#FFFFFF` / `#1A1A1A` |
| `--orion-bg-muted` | ≈ `#fbf8f6` at 95% | ≈ `#141414` at 95% | `rgba(249,248,246,0.95)` / `rgba(30,30,30,0.95)` |
| `--orion-fg` | `oklch(0.15 0 0)` ≈ `#0b0b0b` | `oklch(0.926 0.005 75)` ≈ `#e8e6e3` | `#1A1A1A` / `#e8e6e3` |
| `--orion-text-primary` | ≈ `#0b0b0b` | ≈ `#e8e6e3` | `#1A1A1A` / `#FAF8F5` |
| `--orion-fg-muted` (alias `--orion-fg-2`), `--orion-fg-secondary`, `--orion-text-secondary` | ≈ `#585858` | ≈ `#a0a0a0` | `#6B6B6B` / `#9CA3AF` |
| `--orion-fg-subtle` (alias `--orion-fg-3`) | fg at 40% | fg at 40% | `rgba(26,26,26,0.4)` / `rgba(250,248,245,0.4)` |
| `--orion-fg-faint` (alias `--orion-fg-4`) | fg at 20% | fg at 20% | `rgba(26,26,26,0.2)` / `rgba(250,248,245,0.2)` |
| `--orion-text-tertiary` | ≈ `#8f8f8f` | ≈ `#636363` | `#9CA3AF` / `#6B7280` |
| `--orion-border` | ≈ `#e1dddb` | `oklch(0.98 0 0 / 0.07)` | `#E5E5E5` / `#2D2D2D` |
| `--orion-border-strong` | ≈ `#a19e9b` | `oklch(0.98 0 0 / 0.16)` | none (§15 #1) |
| `--orion-border-muted` / `-subtle` / `-faint` | fg at 15% / 10% / 5% | near-white at 15% / 10% / 5% | `rgba(26,26,26,…)` / `rgba(250,248,245,…)` |
| `--orion-user-bubble` | ≈ `#d3ccc7` | ≈ `#161312` | `#D5D0C7` / `#262524` |
| `--orion-badge-bg` | ≈ `#e6e0db` | ≈ `#292929` | `#E5E1DA` / `#3D3D3D` |
| `--orion-scrollbar` | ≈ `#c4c4c4` | ≈ `#262626` | `#CCCCCC` / `#333333` |
| `--orion-code-bg` | ≈ `#23211f` | ≈ `#121212` | `#3A3A3A` (both) |
| `--orion-code-border` | ≈ `#353230` | ≈ `#222222` | `#4A4A4A` (both) |
| `--orion-code-fg` | ≈ `#e7e4e1` | ≈ `#e1dddb` | `#E8E8E8` (both) |

Code blocks are **intentionally dark in BOTH themes**.

Dark `--orion-fg` is `#e8e6e3` — editorial off-white, never harsh pure white. Orion's cream is a *committed brand identity*, not the defaulted warm-near-white of generic AI tools — the distinction is deliberateness.

**Bare `--bg-N` / `--fg-N` names:** `--bg-0` … `--bg-3`, `--fg`, `--fg-2` … `--fg-4` are not app tokens and must not be used in `src/`. In app code use `orion-*` tokens (the `--orion-fg-2..4` / `--orion-bg-2` aliases carry the same spec names).

**Known drift:** nothing defines the bare names, yet six files under `src/` read them, mostly with no fallback, so those declarations are invalid at computed-value time (inferred from the CSS rules, not observed in the running app): `src/components/memory/ConnectionsRail.tsx`, `src/components/memory/LocalGraph.tsx`, `src/app/memory/near/MemoryNearClient.tsx`, `src/components/memory/SurroundingPopover.tsx` (hex fallbacks), `src/components/explore/ExploreGraphSvg.tsx`, `src/lib/canvas/html-artifact-template.ts` (fallback chain in generated artifact HTML). List: `rg -n "var\(--(bg-[0-9]|fg-[0-9]|fg\b)" src`. §15 #11.

### 3.3 OKLch themes (parchment + obsidian)

`design-system/styles/themes.css`, applied via `html[data-orion-theme="parchment|obsidian"]` (always present — see the top of §3). Two curated themes. Each block sets 37 `--orion-*` tokens in `oklch()` (count: `rg -c "^\s+--orion-" design-system/styles/themes.css` counts both blocks together) plus the shadcn bridge variables; `--orion-gold`, `--orion-primary`, radius and animation tokens are brand constants and NOT redefined per theme. Signatures:

- **Parchment** (light): warm cream, hue family 60. `--orion-bg: oklch(0.98 0.005 60)` (≈ `#fbf8f5`).
- **Obsidian** (dark): deep near-black. `--orion-bg: oklch(0.168 0 0)` (≈ `#0f0f0f`), surfaces LIFTED above bg (`--orion-surface: oklch(0.209 0 0)` ≈ `#181818`), fg `oklch(0.926 0.005 75)` (≈ `#e8e6e3`), borders as translucent hairlines (`oklch(0.98 0 0 / 0.07)`), never solid boxy grays.

`themes.css` is the ONLY home of `--orion-border-strong` (parchment `oklch(0.7 0.005 60)`, obsidian `oklch(0.98 0 0 / 0.16)`) — see §15 #1.

**4-block fallback architecture** (`design-system/styles/globals.css`): Block 1 `:root` (light base) → Block 2 `@media (prefers-color-scheme: dark)` → Block 3 `html.dark` (identical copy of 2) → Block 4 `html.light` (complete mirror of 1, defeats OS-dark fallthrough). Duplication is architecturally REQUIRED. Sync guard: `tests/unit/design-system/css-token-sync.spec.ts`.

### 3.4 Status colors

| Token | Parchment (renders) | Obsidian (renders) | Hex fallback |
|---|---|---|---|
| `--orion-success` | `oklch(0.55 0.16 165)` ≈ `#008d59` | `oklch(0.65 0.18 160)` ≈ `#00af67` | `#6ecf8e` |
| `--orion-error` | `oklch(0.42 0.14 22)` ≈ `#892028` | `oklch(0.6 0.2 25)` ≈ `#de3b3d` | `#cf6b6b` |
| `--orion-warning` | `oklch(0.65 0.16 65)` ≈ `#d07600` | `oklch(0.8 0.16 85)` ≈ `#edb417` | `#d4a574` |
| `--orion-info` / `--orion-blue` | `oklch(0.62 0.18 260)` ≈ `#3f82f0` | `oklch(0.7 0.15 260)` ≈ `#659dfb` | `#5ba3cf` |

The two themes use different status colours; the hex fallbacks (same in light and dark blocks) render only without a theme attribute. **Pattern:** background = the hue at 15–20% alpha (`bg-orion-success/20`), text/dot = the hue at 100%. Pills/status badges are intentionally NOT further tokenized — the alpha-bg + full-text pattern lives in code (`STATUS_STYLES` idiom, `orion-component-standards.md` Rule 2). Status dots appear only where there is real status — never decorative.

### 3.5 Agent identity palette (theme-invariant)

`--orion-agent-identity` = `#8b7ec8` (purple) — the subagent identity dot. **Purple, never gold:** gold is the app, purple is a delegated helper. Full set: purple `#8b7ec8` · red `#cf6b6b` · teal `#6ec8c0` · orange `#d4a574` · green `#6ecf8e` · blue `#5ba3cf` · yellow `#d4c574` · cyan `#6ec8d4` · magenta `#c87ec0`. Defined in the `design-system/styles/globals.css` `:root` block (mirrored with the same values in the `html.light` block), absent from the dark blocks and from `themes.css`, so no theme overrides them (identity, not theme); grounded in agent `config.yaml color:` fields; resolved via `resolveAgentColor()` (`src/components/chat/ActivityStreamV3/utils/agent-display.ts`).

### 3.6 Banned drift values

Never write these hexes (confirmed drift from retired docs): `#E8C547` `#F0D060` `#C4A052`-as-brand-gold `#af4b4b` `#4a9a4f` `#85c88a` `#3b7daf` `#6b5ea8` `#c87a4c`. Always 6-char hex in specs. **Never raw Tailwind color classes** (`text-gray-500`, `bg-red-400`, `text-white` on gold…) and **never `dark:` variants** — `orion-*` tokens auto-adapt; Tailwind v4 silently no-ops unknown classes. Full mapping table: `docs/design/reference/orion-design-tokens.md`.

---

## §4 Typography

**Inter only.** Loaded via `next/font/google` (`--font-inter`, `src/app/layout.tsx`) as a variable font with no weight subset; the UI uses weights 400/500/600/700. `--font-serif` and `--orion-font-serif` exist for compat but resolve to the Inter stack. Emphasis by weight, never slant. **The No-Slant Rule:** no italics, ever. **The No-Mono Rule:** monospace only inside rendered code blocks (Shiki; `--orion-code-*` tokens; see `docs/design/reference/markdown-rendering.md`).

### Scale (from `src/app/globals.css` `@theme` — exact px)

**Core UI tiers:**

| Utility | Size / line-height |
|---|---|
| `text-2xs` | 9px / 1.4 |
| `text-xs` | 10px / 1.4 |
| `text-orion-2xs` | 10px / 14px |
| `text-orion-xs` | 11px / 16px |
| `text-orion-sm` | 12px / 16px |
| `text-orion-base` | 13px / 20px |
| `text-orion-md` | 14px / 20px |
| `text-display` | 32px / 1.1 |

**Editorial page tiers:** `text-page-h1` 36px/1.08/−0.015em (page hero) · `text-stat-figure` 20px/1/−0.01em · `text-orion-base-lg` 13.5px/1.55 · `text-subnav-tab` 12.5px/1.4 · `text-orion-xs-lg` 11.5px/1.4 · `text-orion-2xs-lg` 10.5px/1.4 · `text-orion-kicker` 9.5px/1.2/0.16em (uppercase kicker) · `text-micro` 8.5px/1.2 · `text-pro-badge` 8px/1.2/0.04em. Half-pixel sizes are **intentional micro-rhythm**, not drift.

**Canvas widget tiers:** `canvas-h1` 48px/1.05 · `canvas-h2` 28px/1.15 · `canvas-h3` 18px/1.3 · `canvas-body` 15px/1.7 · `canvas-overline` 11px/1.4/0.08em · `canvas-caption` 10px/1.4/0.3em · `canvas-small` 9px/1.4/0.15em.

**Base heading defaults** (`@layer base`, overridable by any utility): h1 96px/0.9 · h2 72px/0.95 · h3 48px · h4 36px · h5 24px · h6 20px — all weight 500, Inter.

### Rules

- **Labels:** 10px Inter 600, UPPERCASE, letter-spacing ≥0.1em (`--tracking-widest` 0.1em; `--tracking-luxury` 0.15em; `--orion-tracking-editorial` 0.25em; `--orion-tracking-ultra` 0.4em; `small-caps` utility = all-small-caps + 0.15em).
- `font-variant-numeric: tabular-nums` on every count, stat, price, and timestamp.
- Max **3 font sizes per component** (card, row, pill).
- Body: 14px in detail panes, 13px in lists; reading measure capped ~65–75ch. `.project-page-root` scopes a 13px base + tabular-nums to the project page only.

---

## §5 Spacing & Layout

### Grid & padding

4px base unit: `--space-1..16` = 4 / 8 / 12 / 16 / 24 / 32 / 48 / 64px (soft 8px rhythm on top).

| Context | Value |
|---|---|
| Page padding (detail pane) | 40–48px — **never below 32px** |
| Dialog padding | 24px (`p-6` on `DialogContent`, `src/components/ui/dialog.tsx`) |
| Card padding | 14–20px (small 14, large detail 20) |
| Section margin | 32–40px |
| Inter-card gap | 10–12px |
| Touch target | ≥36px height, prefer 44px for primary actions |

### Canonical layout grids

Shipped grids (inline `gridTemplateColumns`, per the Turbopack arbitrary-class gotcha):

| Pattern | Columns | Where |
|---|---|---|
| **A. List + detail** | `280px 1fr` | Every Studio tab (`AgentsTab`, `SkillsTab`, `ResourcesTab`, `HooksTab`, `ToolsTab`) and Library (`LibraryColumn`). |
| **B. Tree + editor** (inside a Studio detail pane) | `200px 1fr` (`AgentWorkspace`) or `220px 1fr` (`SkillWorkspace`, `ToolWorkspace`) | File tree beside the editor. |
| **C. Settings** | 240px nav (`SettingsNav`, `w-[240px]`) + content | `/settings` route. |
| **D. Centered dialog** | `max-w-lg` (512px) by default; callers override with `max-w-sm`, `max-w-md`, `max-w-[480px]`, `max-w-[520px]` | `DialogContent`: `p-6`, `border-orion-border`, `bg-orion-surface`, `shadow-lg`; overlay `bg-black/80` + `backdrop-blur-xs` (4px). |
| **Home command grid** | `minmax(0, 1fr) 312px` (one column when narrow) | `LaunchpadView`. |

**Never a 4th column** — use tabs, disclosures, or the right rail.

### App shell widths (from `@theme` — exact px)

| Token | Value | Consumer |
|---|---|---|
| Sidebar (`--width-sidebar`, `--orion-sidebar-width`) | **240px** | Default and minimum. The desktop sidebar is user-resizable from 240 to 380px (`SIDEBAR_WIDTH_DEFAULT` / `_MIN` / `_MAX` in `src/stores/layoutStore.ts`, inline width in `Sidebar.tsx`); `w-sidebar` applies in overlay mode. |
| Sidebar icon-only (laptop bp) | 48px | `w-sidebar-icon-only` in `Sidebar.tsx` |
| Sidebar collapsed | 72px | no consumer |
| Rail | 64px (hover 80px) | no consumer |
| Chat column | 480px (min 400px) | no consumer — with the canvas open, chat and canvas are resizable `Panel`s at 50/50 by default (`AppShell.tsx`) |
| Canvas panel | 480px | `w-canvas` in `CanvasColumn.tsx` (non-resizable layout) |
| Context rail | 320px | The chat rail (`ContextSidebar`) is user-resizable from 280 to 520px, default 320 (`RAIL_MIN_WIDTH` / `RAIL_MAX_WIDTH` / `RAIL_DEFAULT_WIDTH` in `src/stores/railUiStore.ts`); `w-context` (fixed 320px) applies only in `ProjectContextSidebar.tsx` |
| Content max-width | 850px (wide 1200px) | no consumer |
| Header | 80px (compact 70px) | `h-header` in `ChatHeader.tsx`; compact has no consumer |
| Scrollbar | 4px | |
| Grid pattern | 40px cells | |
| Breakpoints | desktop ≥1280 / laptop 1024–1279 / tablet ≤1023 | Media queries in `useBreakpoint()` (`src/hooks/useMediaQuery.ts`); the `--orion-breakpoint-*` variables are not read. The Tauri window minimum width is 1024px (`src-tauri/tauri.conf.json`), so the tablet layout does not occur in the desktop app. |

Full layout contract (collapse, resize, overlays, z-index, scroll containers): [`docs/design/reference/app-shell-layout.md`](docs/design/reference/app-shell-layout.md).

---

## §6 Radius

**Intent:** structural 0 (sharp = editorial seriousness), interactive 6–12px (6 default, 8 card, 12 hero), tight chrome 2–5px, pills 100px, dots 50%, spinners only at 9999px. Asymmetry IS the language — collapsing to one radius reads soft and toy-like.

**Mechanism (shipped):** a global `* { border-radius: 0 !important }` reset in `design-system/styles/globals.css`, plus named carve-outs that win on specificity:

| Class | Renders | Use |
|---|---|---|
| `rounded-dot` | 50% | Status/identity dots — circles |
| `rounded-pill` | 100px | Tags, chips, count pills |
| `rounded-card` | 8px | Cards, panels, elevated surfaces |
| `rounded-2` … `rounded-6` | 2–6px | kbd/chips (2–3), composer shell (4), nav items (5), buttons/menus (6) |
| `rounded-10`, `rounded-12` | 10/12px | Popovers, hero CTAs |
| `rounded-userbubble` | `12px 12px 2px 12px` | User chat bubble asymmetric signature |
| `sharp` / `round` utilities | 0 / 9999px | Explicit overrides |

Auto-rounded without classes: ARIA overlays `[role="listbox"|"menu"|"tooltip"]` → 8px; `.animate-spin` and `.timeline-dot` → 9999px; `[data-pptx-slide]` subtree reverts radius for library-generated shapes.

**GOTCHA (hard):** Tailwind's own `rounded-*` utilities (`rounded-full`, `rounded-lg`, `rounded-[6px]`…) are **silently stripped** — they render as squares with no warning. NEVER use them; always the carve-out classes. Verify dots/pills in the live app. Enforcement copy: `orion-component-standards.md` Rule 4.

**Banned drift radii** (never re-tokenize): 1, 7, 9, 14, 16, 20, 32, 36, 42, 44px.

---

## §7 Elevation & Borders

**The Tonal-First Rule.** Reach for a lighter surface step before a shadow. Depth ladder: page (`bg`, flat) → panels (`bg-secondary`) → cards/dialogs (`surface`, lifted a shade + hairline border) → hover/active fills (`bg-tertiary`). Cards are borderless at rest and reveal a subtle border on hover. Shadows exist only for genuinely floating layers (modals, popovers, menus).

**Shipped shadow tokens** (`@theme` + design-system):

| Token | Value |
|---|---|
| `--orion-shadow-sm` | `0 1px 2px 0 rgba(0,0,0,0.05)` |
| `--orion-shadow` | `0 1px 3px 0 rgba(0,0,0,0.1)` |
| `--orion-shadow-md` | `0 4px 6px -1px rgba(0,0,0,0.1)` |
| `--shadow-luxury` | `0 10px 30px -10px rgba(0,0,0,0.05)` |
| `--shadow-card` | `0 4px 20px -4px rgba(0,0,0,0.08)` |
| `--shadow-focus-gold` | `0 0 0 2px rgba(212,175,55,0.2)` |
| `--shadow-gold-hover` | `0 4px 12px rgba(212,175,55,0.15)` |

**Dark-surface popover shadow** (not tokenized): `POPOVER_SHADOW` in `src/components/chat/ComposerMenu.tsx` = `0 10px 38px rgba(0,0,0,0.55), 0 1px 3px rgba(0,0,0,0.4), 0 0 0 1px rgba(255,255,255,0.04)`, used by the composer menus. Other popovers (`memory/SurroundingPopover.tsx`, `explore/ExploreGraphSvg.tsx`) inline their own shadows.

**Borders:** containment borders (panel edges, card hover reveals, input outlines) are always allowed. **Decorative lines never** — no accent strips, no label+flex-line section dividers, no gradient hairlines, no colored left-border stripes on rows. Sole exemption: the markdown **blockquote gold left-border** (`docs/design/reference/markdown-rendering.md`). The other gold left borders that ship (`.ProseMirror blockquote`, the unused `.thinking-block`) are listed under §2 Known drift.

---

## §8 Motion

**Duration tokens** (CSS ms; JS mirror in seconds):

| Token | Value | Use |
|---|---|---|
| `--duration-state` | 100ms | micro state changes, toggles |
| `--duration-exit` | 150ms | exits/dismissals |
| `--duration-entrance` | 200ms | entrances/reveals (also the 200ms theme crossfade) |
| `--duration-canvas` | 300ms | canvas/panel-scale transitions |
| `--duration-pulse` / `--duration-spinner` | 1500ms / 1000ms | ambient loops |
| Extended ladder (`@theme`) | 400 / 500 / 600 / 700 / 1000 / 1200 / 2000ms | long editorial reveals only |
| Legacy `--orion-duration-*` | fast 150 / normal 300 / medium 500 / slow 700 / slowest 1200ms | back-compat |

**Easing:**

| Name | Curve | Notes |
|---|---|---|
| `luxury` (`--easing-luxury`) | `cubic-bezier(0.4, 0, 0.2, 1)` | primary editorial ease |
| `orion` (`--orion-easing`) | `cubic-bezier(0.25, 0.46, 0.45, 0.94)` | legacy smooth |
| smooth (`--orion-easing-smooth`) | `cubic-bezier(0.25, 0.1, 0.25, 1)` | legacy |
| `elegant` (`--orion-easing-elegant`) | `cubic-bezier(0.19, 1, 0.22, 1)` | elegant decel |
| `launchpad` (named token JS-only; same curve appears as unnamed CSS literals in `animate-slide-in`/`slide-up`) | `cubic-bezier(0.16, 1, 0.3, 1)` | editorial expo-out, launchpad entrances |

**Rules:** 100–300ms range on primary surfaces. No bounce, overshoot, or spring wobble — considered, not playful. `transform`/`opacity` only (GPU). Hover never changes size. Gold scarcity applies to motion: animate the user's last move, not decoration. Interaction micro-transitions: 0.12–0.15s.

**Reduced motion:** the CSS reset in `design-system/styles/globals.css` (`@media (prefers-reduced-motion: reduce)`: `transition: none` plus 0.01ms animation and transition durations) shortens only CSS animations and transitions — every `motion/react` surface MUST gate with `useReducedMotion()`.

**JS contract:** `src/lib/motion/tokens.ts` (`DURATION` in **seconds**, `EASE` tuples, `ms()` converter). Single library: `motion` v12 via `motion/react` — never `framer-motion`, no second animation library. Full mechanics: `docs/design/reference/motion-conventions.md`.

---

## §9 Iconography

**Lucide only**, stroke-based, `currentColor`. Components import icons straight from `lucide-react` (`rg -l "from ['\"]lucide-react['\"]" src -g '!*.stories.tsx' -g '!*.spec.*'`). The `<Icon>` wrapper (`src/components/ui/icon.tsx`) applies stroke 1.5 and named sizes — `default` 14 (prefer for new code) / `xs` 12 / `sm` 16 / `md` 20 / `lg` 24, prop default `md` — and is used by `chat/CopyButton.tsx` and `layout/HamburgerMenu.tsx`. Stroke 1.5 is the Orion icon weight; a direct import gets Lucide's own default stroke unless it passes `strokeWidth={1.5}`. Icons sit at opacity 0.75 at rest and 1.0 on active/hover.

Third-party brand logos render through Iconify (`@iconify/react/offline` with `@iconify-icons/simple-icons`): `studio/ConnectorLogo.tsx` and `settings/AppLogo.tsx` import it directly. `src/components/ui/IconifyIcon.tsx` wraps the by-string-id renderer (`@iconify/react`, not the offline build) for the activity stream: it takes ids such as `logos:slack-icon`, and the app registers no icon data for them. `context/TodoPanel.tsx`, `context/WorkflowProgress.tsx` and `chat/ActivityStreamV3/QuestionItemV3.tsx` also render `lucide:*` string ids through `@iconify/react` directly (Known drift below). Never emojis as UI, never another icon library.

Mechanics (wrappers, brand-logo resolvers, adding an icon): [`docs/design/reference/icons.md`](docs/design/reference/icons.md).

**Known drift:**

- Iconify also renders plain Lucide glyphs (`lucide:check`, `lucide:loader-2`, `lucide:help-circle`, `lucide:clock` and others) in `context/WorkflowProgress.tsx`, `context/TodoPanel.tsx`, `chat/ActivityStreamV3/QuestionItemV3.tsx`, and in `ToolItemV3.tsx` through the `lucide:*` ids in `chat/ActivityStreamV3/utils/toolLogos.ts`. List: `rg -n "lucide:" src/components`.
- No shared resting opacity: the `<Icon>` wrapper applies none, and `SidebarNavItem.tsx` sets nav icons to `opacity-90`.

### Canonical semantic icon map

Navigation icons as shipped (`ICON_MAP` in `src/components/sidebar/SidebarNavItem.tsx`):

| Nav item | Lucide |
|---|---|
| Library | `Book` |
| Explore | `Network` |
| Studio | `Wand2` |
| Automations | `Zap` |
| Marketplace | `Store` |
| Gallery (nav item hidden) | `Image` |

Semantic icons for content and actions:

| Context | Lucide | Context | Lucide |
|---|---|---|---|
| New item | `Plus` | Pin (pinned) | `Pin` |
| Search | `Search` | Bookmark | `Bookmark` |
| Expand/collapse | `ChevronRight` | Link/backlink | `Link` |
| Folder | `Folder` | Edit | `Pencil` |
| File (generic) | `File` | Play/run | `Play` |
| File (document) | `FileText` | More menu | `MoreHorizontal` |
| Code/HTML file | `Code` | External link | `ExternalLink` |
| Image | `Image` | Back | `ArrowLeft` |
| Clock/logs/time | `Clock` | Attach | text label "Attach" in the composer (the Paperclip glyph is hidden) |
| Contacts/people | `Users` | Send | text return glyph `⏎` in the composer, not an icon |
| Agent | `Bot` | Skill | `Sparkles` |
| Hook/trigger | `Zap` | Model/compute | `Cpu` |

**Rule:** new features extend this map **here** before shipping. No letter prefixes as icon substitutes.

---

## §10 Components

`src/components/ui/index.ts` is the primitive export list (every primitive except `chart`). Long-form rules: `docs/design/reference/orion-component-standards.md`.

### Buttons (`src/components/ui/button.tsx` — enforcement: `orion-component-standards.md` Rule 1)

Shipped values (code wins — `button.tsx` documents these as deliberately locked, "D4 locked"):

| Variant | Spec (shipped) |
|---|---|
| **Primary** (`default`) | Gold `#D4AF37` bg + `#1A1A1A` text, sharp corners (no radius class — global 0 reset applies), `px-4 py-2` (16px×8px), 12.5px Inter 500. Hover: `bg-orion-gold/90` — never scale. |
| **Secondary** | Transparent fill, 1px gold border + gold text (⚠ collides with gold-scarcity next to a primary — §15 #4). |
| **Tertiary** | `fg` text with underline → gold on hover. |
| **Destructive** | Red (`--orion-error`) text. |
| Sizes | default 36px, sm 32px, lg 40px, icon 28×28px. |
| Disabled | `disabled:opacity-50` + `pointer-events-none`. |

The composer **send affordance is never a solid gold square** as the sole submit — it is a subtle bordered control (see Composer).

### Pills / badges / status

Pills: `rounded-pill` (100px), `bg-tertiary`/badge-bg fill, 10–11px Inter, `fg-muted`; active = gold-soft bg + gold text. Status: `STATUS_STYLES` pattern — bg = token/20, text + dot = full strength (`rounded-dot`). Toggle switch (`src/components/ui/toggle-switch.tsx`): 36×20px track (`rounded-pill` — 100px clamps to a rendered 10px on the 20px track), 16px thumb (`bg-white` — a standing raw-color exception, §15 #5), gold when on, 200ms transform.

### Tabs

**2px gold underline on the active tab — never pill-fill** (pill-fill tabs read SaaS, rejected: "editorial, not SaaS"). Studio tab strip = the 4 locked tabs.

**Known drift:** the Studio strip (`StudioTabBar.tsx`) uses a 1px `border-b` underline and carries 5 tabs (§2). The canvas file tab bar (`canvas/CanvasTabBar.tsx`) marks the active tab with a tonal fill (`rounded-6 bg-orion-bg-tertiary`), no underline. The 2px gold underline ships in `terminal/TerminalTabBar.tsx`, `canvas/CanvasPanelHeader.tsx` (Preview/Code toggle) and `library/archive/ArchiveCategoryDetail.tsx`.

### Cards & rows

Entity/folder/category cards: `surface` bg, 14–20px padding, `rounded-card` (8px) when interactive / sharp when structural, tonal lift + hairline; hover reveals subtle border (`fg-faint`). Names 13–16px Inter 500; descriptions 11–12px Inter `fg-subtle` (no italics); meta 11px with `tabular-nums`. List/conversation rows: 10px×12px padding, `rounded-5/6`, hover `bg-tertiary` or pattern B below; active = gold-soft + gold text. Stats row: label 10px 600 uppercase 0.1em `fg-faint` + value 14px Inter 500 (model names in Inter pills, NOT mono).

### Composer

`src/components/chat/ChatInput.tsx`, reused by the home launchpad (max width 640px) and the docked chat input.

- **Input row:** the input shell (`bg-orion-surface`, 1px `border-orion-border`, sharp, gold border + 2px gold glow on `focus-within`) holds the agent-prefix pill (`AgentPrefixPill`: gold dot + agent name) the TipTap editor (`ChatInputEditor`) and a faint "+" attach button. Staged-context rows sit above; the user owns the send.
- **Send:** a 28px square outside the shell — `bg-orion-bg-tertiary` with a neutral border when empty; gold `⏎` glyph and `gold/40` border once there is content. While streaming it becomes a stop button that turns red on hover.
- **Controls row:** Attach (text) · Model · Effort · Mode · Project, separated by middots; the context gauge sits on the right, plus "Esc to stop" while streaming.

**Known drift:** the intended shell is `bg-secondary` with a `rounded-4` corner (§15 #8).

Full contract: [`docs/design/reference/chat-stream-and-composer.md`](docs/design/reference/chat-stream-and-composer.md).

### Canonical hover patterns

```
A  Ghost icon:      text-orion-fg-muted hover:text-orion-fg transition-colors
B  Row/surface:     hover:bg-orion-gold/[0.04] transition-colors duration-100
C  Gold emphasis:   hover:bg-orion-gold/20 hover:text-orion-gold
D  Faint ghost:     text-orion-fg-subtle hover:text-orion-fg-muted transition-colors
```

Pattern B is the common row hover (`rg -l -F "hover:bg-orion-gold/[0.04]" src/components`). List and conversation rows may also use the tonal `hover:bg-orion-bg-tertiary` (§10 Cards & rows; `rg -l "hover:bg-orion-bg-tertiary" src/components`). The `@utility` classes `attn-hover` and `item-hover` (`src/app/globals.css`) have no component users.

**Known drift:** other hover tints ship — `hover:bg-orion-gold/[0.06]`, `/5`, `/10`, `/20`, `hover:bg-orion-bg-secondary` and `surface` fills, `hover:bg-white/[0.04]` (composer "Manage models…" row). §15 #12.

Hover changes **color or background, never size**. Long-form references: `docs/design/reference/orion-component-standards.md` + `orion-design-tokens.md`.

### Chat stream geometry

Message column `max-w-4xl` (896px) centered with `space-y-6` (24px) between messages (`MessageArea.tsx`; `ChatColumn.tsx` also uses `space-y-6`). User bubble `rounded-userbubble` (12/12/2/12, `UserMessage.tsx`). Thinking (`ActivityStreamV3/ThinkingItemV3.tsx`) is a collapsed one-line "Thinking" row shaped like a tool row (chevron right, click to expand, gold label + gold beam while streaming) — no box, no badge. Assistant prose renders only once a text item is finalized (`segmentActivityStream` in `ActivityStreamV3/utils/segmentStream.ts` drops partial text), so the streaming signals are the tool-name shimmer (`text-shimmer` on running tool rows) and the gold 1ch blink beam (`blink-cursor` keyframe) on streaming Thinking rows and running Skill rows. The partial-text cursor branch in `AgentMessage.tsx` never renders. Long-form: [`docs/design/reference/chat-stream-and-composer.md`](docs/design/reference/chat-stream-and-composer.md).

---

## §11 Interaction & Accessibility

- **Focus:** `*:focus-visible { outline: 2px solid var(--orion-gold); outline-offset: 2px }` (`design-system/styles/globals.css`), **focus-visible only** (`*:focus { outline: none }`, no ring on mouse click). Utilities: `focus-ring-orion` / `focus-ring-orion-error` (`src/app/globals.css`). Instant (no animation).
- **Disabled:** 50% opacity (Button primitive) + `pointer-events: none`. **Cursor:** `pointer` on every clickable element.
- **Transitions:** 0.12–0.15s ease for hover/focus micro-interactions; theme crossfade 200ms.
- **Contrast:** WCAG AA — ≥4.5:1 body, ≥3:1 large. `#D4AF37` fails as text on cream (1.98:1); `#B8972F` is the prescribed text gold but also fails (2.64:1, §3.1, §15 #9). Text on gold = `#1A1A1A`, always.
- **Selection:** `::selection` = `--orion-primary` background with `#1A1A1A` ink; selection inside the TipTap editor (`.ProseMirror *::selection`) uses `--orion-primary-muted`.
- **Reduced motion:** honored globally in CSS; mandatory `useReducedMotion()` gate for JS motion (§8).
- Loading: skeleton or spinner (spinners are where 9999px radius survives).

---

## §12 Pages & Surfaces

### Scope map (moving an entity between sections changes its meaning)

The sidebar nav (`src/components/sidebar/Sidebar.tsx`) shows, in order: Library, Explore, Studio, Automations, Marketplace. Each sets a `ViewMode` (`src/stores/layoutStore.ts`); `ActiveView` in `src/components/layout/AppShell.tsx` renders it. Read those two files rather than trusting this table when they disagree.

| Surface | Contains | Notes |
|---|---|---|
| **Command Center (home)** | Chat-first home (`viewMode` `chat`, no session) | `LaunchpadView.tsx`: greeting + composer hero; command grid (`minmax(0, 1fr) 312px` — "Needs you today" + "In progress" left; "Active projects" + "Automations" right); four starters (`LaunchpadStarters.tsx`) for a user with no data. **Every item is one click into a SCOPED chat** — a row click stages context, the user owns the send. NO cross-project boards, no hero stat line, no dashboard idiom. Long-form: `docs/design/reference/new-chat-launchpad.md`. |
| **Library** | Content Orion knows (nouns) | `viewMode` `resources`, `LibraryColumn.tsx`: Resources cabinet — Pinned + Resources tree + Contacts + Media + Archive; file click → in-pane preview. |
| **Explore** | The memory graph | `viewMode` `explore`, `ExploreView.tsx` with the `ConnectionsRail` detail rail. |
| **Studio** | Capabilities Orion uses (verbs) | `viewMode` `studio`, `StudioColumn.tsx`. Exactly 4 tabs: Agents / Skills / Hooks / Tools (§2 lock; 5 ship — §15 #7). Create is skill-driven (the New agent / New skill buttons open a chat with `/create-agent` or `/skill-creator`, `STUDIO_SKILLS` in `src/lib/studio/studioActions.ts`); edit is inline in the workspace for vault agents and skills, and a built-in becomes editable through the duplicate-to-vault button (`AgentWorkspace.tsx`, `SkillWorkspace.tsx`). Lists are clean list + inline tree workspace — not card grids. |
| **Automations** | Scheduled and triggered work | `viewMode` `automations`, `AutomationsColumn.tsx`: cron jobs, event handlers, recurring runs. |
| **Marketplace** | Plugins to install | `viewMode` `marketplace`, `MarketplaceColumn.tsx`: browse / installed / detail. |
| **Gallery** | Saved canvas artifacts | `viewMode` `gallery`, `CanvasGallery.tsx`. Hidden: no nav item, and nothing in the app sets `gallery` except `closeApp` in `src/stores/galleryStore.ts`, which runs from `CanvasAppView` — itself opened only from a Gallery card. The surface is unreachable from the UI. |
| **Projects** | Scoped work streams | `ProjectDashboard.tsx` (opened from the sidebar Projects section). Vocabulary: "task" not "issue"; `T-{seq}` IDs; board / list / calendar views inside a project only. |
| **Archive** | Cold storage | Inside Library (`library/archive/`). Exactly 4 categories (`ARCHIVE_CATEGORIES` in `src/types/archive.ts`: project, area, resource, session — Tasks is not a 5th). Auto-archive defaults to Suggest-not-Auto (AI-WITH-YOU). |
| **Settings** | Account, models, connections, appearance | The `/settings` route (`src/app/settings/page.tsx`, `SettingsNav.tsx`). |

### Surface rules

- **Canvas** is a chat-attached side panel (`CanvasColumn` / `CanvasPanel`) opened from chat chrome — never a standalone top-level workspace.
- **New-chat blank slate** = the chat-first Command Center (greeting + centered composer hero + command grid, or four starters for a brand-new user), never a bottom-dock. Input docks to bottom only after the first message. No visible `/slash` syntax in pills, no colored reason chips.
- **One gold CTA per view**, tied to the user's last move; the AI-WITH-YOU seam is mandatory on every AI output surface (gate rule file governs; reviewers reject on any of its 7 violations).
- Engine/model metadata belongs in detail views (e.g. session summary `Model · name`), not default chrome. Cost: the context gauge tooltip shows "Turn cost" (`ContextUsageBar.tsx`); the per-turn completion stats row (`CompletionStatsV3`) renders only with the dev flag `FEATURES.DEV_SHOW_COMPLETION_STATS` (`src/lib/feature-flags.ts`, default off).

---

## §13 Anti-Patterns & Named Failures

**The consolidated don't-list:**

1. Raw Tailwind colors (`text-gray-500`, `bg-red-400`) — silently wrong under v4; tokens only.
2. `dark:` variants — tokens auto-adapt; `dark:` fights the system.
3. White text on gold (fails AA) — `#1A1A1A` always.
4. Explainer cards / banner bars narrating the UI ("What lives here") — docs content, not product.
5. Colored badges/stickers on list items — status via typography and position.
6. Letter monograms anywhere (gutters, rows, avatars-as-letters).
7. Decorative lines: section-line dividers, accent strips, gradient rules, colored left-border stripes on tool rows (blockquote gold border is the sole exemption).
8. `transform: scale` on hover — layout shift; use color/shadow.
9. Gradient text (`background-clip: text`) and the ✲ ornament (killed for reading "cheap and awkward").
10. Dev-console / agent-ops / admin-dashboard feel — Orion is the command center of the user's *life*, not their codebase; no SaaS analytics grids, no cross-project kanban-as-home.
11. Playful-consumer-chatbot feel — no mascots, no emoji-as-UI, no gamification.
12. Pill-fill tabs — active tab = 2px gold underline.
13. Gold-square-only send button — the send affordance is a subtle control, not a gold slab.
14. More than one gold CTA per view.
15. Keyboard-shortcut hints in UI.
16. Widget dashboards in chat — widgets are explicit-ask only.
17. Rounded structural containers (sidebars, panels, page shells stay sharp).
18. Emojis as icons; mixed icon libraries.
19. Generic placeholder content in UI or design work (lorem ipsum, "Sample item 1").
20. Gold as decoration — stars on every pinned row, borders on inactive items, resting icon tint.

**Known drift:** item 8 — `project/ProjectFilesView.tsx` scales media thumbnails on hover (`group-hover:scale-[1.03]` inside a clipped frame) and the video play badge (`group-hover:scale-110`).

**Named failures (the WHY, condensed):**

- **The gaudy Library tree:** letter icons + colored badges + gold stars + green dots on every row = an admin panel. Gold scarcity and the monogram ban exist because of it.
- **The documentation page:** a top banner + explainer cards + cramped 24px padding made a product page read like docs. The ≥32px padding floor and the no-explainer rule come from it.
- **Skills in Library:** capabilities mixed into content broke the mental model. The scope map (§12) is the fix: nouns in Library, verbs in Studio.

---

## §14 Where the Code Lives

| Artifact | Role |
|---|---|
| `design-system/styles/globals.css` | **Canonical constant VALUES** (gold family, agent palette, spacing, layout, radius, motion) and the hex fallbacks. 4-block fallback architecture; global radius reset + carve-outs; focus rings; keyframes. Sync guard: `tests/unit/design-system/css-token-sync.spec.ts`. |
| `design-system/styles/themes.css` | OKLch parchment/obsidian themes — the colour values that render; only home of `--orion-border-strong`. |
| `src/app/globals.css` | Tailwind v4 `@theme` utility vocabulary: type scale, layout widths, shadows, durations, palette tokens, `@utility` blocks, prose overrides. |
| `src/lib/motion/tokens.ts` | JS motion contract (DURATION in seconds, EASE tuples; the `launchpad` NAME exists only here — the curve itself also ships as CSS literals). |
| `docs/design/orion.design.md` | Machine token contract — parsed by `design:lint` / `design:export:dtcg` / `design:export:tailwind` / `scripts/design-md-to-tailwind-v4.mjs`. Patch in place; never move/rename. |
| `docs/design/reference/*` | Long-form UI references, each stamped with its last-verified date: `orion-design-tokens`, `orion-component-standards`, `motion-conventions`, `markdown-rendering`, `canvas-widget-rendering`, `tailwind-v4-conventions`, `ai-with-you-gate`, `new-chat-launchpad`, `theme-cascade`, `design-gates`, `app-shell-layout`, `chat-stream-and-composer`, `icons`. |
| `src/components/ui/` | Shipped primitives; `index.ts` is the export list. Check here before inlining a pattern; add missing primitives BEFORE using them in a feature. |

### UI surface map

One row per directory under `src/components/` (`ls src/components`). Reference docs live under `docs/design/reference/`.

| Directory · entry component | DESIGN.md section | Reference doc |
|---|---|---|
| `auth/` · `AuthProvider`, `SignInScreen`, `LegalConsentScreen`, `VaultMigrationScreen` | §1, §3 | — |
| `automations/` · `AutomationsColumn` | §12 | — |
| `canvas/` · `CanvasColumn`, `CanvasPanel` | §2 Canvas, §12 | `canvas-widget-rendering` |
| `canvas-app/` · `CanvasAppView` | §12 Gallery | `canvas-widget-rendering` |
| `chat/` · `ChatColumn`, `ChatInput`, `LaunchpadView` | §10 Composer, §10 Chat stream geometry, §12 | `new-chat-launchpad`, `chat-stream-and-composer`, `markdown-rendering`, `ai-with-you-gate` |
| `command-center/` · no page; `QuickPromptInput` (Cmd+K palette), `TaskDetailPanel`, `InlineTaskForm`, `DateChip` (project views) | §12 Projects | — |
| `context/` · `ContextSidebar` (chat right rail) | §5, §10 Cards & rows | — |
| `credentials/` · `ByokFailureBanner` | §3.4 | — |
| `explore/` · `ExploreView` | §12 Explore | — |
| `gallery/` · `CanvasGallery` | §12 Gallery | — |
| `layout/` · `AppShell` | §5 App shell widths | — |
| `library/` · `LibraryColumn` | §12 Library, §12 Archive, §10 Cards & rows | — |
| `markdown/` · `MarkdownView` | §4 | `markdown-rendering` |
| `marketplace/` · `MarketplaceColumn` | §12 Marketplace | — |
| `memory/` · `ConnectionsRail`, `LocalGraph`, `SurroundingPopover`, `AskArchive` | §3.2, §12 Explore | — |
| `modals/` · `CommandPaletteModal` | §5 Pattern D, §11 | — |
| `onboarding/` · `OnboardingGate`, `wizard/OnboardingWizard` | §1 | `ai-with-you-gate` |
| `pairing/` · `PairingConfirmDialog` | §5 Pattern D | — |
| `project/` · `ProjectDashboard` | §12 Projects | — |
| `providers/` · `ThemeProvider` and the other context providers (no UI of their own) | §3 | `theme-cascade`, `tailwind-v4-conventions` |
| `session/` · `SessionListItem`, `ModelBadge` | §10 Cards & rows | — |
| `settings/` · `src/app/settings/page.tsx` + `SettingsNav` | §5 Pattern C, §12 Settings | — |
| `sidebar/` · `Sidebar`, `SidebarNavItem` | §5 App shell widths, §9, §12 | — |
| `social/` · `ScheduledPostsList` | §10 | — |
| `studio/` · `StudioColumn`, `StudioTabBar` | §2 Studio, §10 Tabs, §12 Studio | — |
| `terminal/` · `TerminalOverlay`, `TerminalTabBar` | §10 Tabs | — |
| `ui/` · `index.ts` barrel | §6, §10 | `orion-component-standards`, `orion-design-tokens`, `motion-conventions` |

Rule: code comments cite a DESIGN.md section or a `docs/design/reference/` doc, never an HTML mockup. The former mockup set is recoverable from git tag `archive/2026-11-11/pre-docs-purge`.

### Brand assets

- App icons: `src-tauri/icons/` (the bundle list is `bundle.icon` in `src-tauri/tauri.conf.json`); `npm run icon:gen` regenerates them from `src-tauri/icons/icon.png`.
- **Text-logo rendering spec:** code-rendered wordmark in Inter, uppercase, `letter-spacing: 0.15em` (`tracking-luxury`); the "O" in gold `#D4AF37`, "RION" in `--orion-fg`. Variants: expanded (sidebar), collapsed ("O" only), website. No serif, no monogram block. There are no wordmark image files.

**Known drift:** the sidebar wordmark (brand block in `Sidebar.tsx`) renders mixed-case "Orion" with `tracking-[0.3px]` (the "O" gold, collapsed = gold "O"). The `OrionLogo` primitive (`src/components/ui/OrionLogo.tsx`, serif "O" SVG) has no app consumers.

---

## §15 Known Drift Register (fix candidates — documented, not endorsed)

Code-vs-code and code-vs-lock divergences. Each is a follow-up code task; this doc states the *intent* winner. Row numbers are stable (other docs cite them); a resolved row is removed and its number is not reused.

| # | Drift | Location | Intent |
|---|---|---|---|
| 1 | `--orion-border-strong` is consumed by `@theme` but defined only in the two theme blocks. Because `data-orion-theme` is always set (§3), it renders today; the hex fallback blocks have no definition | `--color-orion-border-strong` in `src/app/globals.css`; the `html[data-orion-theme="parchment"]` and `html[data-orion-theme="obsidian"]` blocks in `design-system/styles/themes.css` | Add a base-`:root` definition |
| 3 | `orion-worker/src/{landing,download,help}.ts` inline styles never audited against tokens (`download.ts` and `help.ts` define `--orion-gold-muted: #C4A052`; `download.ts` hovers to `#C4A052`) | `orion-worker/src/landing.ts` +2 | Audit pass |
| 4 | Button primitive vs earlier intent: shipped = sharp corners, 16×8px padding, 12.5px, `gold/90` hover, 36/32/40px + 28×28 icon sizes, gold-border secondary, underline tertiary ("D4 locked"); earlier intent = 6px radius, 10×24px, 13px, gold-bright hover, border secondary, 44px targets | `src/components/ui/button.tsx` | Decide once: either bless the D4 values (edit §10 intent) or restyle the primitive; gold-border secondary also strains gold scarcity beside a primary |
| 5 | Toggle thumb uses raw `bg-white` (banned raw color) | `src/components/ui/toggle-switch.tsx` | Tokenize or bless as documented exception |
| 6 | `themes.css` redefines `--orion-accent` to `oklch(0.76 0.14 82)` (≈ `#dda734`) in both parchment and obsidian — perceptibly different from `#D4AF37`, so "gold identical in every theme" holds only for `--orion-gold`/`--orion-primary` | `design-system/styles/themes.css` | Either drop the per-theme accent overrides or rename the themed token |
| 7 | Studio ships **5** tabs (Agents / Skills / **Resources** / Hooks / Tools) vs the "exactly 4 tabs" lock in §2/§10/§12 | `StudioTab` in `src/stores/studioStore.ts`, `TABS` in `src/components/studio/StudioTabBar.tsx` | Decide once: bless Resources (edit the lock) or move it out of Studio |
| 8 | Composer shell: shipped = `bg-orion-surface` + 1px `border-orion-border`, sharp (no radius class), send button outside the shell; §10 intent = `bg-secondary`, `rounded-4` shell | `src/components/chat/ChatInput.tsx` | Decide once: bless the shipped shell or restyle |
| 9 | `--orion-gold-accessible` `#B8972F` is 2.64:1 on cream — fails WCAG AA for body and large text, so the Gold-as-Text Rule does not deliver contrast; and `text-orion-gold` (`#D4AF37`, 1.98:1) is the common gold text class | `design-system/styles/globals.css`; `rg -l "text-orion-gold\b" src/components` | Pick a darker text gold that reaches ≥4.5:1 on cream, then migrate gold text to it |
| 10 | The 12 `--color-palette-*` tokens have no consumers | `src/app/globals.css` `@theme` | Delete, or use them for the palette surface they were made for |
| 11 | Bare `--bg-N` / `--fg-N` variables read in `src/` with no definition anywhere | `src/components/memory/ConnectionsRail.tsx`, `LocalGraph.tsx`, `SurroundingPopover.tsx`, `src/app/memory/near/MemoryNearClient.tsx`, `src/components/explore/ExploreGraphSvg.tsx`, `src/lib/canvas/html-artifact-template.ts` | Replace with `--orion-*` tokens |
| 12 | Hover tints beyond patterns A–D and the tonal `bg-tertiary` row hover (`gold/[0.06]`, `gold/5`, `gold/10`, `gold/20`, `bg-orion-bg-secondary`, `bg-white/[0.04]`); `attn-hover` / `item-hover` utilities unused | `src/components/**`; `src/app/globals.css` | Converge on A–D and the `bg-tertiary` row hover (§10); delete unused utilities |
| 13 | Shortcut hints, `font-mono`, letter monograms, decorative section hairlines and hover scale ship against §2/§13 | listed under §2 Known drift and §13 Known drift | Remove from code, or the owner relaxes the lock |
| 14 | Dead primitives: `ShortcutHint` / `ShortcutHintCompact` (contradicts the no-hints lock) and `OrionLogo` (serif "O") have no app consumers | `src/components/ui/shortcut-hint.tsx`, `src/components/ui/OrionLogo.tsx`, barrel `src/components/ui/index.ts` | Delete |
| 15 | `AppLogo` letter fallbacks use raw Tailwind colour fills and `text-white` | `src/components/settings/AppLogo.tsx` | Tokenize; see also the monogram lock |
| 16 | Gallery surface is unreachable (no nav item, no other entry) | `src/components/sidebar/Sidebar.tsx`, `src/stores/galleryStore.ts` | Restore a nav item or remove the surface |

---

## §16 History & Changelog

This file keeps no changelog. Its history is `git log -- DESIGN.md`. Retired design sources and the former HTML mockup set are recoverable from git tags `archive/2026-08-19/pre-github-only` (the removed `thoughts/` tree, including the archived `BRAND.md`) and `archive/2026-11-11/pre-docs-purge` (the `docs/design/mockups/` set and the `design-system/` TypeScript token and logo package). The Claude Agent SDK engine was removed in Spec 9 (ADR-008); every dual-engine design gate went with it.
