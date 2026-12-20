# Tech Infographic Style

Educational visuals for technical concepts, frameworks, and processes. Designed for LinkedIn, Twitter, and tech content creators.

**This style is fundamentally different from data visualization.** Data infographics show numbers. Tech infographics communicate *concepts, relationships, and insights*.

---

## The Golden Rule

**CONCEPT FIRST, VISUAL SECOND.**

Before writing ANY prompt, answer these questions:

1. **What is the ONE key insight?** (Not 5 things. ONE.)
2. **What should the viewer understand in 3 seconds?**
3. **What visual metaphor makes this concept click?**
4. **What's the relationship being shown?** (Control, flow, comparison, hierarchy, process)

If you can't answer these, you're not ready to design.

---

## Step 1: Identify the Insight Type

| If the concept is about... | Use this pattern | Visual structure |
|---------------------------|------------------|------------------|
| User control/agency | **Control diagram** | Center element + inputs/levers pointing in |
| How something works | **Process flow** | Sequential steps with clear direction |
| Before/after transformation | **Comparison split** | Side-by-side or top/bottom contrast |
| Components of a system | **Framework map** | Central concept + surrounding elements |
| Good vs bad approaches | **Do/Don't contrast** | Two columns with visual differentiation |
| Hierarchy or layers | **Stack diagram** | Vertical layers with labels |
| Relationship between things | **Connection map** | Nodes + edges showing relationships |
| Single powerful stat | **Hero stat card** | One big number + context |

---

## Step 2: Extract the Visual Story

### Example: Day 1 Context Engineering

**Post content:**
```
context engineering is controlling what cursor sees before you ask your question.

you control what gets included.
- @ mentions = you pick the files
- .cursor/rules = you set the behavior
- .cursorignore = you hide what's irrelevant

give it garbage context, get garbage output.
```

**Analysis:**
- ONE key insight: **You control what the AI sees**
- Relationship type: **User control/agency** → Control diagram
- Visual metaphor: 3 levers/controls feeding into "what Cursor sees"
- 3-second understanding: "I have 3 ways to control context"

**NOT this:** A generic flow diagram of how Cursor works internally
**THIS:** A diagram showing USER AGENCY with 3 control mechanisms

---

## Step 3: Choose Visual Pattern

> **Note:** These ASCII diagrams are conceptual references. Describe your chosen pattern in the `scene` field using narrative language, not by copying the diagram structure.

### Pattern 1: Control Diagram
**Use when:** User has agency, multiple inputs affect one outcome

```
        ┌─────────────┐
        │  @ mentions │──┐
        │ "pick files"│  │
        └─────────────┘  │
                         ▼
        ┌─────────────┐  ┌──────────────────┐
        │.cursor/rules│──│  WHAT CURSOR     │
        │"set behavior│  │     SEES         │
        └─────────────┘  └──────────────────┘
                         ▲
        ┌─────────────┐  │
        │.cursorignore│──┘
        │ "hide noise"│
        └─────────────┘
```

### Pattern 2: Process Flow
**Use when:** Sequential steps, cause-and-effect

```
┌─────────┐    ┌─────────┐    ┌─────────┐    ┌─────────┐
│  STEP 1 │───▶│  STEP 2 │───▶│  STEP 3 │───▶│ OUTCOME │
│  label  │    │  label  │    │  label  │    │  label  │
└─────────┘    └─────────┘    └─────────┘    └─────────┘
```

### Pattern 3: Comparison Split
**Use when:** Before/after, good/bad, with/without

```
┌────────────────────┬────────────────────┐
│                    │                    │
│    WITHOUT         │      WITH          │
│    ────────        │      ────          │
│                    │                    │
│  • Problem 1       │  • Benefit 1       │
│  • Problem 2       │  • Benefit 2       │
│  • Problem 3       │  • Benefit 3       │
│                    │                    │
│    [icon: X]       │    [icon: ✓]       │
│                    │                    │
└────────────────────┴────────────────────┘
```

### Pattern 4: Framework Map
**Use when:** Components of a system, ecosystem overview

```
              ┌─────────────┐
              │  COMPONENT  │
              └──────┬──────┘
                     │
     ┌───────────────┼───────────────┐
     │               │               │
┌────▼────┐    ┌────▼────┐    ┌────▼────┐
│  Part A │    │  Part B │    │  Part C │
│ detail  │    │ detail  │    │ detail  │
└─────────┘    └─────────┘    └─────────┘
```

### Pattern 5: Stack/Layer Diagram
**Use when:** Hierarchy, layers, levels of abstraction

