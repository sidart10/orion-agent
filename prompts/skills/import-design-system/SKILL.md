---
name: import-design-system
description: "Import a brand into Orion as a design system so every generated artifact (pages, decks, docs, dashboards) matches it. Use whenever the user wants output to look like a specific brand — 'match our brand', 'use our brand/theme', 'import a brand/design system', 'make it look like <company>' — given a website URL, a CSS/Tailwind file or folder, or a GitHub repo. Also the path for 'I have no brand, pick a good look' (the 5 built-in directions), and for 'crystallize' — saving a generated artifact you like ('save this deck's style as a brand') into a reusable design system. Produces a real, selectable design system in the vault; deterministic token mapping, you approve before it goes live."
trigger: "import design system|import brand|match our brand|use our brand|brand import|import a theme|design system from|make it match|make it look like|brand kit|house style|pick a direction|design direction|crystallize|save this style|save as design system|save this design as a brand|save this look"
allowed-tools: [AskUserQuestion, Bash, Read, Write, Edit, Glob, Grep]
version: "1.0.0"
commandName: import-design-system
argument-hint: "[url | css file | github:owner/repo]"
user-invocable: true
---

# Import Design System

Turn a brand into an Orion **design system** — the brand-style layer that shapes
*every* artifact the agent generates (HTML pages, decks, docs, dashboards,
reports). A design system is a folder of `DESIGN.md` (authoritative prose) +
`tokens.css` (the binding `:root` token contract) + `manifest.json` + `USAGE.md`,
living at `<vault>/.orion/design-systems/<slug>/`. Once the user selects it as
their house style (or a project's override), its tokens are injected into the
system prompt and bound into every generated artifact.

**The token mapping is deterministic** — a CLI (`orion design import`) extracts
the brand's CSS custom properties + fonts and maps them onto Orion's canonical
token vocabulary via name heuristics + a neutral fallback. You do NOT eyeball
hex values into tokens; you run the importer, then review and refine with the
user. See `references/token-contract.md` for the vocabulary and how to hand-fix
a token.

## The AI-WITH-YOU seam (read first)

You **prepare** the design system; the **user accepts and owns** it. The
importer never writes a live system — it **stages** the brand as a *pending
candidate* (hidden from the picker and from every generated artifact) under the
vault's `.orion/design-systems/.pending/` layer. The user promotes it from
**Settings → Design Systems → Pending** — a gold **Accept** button only they can
press — or discards it with **Reject**. Your job: run the import, **show** what
was captured (which brand tokens were extracted vs defaulted), hand-fix the thin
spots in the staged files, then hand off to that accept seam. A thin import
(lots of defaults) MUST be flagged, not glossed over.

## Procedure

### 1. Identify the source

Figure out what the user is matching. If it's not already clear from their
message, ask (one `AskUserQuestion`):

- **A website** — they have a live site/brand page → use its URL.
- **A CSS / Tailwind file or a code folder** — a `theme.css`, `globals.css`,
  shadcn `:root`, or a checked-out repo directory → use the local path. A dir
  (or repo) is auto-scanned for `tailwind.config.{js,ts,mjs,cjs}` and its
  `theme` colors / fontFamily / borderRadius are extracted too, so brands
  defined in Tailwind config (not just `:root` CSS) import correctly.
- **A GitHub repo** — public repo whose CSS *or* tailwind.config defines the
  brand → `github:owner/repo`.
- **A shadcn theme / registry item** — a `registry-item.json` URL or local file
  (the thing `npx shadcn add` consumes; its `cssVars` light/theme block) →
  pass the `.json` path or URL directly.
- **No brand — pick a look** → skip to **§5 (directions)**.

Also settle a short **name** ("Acme", "Vercel") and let `--slug` default from it.

### 2. Run the importer

Run the deterministic importer via Bash (it fetches URLs / GitHub itself — do
**not** use WebFetch; the CLI is the engine-parity path and works headless):

```bash
# website (fetches the page + its linked stylesheets)
orion design import --from "https://acme.com" --name "Acme"

# local CSS file, a tailwind.config, or a code folder (auto-detects both)
orion design import --from ./brand/theme.css --name "Acme"
orion design import --from ./brand/tailwind.config.ts --name "Acme"
orion design import --from ./brand --name "Acme"

# public GitHub repo (reads its CSS and/or tailwind.config)
orion design import --from "github:acme/website" --name "Acme"

# shadcn registry item (.json URL or local file — reads its cssVars)
orion design import --from "https://acme.com/r/theme.json" --name "Acme"
orion design import --from ./registry-item.json --name "Acme"
```

Add `--slug <slug>` to control the folder name, `--category "<group>"` to label
it. The command prints a **token-capture report** (a grade/score + each brand
token's value and whether it was *extracted* ← a source token, or fell back to a
*default*) and a **self-check**. Read it.

The import **stages** the brand — it is NOT live and shapes NO artifact until the
user accepts it (§5). The output prints the staged path
(`…/.orion/design-systems/.pending/<slug>/`); the candidate is invisible to the
picker and to prompt injection while it sits there.

### 3. Review with the user (the seam)

- Open the **staged** `tokens.css` and `DESIGN.md` (Read) — they live under
  `.pending/<slug>/` (the import output prints the path) — so you can speak to
  specifics.
- Summarize honestly: "Imported **Acme** — captured the canvas, ink, accent, and
  both fonts from the site; `--surface-warm`, `--success/--warn/--danger`, and
  the radius scale fell back to neutral defaults."
- For any **brand-defining** token (colours, fonts) that defaulted, ask the user
  for the real value and **Edit `tokens.css`** to set it (and update the matching
  line in `DESIGN.md`). Watch for a **light/dark mismatch**: if the brand is dark
  but structural fallbacks (e.g. `--surface-warm`) are light, fix them so the
  palette is internally consistent. See `references/token-contract.md`.

### 4. (Optional) Enrich the prose

`tokens.css` is the binding contract; `DESIGN.md` is the prose the model reads
for *intent*. If the user describes voice/rules ("we never use shadows", "accent
only on primary CTAs"), add them to `DESIGN.md` — but never contradict the token
values.

### 5. Hand off — the user accepts (the seam)

The import is **staged**, not live, and you **cannot** accept it — that gold
button is the user's. Tell them:

- **Review + accept:** Settings → Design Systems → **Pending** → the candidate
  shows its provenance + self-check → **Accept** (promotes it into your systems)
  or **Reject** (discards it). Nothing shapes any artifact until they accept.
- **Then make it active:** once accepted it joins the picker — select it as the
  **house style** (Settings → Design Systems) or a **project override**
  (open the project → Settings → Defaults → pick the brand).

After they accept + select, generate a quick sample artifact (e.g. via one of
the deliverable skills) so they can see the brand applied, and offer to refine
(refine the staged files *before* accept, or re-import → re-accept after).

### 5b. No brand — pick a direction

If the user has no brand to match, they don't need an import — Orion ships **5
built-in directions** (distinctive, opinionated starting points). Show them
`references/directions.md`, let them pick one, and point them at Settings →
Design Systems to select it (slugs: `editorial-monocle`, `modern-minimal`,
`human-approachable`, `tech-utility`, `brutalist`). No files to write.

If none of the 5 fit and they want a **bespoke** system invented from a
description ("make me a calm fintech brand, serif headlines, sage accent"), use
the **`create-design-system`** skill — it authors a candidate palette from their
words and stages it through the same review-and-accept seam.

### 6. Crystallize — save a generated artifact's style

When the user likes how an artifact *you generated* turned out and wants to
reuse that look ("save this deck's style as a brand", "crystallize this"), run
the same deterministic pipeline pointed at the artifact's own HTML:

```bash
# write the artifact's HTML to a temp file, then:
orion design crystallize --from /tmp/artifact.html --name "Deck Style"
# or pipe it on stdin:
cat /tmp/artifact.html | orion design crystallize --name "Deck Style"
```

It pulls the artifact's `:root` token block, binds it onto the canonical
contract, and **stages** the candidate (same review seam as import) with
`crystallized` provenance. The artifact must carry a `:root` block (a
brand-styled generation does). Then hand off to **§5** — the user accepts it in
Settings → Design Systems → Pending. Crystallize never goes live on its own.

## Notes

- The importer is deterministic and offline-safe for local sources; URL/GitHub
  need network (the CLI runs outside the sandbox, so it has it).
- It **stages** to the vault's `.pending/` layer; on **accept** the candidate
  lands in the vault layer, which **overrides** a bundled system of the same slug
  — so a user can re-skin a built-in brand by importing over its slug, then
  accepting.
- Re-running the import **replaces** the not-yet-accepted pending candidate;
  hand-edits to a *staged* `tokens.css`/`DESIGN.md` are lost on re-import, so
  refine *after* the final import and *before* accepting, or keep notes.
- `orion design list` shows every **accepted** system (bundled + vault); staged
  candidates appear only in Settings → Design Systems → Pending.
