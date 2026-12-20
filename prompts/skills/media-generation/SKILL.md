---
name: media-generation
description: "Unified media generation skill — prompt engineering, model selection, style routing, and CLI invocation for images, video, music, editing, workflows, and agents. Auto-invoked for all media tasks."
trigger: "image prompt|generate image|create image|stat card|infographic|portrait|thumbnail|generate video|cinematic|logo|mockup|ui design|photo pack|music|remix|workflow|media|film|video"
user-invocable: false
version: "2.0"
---

# Media Generation

Unified reference for all Orion media generation. Covers prompt engineering, model selection, style routing, and CLI invocation for images, video, music, editing, workflows, and AI agents.

## The #1 Rule

> **Describe the scene, don't just list keywords.**
> Narrative, descriptive paragraphs consistently outperform keyword lists. JSON is the container. Narrative is the content.

---

## Quick Start

1. **Detect intent** from user request (see Intent Detection table below)
2. **Load the reference module** if a specialized domain applies
3. **Construct the prompt** using narrative descriptions
4. **Execute** via `orion media` CLI

---

## Intent Detection

Match the user's request to the right reference module. Load it BEFORE writing any prompt.

### Image Domains

| If user wants... | Load reference | Primary CLI |
|------------------|---------------|-------------|
| Specific image style (portrait, minimal, cinematic, etc.) | `reference/styles/{style}.md` | `orion media image generate` |
| Brand logo, icon mark | `reference/logo-design.md` | `orion media image generate --provider flux-kontext` |
| UI/UX mockup, app screen, wireframe | `reference/ui-mockup.md` | `orion media image generate --provider flux-kontext` |
| Photo pack from reference image (identity preservation) | `reference/photo-pack.md` | `orion media image edit --provider flux-kontext` |
| Reasoning-driven image (structured brief, no keyword soup) | `reference/creative-brief.md` | `orion media image generate` |
| Edit/enhance existing image | `reference/media-editing.md` | `orion media image edit` or `orion media enhance` |
| General image (no specific domain) | Core Prompting section below | `orion media image generate` |

### Video Domains

| If user wants... | Load reference | Primary CLI |
|------------------|---------------|-------------|
| Cinematic video with shot grammar | `reference/cinema-director.md` | `orion media video generate` |
| Seedance / multimodal reference video | `reference/seedance.md` | `orion media video animate --provider seedance` (I2V only) |
| Video editing or effects | `reference/media-editing.md` | `orion media effects` |
| General video (no specific domain) | Core Prompting section below | `orion media video generate` |

### Other Domains

| If user wants... | Load reference | Primary CLI |
|------------------|---------------|-------------|
| Music creation, remix, extension | `reference/music.md` | `orion media music generate` |
| Multi-step generation pipeline | `reference/workflow.md` | `orion media workflow` |
| AI agent (hosted assistant) | `reference/workflow.md` | `orion media agent` |

---

## Image Style Detection (14 Styles)

When the request is for a styled image, match to one of 14 styles and load the style guide:

| If user wants... | Style | Guide |
|------------------|-------|-------|
| Tech educational, framework diagram | `tech-infographic` | `reference/styles/tech-infographic.md` |
| Before/after transformation | `before-after` | `reference/styles/before-after.md` |
| Extreme close-up, skin texture | `beauty-macro` | `reference/styles/beauty-macro.md` |
| Product + hand, cosmetics | `product` | `reference/styles/product.md` |
| Model + outfit, fashion | `fashion-editorial` | `reference/styles/fashion-editorial.md` |
| Brand campaign, oversized product | `commercial` | `reference/styles/commercial.md` |
| Natural, inclusive | `lifestyle` | `reference/styles/lifestyle.md` |
| Professional headshot | `portrait` | `reference/styles/portrait.md` |
| Natural realistic photo | `photorealistic` | `reference/styles/photorealistic.md` |
| Artistic, conceptual | `abstract` | `reference/styles/abstract.md` |
| Sketch, whiteboard diagram | `hand-drawn` | `reference/styles/hand-drawn.md` |
| Chart, dashboard, data viz | `infographic` | `reference/styles/infographic.md` |
| Movie-like, dramatic | `cinematic` | `reference/styles/cinematic.md` |
| Clean, simple, stat card | `minimal` | `reference/styles/minimal.md` |

**Disambiguation:** `tech-infographic` = concepts/frameworks/processes. `infographic` = numbers/charts/statistics.

**Defaults:** `photorealistic` for photos, `minimal` for graphics.

**ALWAYS read the style guide file** before building the prompt. Each style has unique JSON keys, color palettes, and restrictions.

---

## CLI Command Reference

### Image

