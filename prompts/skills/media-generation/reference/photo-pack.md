# Photo Pack Generation

Domain expertise for generating multi-style photo sets from a single reference image while preserving exact facial identity. The core challenge is style variation without identity drift.

## Core Principle: Identity Lock Prompting

Identity comes from the reference image ONLY. Never describe the person's appearance in the prompt. The prompt controls scene, wardrobe, lighting, and mood -- the model preserves the face from the input image.

## Forbidden Analysis Fields

NEVER describe or reference these attributes of the person in the reference image:

- Age, ethnicity, race, skin tone
- Beard style, hair color, hair length, hairstyle
- Body type, weight, height, build
- Eye color, lip shape, nose shape

Describing any of these causes the model to generate a new person who matches the description rather than preserving the reference identity.

## Allowed Analysis Fields

These scene attributes CAN be analyzed and described to inform prompt construction:

- Head orientation (facing left, three-quarter view, straight on)
- Facial expression (neutral, slight smile, confident gaze)
- Lighting direction on face (lit from above-right, soft frontal fill)
- Framing (headshot, bust, half-body, full-body)
- Camera angle (eye level, slightly below, overhead)

## Required Identity Preservation Rules

Include these directives in EVERY prompt, regardless of style category:

```
Preserve exact facial identity from the reference image. Maintain
original eye shape and spacing, nose structure, jawline and chin
shape, cheekbone placement, and overall face proportions. Identity
fidelity is the highest priority -- style is secondary.
```

## Required Negative Prompt

Append to every generation call to prevent identity drift:

```
different person, altered face, changed facial features, new identity,
generic face, beautified face, plastic skin, face distortion, aged face,
younger face, different ethnicity
```

## Category Presets

| Category | Setting | Wardrobe | Lighting | Mood |
|----------|---------|----------|----------|------|
| LinkedIn | Studio, neutral backdrop | Blazer, collared shirt, professional | Soft diffused studio, white fill | Confident, approachable |
| CEO | Corner office, skyline view | Tailored suit, premium watch | Natural window light, warm | Authoritative, visionary |
| Tinder | Outdoor cafe, golden hour | Smart casual, well-fitted | Warm side light, soft bokeh | Relaxed, genuine smile |
| OldMoney | Estate garden, library | Cashmere, tweed, loafers | Overcast natural, diffused | Understated, composed |
| Cyberpunk | Neon alley, rain-slicked | Leather jacket, techwear | Neon rim light, blue/magenta | Intense, mysterious |
| Fitness | Gym, outdoor track | Athletic wear, tank top | Hard directional, sweat sheen | Determined, powerful |
| Travel | Bali temple, Paris cafe | Linen shirt, summer dress | Golden hour, travel candid | Adventurous, carefree |
| 90s | VHS static, retro interior | Vintage denim, band tee | Warm tungsten, film grain | Nostalgic, cool |
| Holiday | Festive decor, snow scene | Cozy knit, festive attire | Warm ambient, fairy lights | Joyful, celebratory |

## Execution Flow

### Step 1: Collect Reference Image

The user MUST provide a clear reference photo. Ideal: well-lit, front-facing or three-quarter, minimal occlusion (no sunglasses, masks, heavy shadows). If the reference is poor quality, warn before proceeding.

### Step 2: Analyze Scene Attributes Only

Examine the reference for allowed fields: lighting direction, head orientation, expression, framing. Do NOT analyze or mention the person's physical features.

### Step 3: Select Categories

If the user does not specify, suggest 3 defaults based on context:
- Professional context: LinkedIn, CEO, OldMoney
- Social/dating context: Tinder, Travel, Lifestyle
- Creative context: Cyberpunk, 90s, Editorial

### Step 4: Construct Prompt with Identity Lock

```
[Category setting and atmosphere]. [Wardrobe description]. [Lighting
setup]. [Camera and framing]. Preserve exact facial identity from the
reference image -- maintain all original facial proportions, bone
structure, and features without modification. Shot on 85mm f/1.8,
shallow depth of field.
```

### Step 5: Execute

Use the edit command with the reference image as input:

```bash
# Primary method: Flux Kontext for identity-preserving edits
orion media image edit --input reference.jpg --prompt "[constructed prompt]" --provider flux-kontext

# Alternative: Gemini native edit (good identity preservation)
orion media image edit --input reference.jpg --instruction "[constructed prompt]"
```

## Full Example Prompts

### LinkedIn Professional

```
Professional studio headshot. Clean neutral gray backdrop. Wearing a
well-fitted navy blazer over a crisp white collared shirt. Soft diffused
studio lighting with white fill from the front, subtle catchlight in
eyes. Framing: head and shoulders, slight three-quarter angle. Expression:
confident and approachable with a natural slight smile. Preserve exact
facial identity from the reference image. Shot on 85mm f/1.8 portrait
lens. Negative: different person, altered face, changed facial features,
generic face, beautified face, plastic skin
```

### Cyberpunk

```
Standing in a rain-soaked neon-lit alley at night. Wearing a matte black
leather jacket with subtle tech detailing, collar turned up. Magenta and
cyan neon signs reflect off wet pavement. Hard rim lighting from neon
sources, face half-lit in blue, deep shadows on opposite side. Medium
shot, waist up, looking directly at camera with an intense steady gaze.
Preserve exact facial identity from the reference image. Cinematic color
grading, anamorphic bokeh from background neon. Negative: different
person, altered face, changed facial features, generic face, plastic skin
```

## Guardrails

1. Identity fidelity is ALWAYS the highest priority -- never sacrifice it for style
2. If a generation shows identity drift (different person), re-run with stronger identity lock language
3. One image per generation call -- batch calls cause cross-contamination between styles
4. Always use the edit command with the reference as input, never generate from text alone
5. For maximum identity fidelity, use `--provider flux-kontext` which is optimized for reference-based generation
