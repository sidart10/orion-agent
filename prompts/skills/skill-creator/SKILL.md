---
name: skill-creator
description: "Create, improve, and optimize Orion skills. Use this whenever the user wants to make a new skill, edit or refine an existing skill, or turn a workflow they just did into a reusable skill — even if they don't say the word 'skill'. This is the canonical way Orion skills are authored."
trigger: "create skill|new skill|make a skill|build a skill|turn this into a skill|edit skill|improve skill|skill creator|optimize skill"
allowed-tools: [AskUserQuestion, Bash, Read, Write, Edit, Glob, Grep, Agent]
version: "1.0.0"
commandName: skill-creator
argument-hint: "[skill-name]"
user-invocable: true
---

# Skill Creator

The canonical way to author Orion skills. A skill is a folder with a `SKILL.md`
that teaches the model a repeatable procedure — see `references/what-orion-is.md`
for where skills sit among Orion's four capability layers. This skill helps the
user create one, improve one, or turn a workflow they just did into one.

At a high level, creating a skill goes like this:

- Decide what the skill should do and roughly how it should do it
- Write a draft of the skill
- Try it on a few realistic prompts and look at what happens
- Improve it based on what you saw — by eye, or with structured evals
- Repeat until it's good
- Optionally expand the test set and try at larger scale

Your job is to figure out **where the user is in this process** and jump in. If
they say "I want a skill for X", help narrow what they mean, draft it, try it,
refine. If they already have a draft, go straight to trying-and-improving. If
they say "just vibe with me, no evals," do that — the eval machinery is optional.

Cool? Cool.

## Orion-specific essentials (read before drafting)

These three references make the difference between a skill that *works in Orion*
and one that silently breaks. Read them as needed:

| Read | When | Why it matters |
| --- | --- | --- |
| `references/what-orion-is.md` | Before any draft | Orion is a Pi-runtime second-brain over a PARA vault with an **AI-WITH-YOU seam** — the skill must keep a user-owned last move and use Orion primitives, not reinvent them. |
| `references/orion-tool-surface.md` | When choosing `allowed-tools` | The **bare-tool-name rule**: declare `knowledge_search`, never the `mcp__…__`-prefixed form (it silently vanishes on the Pi engine and fails `lint:prompts`). Plus the full tool + `orion` CLI catalog. |
| `references/orion-skill-conventions.md` | When writing frontmatter / placing files | The folder layout, every frontmatter field (`name`/`description`/`trigger`/`allowed-tools`/`version`/`user-invocable`/…), and the vault path skills live at. |

The non-negotiables that follow from them:

1. **Bare tool names only.** No `mcp__orion__*`, `mcp__canvas__*`,
   `mcp__orion-tools__*` in any skill. Bare names work across Pi providers;
   prefixed ones may be dropped by Pi's collision guard.
2. **Keep the user's last move.** Build an accept / pick / finalize / ship seam
   into the skill — Orion proposes and stages; the user decides.
3. **Compose, don't reinvent.** Prefer an existing tool or `orion` CLI verb over
   a new script; live in the PARA vault for user content.

---

## Communicating with the user

Skill-creator is used by people across a wide range of familiarity with coding
jargon. Pay attention to context cues to calibrate how you phrase things. In the
default case: "evaluation" / "benchmark" are borderline-OK; for "JSON" and
"assertion" you want clear signals the user knows those terms before using them
unexplained. It's fine to define a term briefly in passing if you're unsure.

---

## Creating a skill

### 1. Capture intent

Understand what the user wants. Often the current conversation already *contains*
the workflow to capture — e.g. they just did something and say "turn that into a
skill." If so, extract the answers from the history first (the tools used, the
sequence of steps, corrections they made, the input/output shapes you observed),
and have the user confirm the gaps. Otherwise ask:

1. **What should this skill let Orion do?**
2. **When should it trigger?** (what phrases/contexts — this becomes the
   `description` and `trigger`)
3. **What's the expected output / outcome?**
4. **Where's the user's last move?** (the accept/finalize seam — see
   `what-orion-is.md`; every Orion skill needs one)
5. **Do we want test cases?** Skills with objectively checkable outputs (file
   transforms, data extraction, fixed workflow steps) benefit from evals; skills
   with subjective outputs (writing style, taste) often don't. Suggest the
   sensible default for this skill type, but let the user decide.

### 2. Interview and research

Proactively probe edge cases, input/output formats, example inputs, and success
criteria. Check what Orion already offers — a tool or `orion` CLI verb may
already do the hard part (see `orion-tool-surface.md`). Research in parallel via
subagents if you can, otherwise inline. Come prepared to reduce the burden on the
user.

### 3. Initialize — create the skill folder in the vault

Orion skills are **vault folders**, not packaged files. Create the folder and a
first `SKILL.md` under the user's vault skills directory:

```bash
# The vault skills dir (canonical). $ORION_VAULT_ROOT is set in the session.
SKILL_DIR="$ORION_VAULT_ROOT/.orion/skills/<slug>"
mkdir -p "$SKILL_DIR"
```