```bash
# Generate (Gemini default)
orion media image generate --prompt "..."
orion media image generate --prompt "..." --model pro --aspect-ratio 16:9 --platform youtube-thumbnail
orion media image generate --prompt "..." --count 5       # batch (never parallel tool calls)

# Generate (alternative providers)
orion media image generate --prompt "..." --provider flux-kontext      # text-in-image, logos
orion media image generate --prompt "..." --provider flux-kontext-max  # highest quality Flux
orion media image generate --prompt "..." --provider ideogram          # text rendering
orion media image generate --prompt "..." --provider midjourney        # artistic
orion media image generate --prompt "..." --provider gpt4o            # versatile
orion media image generate --prompt "..." --provider qwen             # general

# Edit
orion media image edit --input photo.png --instruction "make the sky orange"              # Gemini
orion media image edit --input photo.png --prompt "..." --provider flux-kontext            # Flux
orion media image edit --input photo.png --prompt "..." --provider gpt4o                  # GPT-4o

# Describe
orion media image describe --input photo.png

# Blend (multiple inputs)
orion media image blend --inputs img1.png img2.png --instruction "merge seamlessly"
```

### Video

```bash
# Generate (Veo default)
orion media video generate --prompt "..."
orion media video generate --prompt "..." --model quality --duration 6 --resolution 1080p

# Generate (alternative providers)
orion media video generate --prompt "..." --provider kling       # character motion, physics
orion media video generate --prompt "..." --provider hailuo      # general
orion media video generate --prompt "..." --provider wan         # general

# Animate (image-to-video)
orion media video animate --image photo.png --prompt "zoom out slowly"
orion media video animate --image photo.png --prompt "..." --provider seedance   # multimodal
orion media video animate --image photo.png --prompt "..." --provider runway
orion media video animate --image photo.png --prompt "..." --provider hailuo
orion media video animate --image photo.png --prompt "..." --provider wan

# Extend / Interpolate
orion media video extend --input video.mp4 --prompt "continue the scene"
orion media video interpolate --input video.mp4 --prompt "smooth transitions"

# Reference-based generation
orion media video reference --refs ref1.mp4 ref2.jpg --prompt "..."

# Translate (dub video to another language)
orion media video translate --input video.mp4 --target-language es
```

### Music

```bash
orion media music generate --prompt "..." --style "lo-fi hip hop"
orion media music remix --input track.mp3 --prompt "..." --style "jazz"
orion media music extend --input track.mp3 --prompt "build to crescendo"
orion media music sfx --prompt "explosion with debris" --duration 5    # sound effects (MMAudio v2)
```

### Enhancement & Effects

```bash
orion media enhance upscale --input photo.png                        # increase resolution
orion media enhance remove-bg --input photo.png
orion media enhance face-swap --input photo.png --face face.jpg
orion media enhance colorize --input bw-photo.png
orion media enhance product-shot --input photo.png --prompt "on marble countertop"

orion media effects video-effect --input video.mp4 --effect <name>
orion media effects style --input photo.png --style <name>
```

### Avatar, Workflow, Agent

```bash
orion media avatar create --image portrait.png --audio voice.mp3 --prompt "..."

orion media workflow list-templates
orion media workflow list-published
orion media workflow list-mine
orion media workflow get --id <workflow-id>
orion media workflow create --name "..."
orion media workflow delete --id <workflow-id>

orion media agent create --name "..." --system-prompt "..." --description "..."
orion media agent get --id <agent-id>
orion media agent update --id <agent-id> --name "..." --system-prompt "..."
orion media agent delete --id <agent-id>
orion media agent chat --id <agent-id> --message "..."
```

---

## Provider Selection Guide

| Provider | Best For | Flag |
|----------|----------|------|
| **Gemini Imagen** (default) | Photorealism, natural scenes, product shots | (no flag) |
| **Flux Kontext** | Text-in-image, logos, UI mockups, precise edits | `--provider flux-kontext` |
| **Ideogram** | Typography-heavy images | `--provider ideogram` |
| **Midjourney** | Artistic, stylized imagery | `--provider midjourney` |
| **GPT-4o** | Versatile generation and editing | `--provider gpt4o` |
| **Qwen** | General purpose | `--provider qwen` |
| **Veo** (default video) | Slow aesthetic, high-quality video | (no flag) |
| **Kling** | Character motion, physics, action | `--provider kling` |
| **Hailuo** (MiniMax) | General video, good quality | `--provider hailuo` |
| **Wan** | General video | `--provider wan` |
| **Seedance** | Multimodal references, @-tag system (I2V only) | `--provider seedance` |

---

## Core Prompting Philosophy

### Narrative, Not Keywords

```
WRONG: "dog, golden retriever, park, sunset, professional photo, 4K, bokeh"

RIGHT: "A golden retriever mid-stride through a sun-dappled park, ears flopping,
tongue out in pure joy. Late afternoon light filters through the oak trees,
casting long warm shadows across the grass. Shot on telephoto lens with soft bokeh."
```

### Style Prefix for Consistency

When generating a batch or series, define a **style prefix** and prepend to EVERY prompt:

```
"Minimal 3D illustration, soft matte materials, isometric perspective,
pastel palette with coral accent, studio lighting, white background"
```

### The Specificity Ladder