```
┌─────────────────────────────────┐
│         TOP LAYER               │
│         (highest level)         │
├─────────────────────────────────┤
│         MIDDLE LAYER            │
│         (processing)            │
├─────────────────────────────────┤
│         BASE LAYER              │
│         (foundation)            │
└─────────────────────────────────┘
```

### Pattern 6: Grid/Card Layout
**Use when:** Multiple equal items, feature lists, command references

```
┌───────────┐  ┌───────────┐  ┌───────────┐
│   ITEM 1  │  │   ITEM 2  │  │   ITEM 3  │
│  subtitle │  │  subtitle │  │  subtitle │
└───────────┘  └───────────┘  └───────────┘

┌───────────┐  ┌───────────┐  ┌───────────┐
│   ITEM 4  │  │   ITEM 5  │  │   ITEM 6  │
│  subtitle │  │  subtitle │  │  subtitle │
└───────────┘  └───────────┘  └───────────┘
```

---

## Required JSON Structure (Narrative Style)

> **Remember:** "Describe the scene, don't just list keywords."

```json
{
  "concept": {
    "one_key_insight": "The single most important takeaway (ONE sentence)",
    "insight_type": "control | process | comparison | framework | hierarchy | stat",
    "three_second_understanding": "What viewer gets instantly",
    "visual_metaphor": "The mental model that makes it click"
  },

  "canvas": {
    "ratio": "1:1 | 16:9 | 4:5",
    "resolution": "1600x1600"
  },

  "visual_pattern": {
    "type": "control_diagram | process_flow | comparison_split | framework_map | stack_layers | grid_cards | hub_spoke | timeline",
    "focal_point": "What draws the eye FIRST"
  },

  "scene": "NARRATIVE PARAGRAPH describing the complete visual. What would you tell an illustrator? Describe: layout structure, element positions, relationships between elements, connectors/arrows, title placement. Example: 'A dark tech infographic showing user control over AI context. Three labeled cards stack vertically on the left: @ mentions, .cursor/rules, .cursorignore. Coral arrows flow from each toward a central Context Window box on the right. Title sits top center.'",

  "visual_style": "NARRATIVE PARAGRAPH describing mood + colors + typography + reference. Include hex codes but describe HOW they're used. Example: 'Premium dark aesthetic on black (#0D0D0D). Warm coral (#E07A5F) highlights focal elements and connectors. Bold white headlines, muted gray (#9CA3AF) subtitles. Think Linear app meets Apple keynote - clean, minimal, one idea.'",

  "avoid": "NATURAL SENTENCE about what NOT to include. Use positive framing when possible. Example: 'Keep it minimal - no decorative icons, no busy backgrounds, no text-heavy explanations. Every element must serve the insight.'",

  "reference_anchor": "Linear app | Apple keynote | Spotify Wrapped | Stripe docs"
}
```

### Field Guide

| Field | Purpose | Good Example |
|-------|---------|--------------|
| `scene` | Describe what illustrator should draw | "Three cards on left, arrows to box on right..." |
| `visual_style` | Mood + colors + typography + reference | "Dark premium on #0D0D0D. Think Linear app." |
| `avoid` | What to exclude (positive framing) | "Keep it minimal - no gradients, no decorations." |
| `reference_anchor` | Style the model knows | "Apple keynote" or "Stripe documentation" |

### What We REMOVED (Old Style)

These fields are now merged into `scene` and `visual_style`:
- ~~`palette`~~ → colors go in `visual_style`
- ~~`typography`~~ → font descriptions go in `visual_style`
- ~~`content.elements[]`~~ → element descriptions go in `scene`
- ~~`restrictions`~~ → replaced by `avoid` sentence

---

## Full Example: Day 1 Context Engineering

### Step 1: Concept Analysis
```
ONE KEY INSIGHT: You control what Cursor sees
INSIGHT TYPE: control (user agency)
3-SECOND UNDERSTANDING: "I have 3 levers to control AI context"
VISUAL METAPHOR: Control panel / switches feeding into a context window
```