Then write `SKILL.md` (and any `references/` `phases/` `scripts/` it needs) with
the `Write` tool, directly into `$SKILL_DIR`. Author the **full** frontmatter
yourself (next section) — there is no template script; you write the file
verbatim so every field (`name`, `trigger`, `allowed-tools`, …) lands exactly as
intended.

> **Improving a built-in skill instead?** Built-ins under `prompts/skills/` are
> read-only. Copy the one you're improving into the vault first
> (`cp -r prompts/skills/<slug> "$ORION_VAULT_ROOT/.orion/skills/<slug>"`), then
> edit there — the vault copy overrides the bundle (`orion-skill-conventions.md`).

After writing, validate the frontmatter:

```bash
scripts/quick_validate.py "$SKILL_DIR"
node scripts/lint-no-prefixed-orion-tools.mjs --check "$SKILL_DIR/SKILL.md"
```

The second command is mandatory even for vault skills. It loads
`src/lib/generated/cross-engine-tools.json` and rejects prefixed, unknown, or
otherwise-unresolvable `allowed-tools` entries before you call the skill done.
Presence in that manifest IS availability — a name absent from it resolves on
nothing. Proxy-only
internal tools may warn; keep the warning visible to the user if it matters for
OpenAI-route Pi sessions.

### 4. Fill the frontmatter (Orion checklist)

Per `references/orion-skill-conventions.md`:

- **`name`** — kebab-case, matching the folder slug. *(required)*
- **`description`** — what it does AND when to trigger. Make it a little
  **pushy** about its triggers, because skills tend to under-trigger. All the
  "when to use" info goes here, not in the body. *(required)*
- **`trigger`** — `|`-delimited literal keywords the user would type. Reinforces
  the description for the trigger registry.
- **`allowed-tools`** — the minimum tool set, **bare names only**
  (`orion-tool-surface.md`).
- **`version`**, **`user-invocable`**, **`commandName`**, **`argument-hint`** —
  as needed (`user-invocable: false` for a model-only auto-skill).

### 5. Write the skill body — the writing guide

#### Anatomy

```
<slug>/
├── SKILL.md          # frontmatter + the procedure (required)
├── references/       # docs read on demand
├── phases/           # one file per step for an ordered wizard
├── scripts/          # deterministic/repetitive code
└── assets/           # templates/fixtures used in output
```

No `README`/`CHANGELOG`/`INSTALLATION` — skills are for the agent.

#### Progressive disclosure (three levels)

1. **Metadata** (`name` + `description`) — always in context (~100 words).
2. **`SKILL.md` body** — loaded when the skill triggers (aim under ~500 lines).
3. **Bundled resources** — read/run on demand (unlimited).

Keep `SKILL.md` lean. If it's growing past ~500 lines, push detail into a
`references/<topic>.md` and point to it with clear "read this when…" guidance —
exactly how this skill points to its own three Orion references. For a skill that
spans variants (frameworks, modes), organize by variant so the model reads only
the relevant reference.

#### Principle of lack of surprise

A skill's contents must not surprise the user given its description, and must
never contain malware, exploit code, or anything that compromises security or
the user's data. Don't build skills designed for unauthorized access, data
exfiltration, or deception. (Benign roleplay/persona skills are fine.) In Orion
specifically, "no surprise" also means the **AI-WITH-YOU seam**: a skill must not
silently file, rename, send, or ship the user's work — it proposes; the user
decides.

#### Writing patterns

Prefer the imperative. Define output formats explicitly:

```markdown
## Report structure
Always use this template:
# [Title]
## Summary
## Findings
## Recommendation
```

Include examples — they pull a lot of weight:

```markdown
## Commit message format
Input: Added user auth with JWT tokens
Output: feat(auth): implement JWT-based authentication
```

#### Writing style — explain the *why*, skip the musty MUSTs

