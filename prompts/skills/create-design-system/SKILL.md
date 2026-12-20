---
name: create-design-system
description: "Create a brand-new design system from a description in words — when the user has no brand to match and wants Orion to invent one ('make me a design system for a calm fintech', 'create a brand for a sleep-science startup', 'design a house style — bold, editorial, serif headlines', 'I have no brand, invent a good-looking one'). Produces a real, selectable design system that shapes every generated artifact (pages, decks, docs, dashboards). You author a candidate palette; the deterministic binder + self-check validate it; the user accepts it before it goes live. For matching an EXISTING brand (a URL/CSS/repo) use import-design-system instead; to save a generated artifact's look use crystallize."
trigger: "create a design system|design system from words|make me a design system|invent a brand|create a brand|design a brand for|brand from scratch|house style|design a house style|no brand pick a look|need a design system|come up with a brand"
allowed-tools: [AskUserQuestion, Bash, Read, Write, Edit]
version: "1.0.0"
commandName: create-design-system
argument-hint: "[brief — e.g. 'a calm editorial brand for a fintech']"
user-invocable: true
---

# Create Design System (words → system)

Invent a brand-new Orion **design system** from a description — the brand-style
layer that shapes *every* artifact the agent generates (HTML pages, decks, docs,
dashboards, reports). A design system is a folder of `DESIGN.md` (authoritative
prose) + `tokens.css` (the binding `:root` token contract) + `manifest.json` +
`USAGE.md`, living at `<vault>/.orion/design-systems/<slug>/`. Once the user
selects it as their house style (or a project override), its tokens are injected
into the system prompt and bound into every generated artifact.

**This is the "no brand to match" path.** If the user has a real brand (a website,
CSS/Tailwind file, or repo) use **`import-design-system`**. If they want to save
the look of an artifact you already generated, use **crystallize** (a verb of the
import skill). This skill is for *"I have no brand — invent a good one."*

## The AI-WITH-YOU seam (read first)

You **author a candidate**; the **user accepts and owns** it. You never write a
live system. You produce a candidate `:root` token block, the deterministic
`orion design author` verb **binds + self-checks + stages** it as a *pending
candidate* (hidden from the picker and from every generated artifact) under the
vault's `.orion/design-systems/.pending/` layer. The user promotes it from
**Settings → Design Systems → Pending** — a gold **Accept** button only they can
press — or discards it with **Reject**. One gold action, theirs.

**You do NOT freehand the live tokens.** Your candidate flows through the
deterministic binder (`bindTokens`) + self-check (`validateTokens`) before it is
staged — the same contract `import` and `crystallize` use. A type-wrong value
(e.g. a length where a colour belongs) is rejected by the binder, not silently
shipped. Your job is the *creative* part — a harmonious palette, a font pairing,
and posture rules that fit the brief — within that contract.

## Procedure

### 1. Settle the brief