### Step 2: JSON Prompt (Narrative Style)
```json
{
  "concept": {
    "one_key_insight": "You control what Cursor sees through 3 mechanisms",
    "insight_type": "control",
    "three_second_understanding": "3 levers control your AI context",
    "visual_metaphor": "Control panel feeding into a context window"
  },

  "canvas": {
    "ratio": "1:1",
    "resolution": "1600x1600"
  },

  "visual_pattern": {
    "type": "control_diagram",
    "focal_point": "the 3 control mechanisms"
  },

  "scene": "A dark tech infographic showing user control over AI context. Three labeled cards stack vertically on the left side: '@ mentions' with subtitle 'pick the files', '.cursor/rules' with subtitle 'set behavior', and '.cursorignore' with subtitle 'hide noise'. Warm coral arrows flow from each card toward a central 'Context Window' box on the right side. The title 'Context Engineering' sits at top center with subtitle 'You control what Cursor sees'. The layout is clean and minimal - left-to-right reading flow from controls to outcome.",

  "visual_style": "Premium dark aesthetic on black (#0D0D0D). Warm coral (#E07A5F) for arrows and control label accents. Bold white headlines, muted gray (#9CA3AF) subtitles. Clean sans-serif typography throughout. Think Linear app meets Apple keynote - one idea, high contrast, no clutter.",

  "avoid": "No generic AI flow diagrams showing code-to-response. No decorative icons. No text-heavy explanations. Every element serves the insight that YOU control the context.",

  "reference_anchor": "Linear app"
}
```

**Note:** This is 60% shorter than the old format, but contains the same information in narrative form.

---

## Full Example: Day 7 Four Cursor Modes

### Step 1: Concept Analysis
```
ONE KEY INSIGHT: Cursor has 4 modes, each for different tasks
INSIGHT TYPE: framework (components of a system)
3-SECOND UNDERSTANDING: "4 modes = 4 different tools"
VISUAL METAPHOR: 4 distinct cards/quadrants, each with icon + purpose
```

### Step 2: JSON Prompt (Narrative Style)
```json
{
  "concept": {
    "one_key_insight": "4 modes for 4 different tasks - pick the right one",
    "insight_type": "framework",
    "three_second_understanding": "Pick the right mode for your task",
    "visual_metaphor": "4 tool cards in a grid"
  },

  "canvas": {
    "ratio": "1:1",
    "resolution": "1600x1600"
  },

  "visual_pattern": {
    "type": "grid_cards",
    "focal_point": "the 4 mode labels"
  },

  "scene": "A dark tech infographic showing 4 Cursor modes in a clean 2x2 grid. Each quadrant contains a simple icon, a bold label, and a one-word descriptor. Top-left: AGENT (autonomous) with gear/brain icon. Top-right: ASK (read-only) with search/book icon. Bottom-left: PLAN (design first) with blueprint icon. Bottom-right: DEBUG (investigate) with magnifying glass icon. Thin coral divider lines separate the quadrants. The eye follows a Z-pattern through all four modes.",

  "visual_style": "Dark premium aesthetic on black (#0D0D0D). Coral (#E07A5F) for divider lines and icon accents. Bold white labels, muted gray descriptors. Simple line-art icons - no busy details. Think Apple product grid - clean, scannable, one purpose per cell.",

  "avoid": "No decorative elements. No 3D effects. No busy or detailed icons - keep them simple line art. No text beyond label and one-word descriptor.",

  "reference_anchor": "Apple keynote"
}
```

---

## Full Example: Day 6 Common Mistakes

### Step 1: Concept Analysis
```
ONE KEY INSIGHT: 5 mistakes teams make with context
INSIGHT TYPE: checklist/list
3-SECOND UNDERSTANDING: "Avoid these 5 things"
VISUAL METAPHOR: Numbered checklist with X marks
```

### Step 2: JSON Prompt (Narrative Style)
```json
{
  "concept": {
    "one_key_insight": "5 context mistakes to avoid",
    "insight_type": "checklist",
    "three_second_understanding": "Don't do these 5 things",
    "visual_metaphor": "Warning checklist"
  },

  "canvas": {
    "ratio": "1:1",
    "resolution": "1600x1600"
  },

  "visual_pattern": {
    "type": "numbered_list",
    "focal_point": "the 5 mistake names"
  },

  "scene": "A dark tech infographic showing 5 context mistakes as a vertical numbered list. Title '5 Context Mistakes' at top. Each item has a coral number, bold white mistake name, and muted gray consequence: 1. No .cursorignore (noise + security risk), 2. No project rules (generic patterns), 3. Vague @ mentions (finds nothing), 4. No examples (unclear style), 5. Stale rules (outdated context). Clean vertical stack with consistent spacing. Warning aesthetic - these are things to avoid.",

  "visual_style": "Dark premium on black (#0D0D0D). Coral (#E07A5F) numbers draw the eye. Bold white mistake names, muted gray (#9CA3AF) consequences. Clean sans-serif. Think documentation warning section - clear, scannable, actionable.",

  "avoid": "No icons next to each item. No decorative elements. No horizontal layouts. Keep it a clean vertical scan.",

  "reference_anchor": "Stripe documentation"
}
```

