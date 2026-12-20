# Cinema Director Reference

Domain expertise for translating creative intent into technical cinematographic directives for AI video generation. This guide teaches how to think like a director of photography and construct prompts that produce professional-quality cinematic video.

## Intent Mapping

Map the emotional goal of a scene to concrete technical choices before writing any prompt.

| Creative Intent | Framing | Movement | Lighting |
|:---|:---|:---|:---|
| Heroic Reveal | Low Angle / Wide | Crane Up / Orbit | Rim Lighting / High Contrast |
| Tense / Uneasy | Dutch Angle | Handheld Shake | Low Key / Harsh Shadows |
| Introspective | Close-Up | Slow Push In | Soft Rembrandt / Window Light |
| Majestic / Epic | Extreme Wide | Drone Flyover | Golden Hour / Volumetric |
| Melancholic | Profile / Medium | Slow Pull Out | Blue Hour / Desaturated |

Use this table as a starting point, then layer in environment and subject specifics.

## Prompt Construction Formula

Every video prompt should contain these elements in order:

```
[Shot Type] + [Subject/Action] + [Environment] + [Lighting] + [Camera Movement] + [Lens Effect]
```

Example applying the formula:

```
Low-angle wide shot of a lone samurai drawing his katana in a snow-covered
bamboo forest. Volumetric god rays pierce through the canopy. Slow crane up
revealing the vast mountain range behind him. Anamorphic lens flare from the
low winter sun.
```

## Physical Camera Movements

Use precise physical movement terms. Vague descriptions like "camera moves around" produce vague results.

| Movement | Physical Description | Emotional Effect |
|:---|:---|:---|
| Dolly In | Camera advances on a track toward the subject | Builds intimacy, draws viewer in |
| Dolly Out | Camera retreats on a track away from the subject | Creates distance, reveals context |
| Truck Left/Right | Lateral movement parallel to the subject | Follows action, creates parallax |
| Crane / Jib | Sweeping vertical arc from a height | Grandeur, scale, majestic reveal |
| Orbit | Circular path around a center point | Heroic emphasis, 360-degree reveal |
| Pedestal Up/Down | Vertical elevation without tilting | Shifts power dynamic |

Combine at most two movements per shot. Contradictory movements (Dolly In + Dolly Out) confuse the model.

## Lens and Optical Controls

| Technique | Description | When to Use |
|:---|:---|:---|
| Shallow DOF | Background dissolves into soft bokeh | Isolate subject, intimate portraits |
| Anamorphic | Horizontal flares, oval bokeh, 2.35:1 feel | Cinematic widescreen, epic tone |
| Rack Focus | Focus shifts between foreground and background planes | Reveal new information, redirect attention |
| Dolly Zoom | Push in + zoom out simultaneously | Vertigo, disorientation, revelation |

## Lighting Recipes

Describe lighting as physical relationships, not abstract adjectives. The model responds to physics-based descriptions.

| Recipe | Prompt Language |
|:---|:---|
| Volumetric God Rays | "Shafts of light pierce through fog, illuminating dust particles suspended in the air" |
| Teal-and-Orange Grade | "Cool teal shadows contrast with warm orange highlights on skin and metal surfaces" |
| Cyberpunk Rim Lighting | "Sharp magenta and cyan rim lights outline the subject against deep shadow" |
| Rembrandt Portrait | "Single soft light source from upper-left creates a triangle of light on the shadowed cheek" |
| Golden Hour Backlight | "Low sun behind the subject creates a warm halo, long shadows stretch toward camera" |
| Chiaroscuro | "Dramatic contrast between deep black shadow and a single harsh directional light" |

Always describe where light comes from and what it hits. "Neon reflections shimmering on rain-slicked asphalt" tells the model about source, surface, and effect in one phrase.

## Model Selection

Each provider has distinct strengths. Choose based on the shot requirements.

| Provider | Flag | Strengths | Best For |
|:---|:---|:---|:---|
| Veo | (default, no flag) | Slow aesthetic shots, lighting fidelity, atmosphere | Establishing shots, mood pieces, landscapes |
| Kling | `--provider kling` | Complex character motion, physics simulation | Fight choreography, dance, multi-character interaction |
| Hailuo | `--provider hailuo` | Good general quality (MiniMax) | Versatile shots, balanced quality/speed |
| Wan | `--provider wan` | General video generation | Quick iterations, testing compositions |

## Constraints

- Avoid complex subject transformations within a single shot (a person turning into an animal). Split into separate shots.
- Do not combine contradictory movements in one prompt.
- Prefer physically possible camera movements for a professional "film" look. A camera cannot simultaneously crane up and pedestal down.
- Keep action simple: one subject, one primary motion, one environment per shot.
- Shorter clips (3-5 seconds) produce more coherent results than longer ones.

## CLI Commands

```bash
# Default provider (Veo) -- best for slow aesthetic shots
orion media video generate --prompt "Low-angle tracking shot of a woman walking through a rain-soaked Tokyo alley at night, neon reflections on wet pavement, steam rising from a ramen stall. Anamorphic lens flare. Cinematic."

# Kling -- best for complex character motion
orion media video generate --prompt "..." --provider kling

# Animate a still image into a cinematic shot
orion media video animate --image hero.png --prompt "Slow dolly forward, shallow depth of field, golden hour backlight"
```

## Workflow

1. Identify the creative intent using the mapping table.
2. Select framing, movement, and lighting that match the intent.
3. Write the prompt using the construction formula.
4. Layer in physics-based lighting descriptions.
5. Choose the provider that matches the shot's technical demands.
6. Execute via CLI.