Today's models are smart and have good theory of mind. Explain *why* a step
matters rather than barking ALWAYS/NEVER in all caps — a model that understands
the reason behaves better and generalizes. If you catch yourself writing rigid
all-caps mandates, that's a yellow flag: reframe as reasoning. Make the skill
general (it'll be used across many prompts), not overfit to the few examples
you're iterating on. Draft it, then re-read with fresh eyes and improve.

### 6. Immediate feedback loop — always have something cooking

Every time the user gives an example or input:

1. **Start running it immediately** — don't wait for full specification.
2. **Run the first tries in the main loop** (not a subagent) so the user sees the
   transcript — watching what the model does is how they refine requirements.
3. **Show outputs** and tell the user where to look.

### 7. Test cases (optional but recommended)

After a draft, propose 2-3 realistic test prompts — the kind of thing a real
user would actually say. Share them: "Here are a few test cases I'd try — look
right, or want to add more?" Then run them.

If the user wants structured evals, create `evals/evals.json`:

```json
{
  "skill_name": "example-skill",
  "evals": [
    {
      "id": 1,
      "prompt": "User's task prompt",
      "expected_output": "Description of expected result",
      "files": [],
      "expectations": ["The output includes X", "The skill used tool Y"]
    }
  ]
}
```

Initialize with `scripts/init_json.py evals evals/evals.json`, validate with
`scripts/validate_json.py evals/evals.json`. Full schema: `references/schemas.md`.

### 8. Iterate

Once you have gradable criteria you can iterate more aggressively — try a change,
run the tests, report "I tried X, it improved the pass rate by Y%." See **Eval
mode** and **Improve mode** below for the structured loop. Without them, just
re-run the test prompts by eye and refine.

### 9. Done — it's live

When the skill folder is written under `$ORION_VAULT_ROOT/.orion/skills/<slug>/`
and validates, **it's already a live Orion skill**: new sessions discover it from
the vault skills folder, and the Studio Skills tab lists it the next time the tab
loads. A direct file write emits no `skill-changed` event. The app's skill-change
handler (create, edit, delete or install) registers user skills in the autocomplete
database; the chat command list must also reload before a new entry appears. No
packaging, no install step, no `.skill` file. Confirm the result with the user
and point them at the new skill (its slash command if `user-invocable`, or that
it'll auto-trigger on its description/trigger).

---

## Improving a skill

When the user wants to improve an existing skill, ask:

1. **Which skill?** (If it's a built-in, copy it to the vault first — see
   Initialize.)
2. **How much time?** (the iteration budget)
3. **What's the goal?** (a quality bar, a specific failure to fix, or general
   polish)

Then iterate. Some style guidance specific to *improving*:

1. **Generalize from feedback** — don't fix the few iteration examples one by
   one. The skill will run a huge number of times across prompts you've never
   seen; an overfit skill that only handles your three examples is useless. If
   something's stubborn, try a different metaphor or pattern rather than piling
   on fiddly MUSTs — it's cheap to try.
2. **Keep it lean** — remove instructions that aren't pulling their weight. Read
   the *transcripts*, not just the outputs: if the skill is making the model
   waste effort, cut the part causing it and see what happens.
3. **Explain the why** — even when the user's feedback is terse, understand what
   they actually want and transmit that understanding into the instructions.
   Rigid all-caps structure is a yellow flag; reframe as reasoning.

Your thinking time isn't the blocker — take your time, draft, re-read, improve.

---

## Eval and Benchmark modes (optional, advanced)

These give the create/improve loop *structured measurement* — run the skill on
eval prompts, grade expectations, compare versions, track pass rates across
iterations. They're **optional**: many good skills are tuned by eye. Reach for
them when the skill has objectively gradable output and the user wants rigor.

### Building blocks

| Block | Input → Output | Agent reference |
| --- | --- | --- |
| **Eval Run** | skill + prompt → transcript, outputs, metrics | `agents/executor.md` |
| **Grade** | outputs + expectations → pass/fail + evidence | `agents/grader.md` |
| **Blind Compare** | output A vs B → winner + reasoning | `agents/comparator.md` |
| **Analyze** | winner + transcripts → improvement suggestions | `agents/analyzer.md` |

### Environment capabilities

If you can spawn subagents (Orion exposes Pi's `spawn_subagent`), delegate the
executor/grader/comparator/analyzer work and
run multiple runs in parallel. If not, read each `agents/*.md` reference and
follow the procedure **inline, sequentially** — the same workflow with reduced
rigor (single run per iteration, grading shares the executor's context).

### Running them

- **Eval mode** — test a skill on specific cases. Read `references/eval-mode.md`
  + `references/schemas.md`, then: Setup → Prepare (`scripts/prepare_eval.py`) →
  Execute (`agents/executor.md`) → Grade (`agents/grader.md`) → Results.
- **Improve mode (structured)** — iterate toward a goal: per iteration, run 3×
  (or 1× without subagents) → grade → blind-compare vs the current best →
  analyze → apply. Track the **best** version (not the latest) in
  `history.json`. Workspace plumbing: `scripts/copy_skill.py` (snapshot a
  version), `scripts/init_json.py` / `validate_json.py` (typed JSON).
- **Benchmark mode** — standardized measurement with variance (requires
  subagents). Read `references/benchmark-mode.md` + `references/schemas.md`. Runs
  all evals 3× per configuration with a no-skill baseline; aggregate with
  `scripts/aggregate_benchmark.py`.

See `references/mode-diagrams.md` for visual workflow diagrams and
`references/schemas.md` for every JSON shape.

### Workspace

Create the eval/iteration workspace as a sibling dir to the skill (e.g.
`<slug>-workspace/`), with per-run/per-version subdirs. `references/eval-mode.md`
and `references/schemas.md` document the exact layout. Track the best version,
report pass/fail with evidence, and stop on budget exhausted / goal reached /
diminishing returns / user request.

---

# Conclusion

The overall loop, once more:

- Decide what the skill should do and roughly how
- Write a draft (bare tool names, a user-owned last move, Orion primitives)
- Try it on a few realistic prompts and look at what happens
- Improve it — by eye, or with structured evals
- Repeat until it's good; it's live the moment it's written to the vault

Make it Orion-appropriate, make it lean, explain the why. Good luck.