---

## Color Palettes

### Dark Professional (Default)
```json
{
  "background": "#0D0D0D",
  "surface": "#1A1A1A",
  "text_primary": "#FFFFFF",
  "text_secondary": "#9CA3AF",
  "accent_coral": "#E07A5F",
  "accent_green": "#4ADE80",
  "accent_blue": "#60A5FA",
  "accent_purple": "#A78BFA"
}
```

### Cursor Theme
```json
{
  "background": "#0D0D0D",
  "surface": "#1F1F1F",
  "text_primary": "#FFFFFF",
  "text_secondary": "#A1A1AA",
  "accent_purple": "#7C3AED",
  "accent_blue": "#3B82F6"
}
```

---

## How to Write a Good Scene

The `scene` field is the most important part of the new narrative format. It's what you'd tell an illustrator.

### Scene Template

```
A dark tech infographic showing [INSIGHT TYPE: control/process/comparison/etc.].

[STRUCTURE]: [Describe the main layout - what's on left, what's on right, what's in center]

[ELEMENTS]: [List the key elements with their labels and positions]

[CONNECTORS]: [Describe any arrows, lines, or visual connections]

[TITLE]: [Where does the title sit? What's the subtitle?]

[FEELING]: [Clean, minimal, high contrast / Warning aesthetic / Celebratory / etc.]
```

### Good vs Bad Scenes

**Bad (too vague):**
> "A diagram showing 4 modes."

**Bad (keyword list disguised as paragraph):**
> "Control diagram, 3 elements, left side, arrows, coral accent, dark background."

**Good (narrative):**
> "A dark tech infographic showing 4 Cursor modes in a clean 2x2 grid. Each quadrant contains a simple icon, a bold label, and a one-word descriptor. Top-left: AGENT (autonomous). Top-right: ASK (read-only). Thin coral divider lines separate the quadrants."

### Photographic/Design Language

Use terms the model understands from photography and design:
- **Layout:** "left-to-right flow", "vertical stack", "2x2 grid", "hub-and-spoke"
- **Hierarchy:** "dominates the center", "draws the eye", "supporting text below"
- **Spacing:** "vast negative space", "tight grouping", "consistent padding"
- **Direction:** "arrows flow toward", "reading path follows Z-pattern"

---

## Reference Anchors

Include a `reference_anchor` to guide the model toward a known aesthetic.

| Anchor | When to Use | Characteristics |
|--------|-------------|-----------------|
| **Apple keynote** | Single idea, premium, minimal | One stat per slide, massive typography, no clutter |
| **Linear app** | Dark SaaS UI, professional | Subtle surfaces, clean icons, developer-friendly |
| **Spotify Wrapped** | Personal data stories, bold | Vibrant colors, playful, celebratory stats |
| **Stripe documentation** | Technical diagrams, clear | Blue accents, clean arrows, developer-oriented |
| **Notion** | Light mode, organized | Cards, clean hierarchy, productivity aesthetic |
| **Figma UI** | Design tool aesthetic | Purple accents, component-like, modern |

### How to Use

In your `visual_style` field:
```
"Think Linear app meets Apple keynote - dark, minimal, one idea."
```

Or in `reference_anchor` field:
```
"reference_anchor": "Linear app"
```

---

## Common Mistakes to Avoid

1. **Generic flow diagrams** - "Code → AI → Response" says nothing
2. **Too many insights** - Pick ONE. Ruthlessly cut the rest.
3. **Decorative icons** - Every icon must communicate meaning
4. **Text-heavy** - If it needs a paragraph, it's not an infographic
5. **Missing hierarchy** - What should I see FIRST?
6. **No visual metaphor** - Abstract concepts need concrete visuals
7. **Wrong pattern** - Using a flow when you need a comparison

---

## Checklist Before Generating

### Concept
- [ ] Can I state the ONE key insight in one sentence?
- [ ] Does the visual pattern match the insight type?
- [ ] Will the viewer understand in 3 seconds?

### Narrative (NEW)
- [ ] Does `scene` read like a paragraph, not a keyword list?
- [ ] Does `visual_style` include a reference anchor?
- [ ] Is `avoid` written as a natural sentence?

### Quality
- [ ] Is there clear visual hierarchy?
- [ ] Are there fewer than 25 characters per text element?
- [ ] Does every element serve the insight?

---

## Use Cases

- Tech educational content (LinkedIn, Twitter)
- Framework explanations
- Feature comparisons
- Process documentation
- Concept introductions
- Tool/command cheat sheets
- Best practices lists
