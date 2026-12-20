# Creative Brief: Reasoning-Driven Image Generation

The anti-keyword-soup approach to AI image prompting. Modern models (Gemini 3, Flux) parse full sentences and understand spatial relationships, physics, and narrative context. Keyword lists waste that capability.

## The Prompt Formula

Every strong prompt has six components. Order matters -- the model weights earlier information more heavily.

| Component | Purpose | Example |
|-----------|---------|---------|
| Subject | The primary entity, described with specificity | "A stoic robot barista with exposed copper wiring and glass chest cavity revealing spinning gears" |
| Action | Dynamic interaction, not static posing | "Pouring a latte art leaf with mechanical precision, steam curling from the cup" |
| Context | Environment, atmosphere, time of day | "Inside a neon-lit cyberpunk cafe at midnight, rain streaking the floor-to-ceiling windows" |
| Composition | Camera angle, lens, framing | "Close-up, 85mm portrait lens, f/1.8 aperture, subject fills two-thirds of frame" |
| Lighting | Mood, direction, quality of light | "Volumetric blue rim light from the left, warm amber cafe glow from overhead pendants" |
| Style | Aesthetic anchor that unifies the image | "Cinematic, photorealistic, production-grade color grading" |

## Prompt Construction Rules

### Rule 1: No Keyword Soup

Remove every occurrence of "8k, masterpiece, ultra-detailed, best quality, trending on artstation." These are remnants of older diffusion model prompting and add nothing to modern models. They consume tokens and dilute actual scene description.

```
WRONG:
"Robot barista, cyberpunk cafe, neon, 8k, masterpiece, ultra-detailed,
best quality, cinematic lighting, trending on artstation, professional"

RIGHT:
"A stoic robot barista with exposed copper wiring pours a latte art leaf
inside a neon-lit cyberpunk cafe at midnight. Volumetric blue rim light
from the left, warm amber cafe glow from pendants above. Close-up on
85mm f/1.8, shallow depth of field blurring the rain-streaked windows
behind. Cinematic color grading with teal-and-orange palette."
```

### Rule 2: Describe Physical Interactions

The model understands physics when you describe it. Specify how elements interact -- light hitting surfaces, reflections, shadows, material responses.

```
WRONG: "crystal cave, reflections, glowing"

RIGHT: "Light from the crystal shards casts caustic rainbow patterns
across the obsidian floor. The largest crystal cluster catches direct
sunlight from the cave mouth, creating subsurface scattering that makes
the interior glow amber and rose."
```

### Rule 3: Full Sentences, Not Fragments

The model parses grammatical relationships. "Water reflecting the sunset" tells it WHERE the reflection is and WHAT it reflects. The fragment "water, reflection, sunset" does not.

```
WRONG: "forest, fog, morning, deer, sunbeams"

RIGHT: "A young deer stands motionless at the edge of a misty pine forest
at dawn. Shafts of warm sunlight cut diagonally through the fog between
the tree trunks, catching moisture particles in the air. The deer's breath
is visible as a faint plume in the cold morning air."
```

### Rule 4: Text Precision

When the image must contain readable text, use explicit double-quote notation and describe the typography.

```
"A weathered wooden sign reads 'OPEN 24/7' in hand-painted serif
lettering, white paint slightly chipped. Below it, smaller text reads
'Est. 1987' in italic."
```

For critical text accuracy, use Flux Kontext which is optimized for text rendering.

### Rule 5: Optical Directives

Specify lens behavior to control depth, distortion, and focus. The model understands photographic optics.

| Directive | Effect | When to Use |
|-----------|--------|-------------|
| `85mm f/1.8` | Shallow DOF, subject isolation, flattering compression | Portraits, product hero shots |
| `35mm f/2.8` | Moderate DOF, environmental context visible | Editorial, lifestyle, environmental portraits |
| `24mm f/8` | Deep DOF, everything sharp, slight barrel distortion | Architecture, landscapes, establishing shots |
| `Macro lens, 1:1 ratio` | Extreme close-up, razor-thin focus plane | Textures, small objects, food detail |
| `Anamorphic lens` | Horizontal flare streaks, oval bokeh, cinematic feel | Film stills, dramatic mood |
| `Tilt-shift` | Selective focus plane, miniature effect | Aerial views, architectural |

## Advanced Techniques

### Negative Constraint as Positive Description

Instead of listing what you do not want, describe what you DO want with enough precision that unwanted elements are excluded by implication.

```
WRONG: "no blur, no noise, no artifacts, no distortion"

RIGHT: "Tack-sharp focus on the subject's eyes, clean sensor rendering
with no visible grain, natural lens optics without chromatic aberration"
```

### Identity Consistency Across a Series

When generating multiple images of the same character or scene:

```
"Maintain consistent facial structure, eye color, and hair style across
all variations. The character has [specific details established in first
generation]. Only the environment and wardrobe change."
```

### Physics-Aware Material Description

Describe how materials interact with light for photorealistic results:

```
"The copper surface shows verdigris patina in the crevices, polished
highlights where hands frequently touch, and warm orange reflections
from the firelight. Subsurface scattering visible at the thin edges
of the wax candle. The glass goblet refracts the background into soft
inverted shapes."
```

## Model Selection

| Scenario | Command |
|----------|---------|
| General creative generation (default) | `orion media image generate --prompt "..."` |
| Production quality, thinking-enabled | `orion media image generate --prompt "..." --model pro` |
| Quick creative exploration | `orion media image generate --prompt "..." --model fast` |
| Images requiring legible text | `orion media image generate --prompt "..." --provider flux-kontext` |
| Artistic/illustration style | `orion media image generate --prompt "..." --provider ideogram-v3` |
| Batch series (sequential, same style) | `orion media image generate --prompt "..." --count 4` |

## Full Example: Complete Creative Brief

```
A weathered lighthouse keeper in her sixties stands at the top of a
spiral iron staircase inside a working lighthouse at dusk. She wears a
heavy wool peacoat over a cable-knit sweater, one hand resting on the
railing, the other holding a brass oil lamp. The massive Fresnel lens
behind her casts prismatic light patterns across the curved stone walls.
Through the glass windows, a steel-gray Atlantic ocean stretches to the
horizon under a sky of layered cumulus clouds lit pink and gold from
below. Shot on a 35mm lens at f/2.8, natural available light from the
Fresnel and the fading sky. Slight film grain, muted color palette with
desaturated blues and warm amber highlights. The mood is quiet, solitary,
and dignified.
```

This prompt works because every component serves a purpose: the subject is specific (not "old woman" but "weathered lighthouse keeper in her sixties"), the action creates narrative (holding the lamp, resting on the railing), the context is atmospheric (working lighthouse at dusk), the composition is photographic (35mm f/2.8), and the style is grounded (film grain, muted palette, specific mood words).