Pull the brand intent from the user's message. If any of these are unclear, ask
**one** `AskUserQuestion` (don't interrogate — infer what you reasonably can):

- **Feel / vibe** — calm & editorial · bold & expressive · quiet & software-native
  · friendly & approachable · data-dense & utilitarian · brutalist & loud.
- **Domain** — what it's for (fintech, wellness, dev tool, agency, publishing…).
- **Light or dark** canvas.
- **Display type** — serif headlines or sans.

Settle a short **name** ("Lull", "Beacon") — `--slug` defaults from it.

Read `references/authoring-guide.md` before authoring. The 5 built-in
**directions** (`editorial-monocle`, `modern-minimal`, `human-approachable`,
`tech-utility`, `brutalist`) are the quality bar + style exemplars — aim for that
level of distinctiveness; keep the result internally consistent, never a generic
greyscale or a pastel-gradient wash.

### 2. Author the candidate `:root`

Write a candidate token block to a temp file (e.g. `/tmp/candidate.css`). Rules
(full detail in `references/authoring-guide.md`):

- **Canonical token names ONLY** — `--bg --surface --fg --muted --border --accent`
  (the 6 core colours) + `--font-display --font-body` (+ `--font-mono` if relevant).
  Other tokens fall back to sensible structural defaults; don't invent names.
- **OKLch for every colour** — `oklch(L% C H)`. OKLch's perceptual lightness makes
  a coherent ramp and adequate contrast tractable and reviewable. Build a
  consistent light (or dark) ramp: `--bg` (canvas) → `--surface` (slightly lifted)
  → `--border` (low-contrast) → `--muted` (mid) → `--fg` (high-contrast ink), then
  ONE confident `--accent` with real chroma.
- **Light/dark coherence** — if the canvas is dark, every neutral must be dark-ramp;
  never leave a light default beside a dark brand colour.
- **Fonts** — real web-safe stacks (system stacks are fine; name a distinctive
  serif/sans for display if the vibe calls for it).

```css
/* /tmp/candidate.css — "a calm, editorial brand for a sleep-science startup" */
:root{
  --bg: oklch(98% 0.004 95);
  --surface: oklch(100% 0.002 95);
  --fg: oklch(22% 0.018 70);
  --muted: oklch(48% 0.012 70);
  --border: oklch(90% 0.006 95);
  --accent: oklch(52% 0.10 28);
  --font-display: 'Iowan Old Style', Georgia, serif;
  --font-body: -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
}
```

### 3. Bind + stage it (the deterministic step)

Run the author verb via Bash (it stages a candidate — it does NOT go live):

```bash
orion design author --from /tmp/candidate.css --name "Lull" \
  --description "a calm, editorial design system for a sleep-science startup"
# or pipe the :root on stdin:
cat /tmp/candidate.css | orion design author --name "Lull" --description "<the brief>"
```

Add `--slug <slug>` to control the folder name, `--category "<group>"` to label
it. The command prints a **token-capture report** (each core token's bound value,
and whether it came from your candidate or fell back to a default) and a
**self-check**. **Read it.** The staged path
(`…/.orion/design-systems/.pending/<slug>/`) is printed; the candidate is
invisible to the picker + prompt injection while it sits there.

### 4. Review with the user + enrich the prose (the seam)

- If the self-check flags any **error** (a token rejected by the binder, a bad
  `var()` reference), fix your candidate and re-run §3. Re-running **replaces** the
  pending candidate of that slug.
- Open the **staged** `DESIGN.md` (Read; it's under `.pending/<slug>/`) and **Edit**
  it to add the **posture/mood rules** that make the system distinctive — the part
  the token table alone can't carry (e.g. "serif display, sans body; no shadows,
  borders + whitespace do the work; one accent, used at most twice; comfortable
  12–16px radii"). Never contradict the token values. This is where a real
  "direction" earns its keep (see the exemplars in `references/authoring-guide.md`).
- Summarize honestly to the user: the palette you chose, why it fits the brief,
  and that it's staged for their approval.

### 5. Hand off — the user accepts (the seam)

The candidate is **staged**, not live, and you **cannot** accept it — that gold
button is the user's. Tell them:

- **Review + accept:** Settings → Design Systems → **Pending** → the candidate
  shows its provenance ("from your description") + self-check → **Accept**
  (promotes it into your systems) or **Reject** (discards it). Nothing shapes any
  artifact until they accept.
- **Then make it active:** once accepted it joins the picker — select it as the
  **house style** (Settings → Design Systems) or a **project override**
  (open the project → Settings → Defaults → pick it).

After they accept + select, generate a quick sample artifact (e.g. via one of the
deliverable skills) so they can see the brand applied, and offer to refine (edit
the staged files before accept, or re-author → re-accept).

## Notes

- `orion design author` is deterministic and offline (no network needed) — it
  binds your candidate onto the canonical contract and stages it; no model call in
  that step.
- Hand-edits to a *staged* `tokens.css`/`DESIGN.md` are lost if you re-run
  `author` for the same slug — refine after the final author run, before accept.
- `orion design list` shows every **accepted** system (bundled + vault); staged
  candidates appear only in Settings → Design Systems → Pending.
- Matching an existing brand instead? → `import-design-system`. Saving a generated
  artifact's look? → that skill's `crystallize` verb.
