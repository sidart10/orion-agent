# Logo Design Reference

Domain expertise for engineering professional-grade brand logos using AI image generation. This guide teaches how to reduce brand concepts into geometric primitives, leverage negative space, and construct prompts that produce production-ready marks.

## Logo Taxonomy

Choose the logo type before writing any prompt. Each type serves a different branding goal.

| Logo Type | Style | Best For | Primary Focus |
|:---|:---|:---|:---|
| Pictorial Mark | Symbolic | Established brands with name recognition | Iconic recognition (Apple, Twitter) |
| Abstract Mark | Geometric | Tech, modern, conceptual brands | Conveying a concept or feeling |
| Lettermark / Monogram | Typographic | Brands with long names | Initials and font craftsmanship |
| Emblem | Traditional | Institutions, cafes, heritage brands | Detail, badge, seal aesthetic |
| Mascot | Character-based | Communities, gaming, food brands | Personality and approachability |

## Prompt Construction Protocol

Every logo prompt must follow these four principles in order.

### 1. Primitive Focus

Reduce the brand concept to its geometric essence. The best logos are built from circles, squares, and triangles.

```
WRONG: "A logo for a tech company that does cloud computing"
RIGHT: "A minimalist geometric mark: two overlapping circles forming a cloud silhouette,
        constructed from clean arcs, solid navy blue on white background"
```

### 2. Negative Space

Explicitly instruct the model to embed secondary meaning through empty space. This is what separates amateur logos from professional ones.

```
"The negative space between the two letterforms creates an upward arrow,
suggesting growth and forward momentum"

"The white space inside the owl's body forms the silhouette of an open book"
```

### 3. Production Constraints

AI models default to decorative, illustrative output. Override this with strict constraints.

- Solid colors only. No gradients, no 3D effects, no photorealistic textures.
- Monochromatic or dual-tone palette maximum.
- Flat design. No drop shadows, no bevels, no embossing.
- Clean geometric sans-serif typography (Gotham, Futura, Helvetica style).

### 4. Centered Composition

Always specify isolation and centering for scalable output.

```
"Perfectly centered on a solid white background, isolated mark with no
surrounding elements, no mockups, no context objects"
```

## Prompt Template

```
[Logo type] for [brand name]. [Geometric description of the mark using primitive shapes].
[Negative space instruction if applicable]. [Color specification -- max 2 colors].
Clean geometric sans-serif wordmark below the symbol. Flat design, solid colors only,
no gradients, no 3D effects. Perfectly centered on solid white background, isolated.
```

### Example Prompts

**Abstract Mark (Fintech)**
```
Minimalist abstract mark for "Aura". A geometric shield constructed from two
overlapping triangles, the negative space between them forming a subtle keyhole.
Solid black and gold dual-tone. Clean geometric sans-serif wordmark "AURA" below.
Flat design, no gradients. Centered on solid white background.
```

**Pictorial Mark (Nature Brand)**
```
Pictorial mark for "Canopy". A single tree silhouette reduced to its simplest
geometric form -- a circle atop a narrow rectangle. The negative space within the
crown forms a bird in flight. Solid forest green, monochromatic. Wordmark "CANOPY"
in clean sans-serif below. Flat design. Isolated on white background.
```

**Lettermark (Agency)**
```
Lettermark monogram for "Barrett & Shaw". Interlocking uppercase B and S constructed
from uniform-weight geometric strokes. The overlap creates a clean intersection,
not a tangled mess. Solid black on white background. No additional elements.
Perfectly centered, isolated.
```

## Branding Directives

### Color Theory

- Use monochromatic (single color + white) for maximum professional weight.
- Dual-tone maximum (e.g., black + gold, navy + coral). Never more than two brand colors in the mark itself.
- The logo must work in solid black on white. If it does not read in monochrome, it is too complex.

### Typography

- Pair marks with clean geometric sans-serif typefaces.
- The wordmark should feel like it belongs to the same family as the symbol -- same weight, same geometric logic.
- Avoid decorative, script, or novelty fonts unless the brand identity explicitly demands it.

### Scale Test

A good logo is legible at 16px (favicon) and at billboard scale. This means:
- No thin lines that disappear at small sizes.
- No fine detail that becomes noise when scaled down.
- Maximum 3 core geometric elements in the mark.

## Constraints

- Solid white or black background only. No textures, desks, paper, mockup scenes.
- No t-shirt mockups, business card mockups, or environmental mockups.
- No gradients, gloss, 3D effects, or photorealistic rendering.
- Maximum 3 core geometric elements in the mark.
- No thin lines that disappear at small reproduction sizes.
- For logos that include text (brand name, wordmark), use Flux or Ideogram providers -- they handle text rendering within images far more accurately than Imagen.

## Provider Selection

| Provider | Flag | Strength |
|:---|:---|:---|
| Flux Kontext | `--provider flux-kontext` | Best text rendering within logos. Use when the logo includes a wordmark or brand name. |
| Ideogram | `--provider ideogram` | Strong text rendering, good geometric precision. |
| Imagen (default) | (no flag) | Best for abstract marks without text. Weaker at rendering legible letterforms. |

## CLI Commands

```bash
# Logo with text -- use Flux for accurate wordmark rendering
orion media image generate --prompt "Minimalist abstract mark for 'Aura'. A geometric shield from two overlapping triangles, negative space forms a keyhole. Solid black and gold. Clean sans-serif wordmark 'AURA' below. Flat design, no gradients. Centered on white background." --provider flux-kontext

# Logo with text -- Ideogram alternative
orion media image generate --prompt "..." --provider ideogram

# Abstract mark without text -- default Imagen is fine
orion media image generate --prompt "Abstract geometric mark: two interlocking circles forming infinity symbol. Solid black on white. No text, no background elements."

# Generate variations
orion media image generate --prompt "..." --provider flux-kontext --count 4
```

## Workflow

1. Determine the logo type from the taxonomy table based on brand needs.
2. Reduce the concept to geometric primitives (circle, square, triangle).
3. Identify a negative space opportunity for secondary meaning.
4. Write the prompt using the template: type, geometry, negative space, color, constraints, composition.
5. Choose provider based on whether the logo includes text (Flux/Ideogram) or is symbol-only (Imagen).
6. Generate 3-4 variations and select the strongest direction.
7. Verify the result works in monochrome and at small scale.