| Level | Example |
|-------|---------|
| Generic | "A person working on a laptop" |
| Specific | "A 30-something woman in a linen blazer typing on a MacBook at a marble cafe table" |
| Atmospheric | "...morning light through floor-to-ceiling windows, half-finished oat latte" |
| Story | "...furrowed brow, three sticky notes on the screen, slight smile as something clicks" |

Always aim for **Atmospheric** or **Story** level.

### AI Cliches to Avoid

| Cliche | Instead |
|--------|---------|
| Glowing orbs / particles | Specific light sources (window, lamp, candle) |
| Holographic UI overlays | Real screens, paper, whiteboards |
| Purple-blue gradient everything | Intentional color palette from brand |
| Perfect symmetry | Asymmetric, rule-of-thirds composition |
| AI shininess / plastic skin | Film grain, imperfection, texture |

### Realism Boosters

- "Shot on Fujifilm X-T5, 35mm f/1.4" (camera specificity)
- "Slight film grain, natural color grading" (imperfection)
- "Candid moment, not posed" (authenticity)
- "Visible texture in fabrics and surfaces" (materiality)

---

## JSON Prompt Structure (for Styled Images)

When using style guides from `reference/styles/`, build prompts as JSON:

```json
{
  "concept": {
    "one_key_insight": "The ONE thing viewer should understand",
    "visual_metaphor": "The mental model that makes it click"
  },
  "canvas": { "ratio": "1:1", "resolution": "1600x1600" },
  "scene": "Narrative paragraph describing the complete visual.",
  "visual_style": "Mood + colors (hex) + typography + reference anchor.",
  "avoid": "Natural sentence about what to exclude."
}
```

### Reference Anchors

| Reference | When to Use |
|-----------|-------------|
| Spotify Wrapped | Bold stats, vibrant gradients |
| Apple keynote | Minimal, premium, one idea |
| Linear app | Dark mode, subtle UI, professional |
| Stripe documentation | Clean diagrams, developer-friendly |

### Platform Presets

| Platform | Ratio | Flag |
|----------|-------|------|
| LinkedIn | 1:1 | `--platform linkedin` |
| Instagram Post | 1:1 | `--platform instagram-post` |
| Instagram Story | 9:16 | `--platform instagram-story` |
| YouTube Thumbnail | 16:9 | `--platform youtube-thumbnail` |
| Twitter | 16:9 | `--platform twitter` |

---

## Video Prompt Structure

```
[Camera movement]: [Subject action] in [environment].
[Lighting and atmosphere]. [Duration hint]. [Style reference].
```

Example:
```
Slow dolly forward: A woman walks through a rain-soaked Tokyo alley at night,
neon reflections on wet pavement, steam rising from a ramen stall.
Cinematic, anamorphic lens flare. 5 seconds.
```

- Describe **motion** explicitly: "pan left", "dolly forward", "static wide shot"
- Keep action simple: one subject, one motion, one environment
- Shorter clips (3-5s) are more coherent
- For complex cinematic work, load `reference/cinema-director.md`

---

## Quality Checklist

Before executing any generation:

- [ ] Prompt reads like a paragraph, not keyword list
- [ ] Loaded relevant reference module (if specialized domain)
- [ ] ONE key insight per image, not five things
- [ ] Platform-appropriate aspect ratio
- [ ] Correct provider for the task (Flux for text, Gemini for photos, etc.)
- [ ] For batches: using `--count` flag, not parallel tool calls

---

## Reference Modules

```
media-generation/
├── SKILL.md                          ← This file (router + core methodology)
├── reference/
│   ├── styles/                       # 14 image style guides
│   │   ├── abstract.md               #   Artistic expression
│   │   ├── beauty-macro.md           #   Close-up texture
│   │   ├── before-after.md           #   Transformations
│   │   ├── cinematic.md              #   Movie stills
│   │   ├── commercial.md             #   Brand ads
│   │   ├── fashion-editorial.md      #   Fashion campaigns
│   │   ├── hand-drawn.md             #   Sketches, diagrams
│   │   ├── infographic.md            #   Data/numbers
│   │   ├── lifestyle.md              #   Inclusive content
│   │   ├── minimal.md                #   Clean graphics, stat cards
│   │   ├── photorealistic.md         #   Natural photos
│   │   ├── portrait.md               #   Headshots
│   │   ├── product.md                #   Product photography
│   │   └── tech-infographic.md       #   Tech education, concepts
│   ├── cinema-director.md            # Cinematography grammar for video
│   ├── seedance.md                   # Seedance 2.0 multimodal video
│   ├── logo-design.md                # Brand logo engineering
│   ├── ui-mockup.md                  # UI/UX mockup generation
│   ├── photo-pack.md                 # Identity-preserving photo packs
│   ├── creative-brief.md             # Reasoning-driven prompts (nano-banana)
│   ├── media-editing.md              # Editing, enhancement, effects
│   ├── music.md                      # Music generation, remix, extend
│   └── workflow.md                   # Multi-step pipelines + AI agents
```
