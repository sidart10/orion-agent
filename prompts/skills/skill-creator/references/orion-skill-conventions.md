# Orion Skill Conventions (format, frontmatter, where they live)

The mechanics of an Orion skill: the folder layout, the frontmatter contract
(every field), where skills live on disk, and how the runtime resolves them.
This is the format reference — `what-orion-is.md` is the *why*,
`orion-tool-surface.md` is the *tools*.

---

## Folder-per-skill layout

A skill is a **folder** whose name is its slug. The only required file is
`SKILL.md`:

```
<slug>/
├── SKILL.md            # required — frontmatter + the procedure
├── references/         # optional — docs the model reads on demand
├── phases/             # optional — multi-step skills split a phase per file
├── scripts/            # optional — deterministic/repetitive code the model runs
└── assets/             # optional — templates, fixtures used in output
```

The skill is **resolved by its folder name**, not by the `name:` frontmatter
field. Keep them the same (kebab-case) to avoid confusion. Bundled Orion skills
use either `references/` or `phases/`; pick whichever fits — `phases/` for an
ordered wizard (see `create-agent`, `create-automation`), `references/` for
on-demand domain docs (see `media-generation`).

Do **not** add `README.md`, `INSTALLATION.md`, or `CHANGELOG.md`. Skills are for
the agent, not for human onboarding.

---

## Frontmatter contract

YAML frontmatter at the top of `SKILL.md`, between `---` fences. The full field
set Orion's bundled skills use:

```yaml
---
name: my-skill                       # REQUIRED. kebab-case. Match the folder slug.
description: "What it does + WHEN."   # REQUIRED. The primary trigger. Be a little
                                      #   pushy about WHEN (see below).
trigger: "kw1|kw2|make a thing"       # OPTIONAL but recommended. Pipe-delimited
                                      #   keyword regex — a fast literal pre-filter
                                      #   for the skill-rules trigger registry.
allowed-tools: [Read, Write, Bash]    # OPTIONAL. Array OR comma list. Bare tool
                                      #   names only (see orion-tool-surface.md).
version: "1.0.0"                      # OPTIONAL. semver.
user-invocable: true                  # OPTIONAL (default true). false = model-only,
                                      #   auto-invoked, no slash command.
commandName: my-skill                 # OPTIONAL. Explicit slash name; defaults to
                                      #   the slug.
argument-hint: "[new|edit]"           # OPTIONAL. Autocomplete placeholder.
---
```

### Required

- **`name`** — kebab-case identifier; keep it equal to the folder slug.
- **`description`** — the **primary triggering signal**. State both *what the
  skill does* AND *when to use it* — all the "when to use" info lives here, not
  in the body. Today the model tends to **under**-trigger skills, so make the
  description a little **pushy** about its triggers. E.g. not "Build a
  dashboard." but "Build a dashboard. Use this whenever the user mentions
  dashboards, charts, metrics, or wants to *see* data — even if they don't say
  'dashboard'."

### The two triggering fields, and how they relate

- **`description`** is the semantic trigger the model reasons over.
- **`trigger`** is a `|`-delimited list of literal keywords/phrases — a cheap
  pre-filter the trigger registry (`skill-rules.json`) uses to surface the skill.
  Write the obvious phrases a user would actually type. The bundled
  `task-manage` skill is a good model:
  `trigger: "task|to-do|todo|deadline|priority|what's next|what needs doing"`.

  These two reinforce each other — a pushy `description` plus a well-chosen
  `trigger` list is how you fight under-triggering. (If you're tuning triggering
  specifically, that's the optional description-optimizer territory in the eval
  modes; for most skills, just write both fields well.)

### Optional behavior flags

- **`allowed-tools`** — restrict the skill to a tool set. Either an array
  `[A, B]` or a comma list `A, B`. **Bare names only.** Omit to inherit the
  session's tools.
- **`version`** — semver, for your own tracking.
- **`user-invocable`** — `false` makes it a model-only skill (auto-invoked when
  the description/trigger match; no `/slash` command). `media-generation` is a
  real example (`user-invocable: false`).
- **`commandName`** / **`argument-hint`** — customize the slash command and its
  autocomplete hint (`create-automation` uses both).

---

## Where Orion skills live

| Layer | Path | Editable | Notes |
| --- | --- | --- | --- |
| **Bundled** | `prompts/skills/<slug>/` | No (ships with the app) | The built-in skills. To change one, copy it to the vault first. |
| **User** | `<vault>/.orion/skills/<slug>/` | Yes | Per-user; travels with vault backup/sync. **This is where a newly authored user skill goes.** |

The user path is canonical: `userSkillsDirFor(vaultRoot) =
join(vaultRoot, '.orion', 'skills')` (`src-tauri/sidecar/lib/paths.mjs`). It is
**not** a top-level `<vault>/skills/` — that path is unused. (Note the asymmetry
vs. agents, which *do* live at top-level `<vault>/agents/`.) The Pi runtime
derives the skills path through this helper for every provider, so a user skill
loads consistently across models.

### Resolution: vault overrides bundle

When the same slug exists in both layers, the **vault copy wins** — it replaces
the bundled one entirely (no merge). That's how a user customizes a built-in
skill: copy it into the vault, edit there, and the vault version takes over.

---

## Creating the skill on disk

A user skill is *just a folder under the vault* — there is no `.skill` package,
no marketplace publish step in the create flow. Create it by writing files into
`$ORION_VAULT_ROOT/.orion/skills/<slug>/`. The sandbox already allows the vault,
and the runtime watches that path (a `skill-changed` event refreshes the
autocomplete + Studio Skills tab). See the **Initialize** step in `SKILL.md` for
the exact procedure.

After writing `SKILL.md`, validate the frontmatter:

```bash
scripts/quick_validate.py <vault>/.orion/skills/<slug>/
```

(This validator accepts Orion's full frontmatter superset, including `trigger`.)
