# Abstract Style

Artistic, conceptual, and non-literal visual expressions focused on form, color, and emotional impact.

## Key Characteristics

- **Non-representational** - Focus on form, color, movement rather than objects
- **Emotional impact** - Convey feeling over literal meaning
- **Bold choices** - Strong colors, dynamic compositions
- **Artistic techniques** - Texture, layering, gestural marks
- **Intentional composition** - Balanced chaos, purposeful arrangement

---

## Required JSON Structure

```json
{
  "style": "abstract expressionist | geometric abstract | minimalist abstract | fluid art",
  "concept": {
    "movement": "dynamic | flowing | static | explosive",
    "emotion": "energetic | serene | tension | chaos | meditative",
    "approach": "gestural | geometric | organic | structured"
  },
  "composition": {
    "balance": "asymmetric | radial | linear | scattered",
    "focal_point": "color mass | line convergence | texture contrast | void",
    "negative_space": "purposeful voids | integrated | minimal",
    "flow": "direction of visual movement"
  },
  "color_theory": {
    "scheme": "complementary | analogous | triadic | monochromatic | split-complementary",
    "dominant": "#hexcode",
    "accent": "#hexcode",
    "interaction": "tension | harmony | vibration | gradation"
  },
  "texture": {
    "technique": "gestural brush strokes | splatter | smooth gradient | impasto | drip",
    "layering": "translucent overlaps | opaque blocks | mixed media feel",
    "surface": "canvas texture | smooth | heavy paint"
  },
  "restrictions": {
    "no_recognizable_objects": true,
    "no_faces": true,
    "no_photorealistic": true,
    "no_literal_representation": true
  }
}
```

---

## Full Example: Dynamic Expressionist

```json
{
  "style": "abstract expressionist composition with dynamic energy",
  "concept": {
    "title": "Collision of Forces",
    "movement": "explosive, diagonal thrust from bottom-left to top-right",
    "emotion": "tension, energy, breakthrough",
    "approach": "gestural, spontaneous, action painting influenced"
  },
  "composition": {
    "balance": "asymmetric with weighted lower-left",
    "focal_point": {
      "location": "intersection of warm and cool masses",
      "type": "color collision creating visual tension"
    },
    "negative_space": {
      "role": "breathing room in upper right",
      "color": "near-black with subtle texture"
    },
    "flow": {
      "primary": "diagonal sweep from corner",
      "secondary": "circular motion in center mass"
    }
  },
  "color_theory": {
    "scheme": "complementary with temperature contrast",
    "palette": {
      "dominant_warm": "#FF6B35",
      "dominant_cool": "#0F3460",
      "accent_hot": "#FF2D2D",
      "accent_cold": "#00CED1",
      "neutral_dark": "#1A1A2E"
    },
    "interaction": {
      "primary": "warm-cool tension at center",
      "secondary": "value contrast creating depth"
    }
  },
  "texture": {
    "technique": {
      "primary": "bold gestural brush strokes, visible direction",
      "secondary": "splatter and drip accents",
      "tertiary": "scraped areas revealing underlayers"
    },
    "layering": {
      "method": "translucent overlaps where colors meet",
      "depth": "visible paint history, archaeological layers"
    },
    "surface": "heavy canvas texture visible through paint"
  },
  "elements": {
    "marks": [
      {
        "type": "sweeping arc",
        "color": "warm orange to red",
        "position": "lower left to center",
        "energy": "aggressive, confident"
      },
      {
        "type": "geometric intrusion",
        "color": "deep blue",
        "position": "upper right",
        "energy": "structured, opposing"
      },
      {
        "type": "splatter field",
        "color": "white and cyan",
        "position": "scattered across collision zone",
        "energy": "explosive, aftermath"
      }
    ]
  },
  "restrictions": {
    "no_recognizable_objects": true,
    "no_faces": true,
    "no_photorealistic_elements": true,
    "no_literal_representation": true,
    "no_boring_static_composition": true,
    "no_muddy_colors": true,
    "no_clip_art": true,
    "no_generic_shapes": true,
    "no_centered_symmetrical": true
  }
}
```

---

## Full Example: Meditative Minimalist

```json
{
  "style": "minimalist abstract, contemplative and serene",
  "concept": {
    "title": "Quiet Horizon",
    "movement": "static, horizontal stillness",
    "emotion": "calm, meditative, expansive",
    "approach": "reductive, essential, zen-influenced"
  },
  "composition": {
    "balance": "horizontal bands, weighted at bottom third",
    "focal_point": "subtle gradient transition zone",
    "negative_space": "dominant, 70% of canvas",
    "flow": "horizontal, slow, contemplative"
  },
  "color_theory": {
    "scheme": "analogous, muted",
    "palette": {
      "field_1": "#E8E4E0",
      "field_2": "#D4CEC8",
      "horizon": "#9B8B7A",
      "accent": "#7A8B99"
    },
    "interaction": "gentle gradation, no harsh transitions"
  },
  "texture": {
    "technique": "smooth gradients with subtle paper texture",
    "layering": "transparent washes",
    "surface": "soft, matte, quiet"
  },
  "restrictions": {
    "no_bright_colors": true,
    "no_hard_edges": true,
    "no_busy_composition": true,
    "no_recognizable_forms": true
  }
}
```

---

## Full Example: Geometric Abstract

```json
{
  "style": "geometric abstract, Bauhaus influenced",
  "concept": {
    "movement": "structured, rhythmic",
    "emotion": "ordered, playful, intellectual",
    "approach": "geometric, mathematical, precise"
  },
  "composition": {
    "balance": "asymmetric grid",
    "focal_point": "overlapping shapes creating depth",
    "structure": "grid-based with intentional breaks"
  },
  "color_theory": {
    "scheme": "primary colors with neutrals",
    "palette": {
      "red": "#E53935",
      "blue": "#1E88E5",
      "yellow": "#FDD835",
      "black": "#212121",
      "white": "#FAFAFA"
    },
    "interaction": "bold contrast, flat color fields"
  },
  "shapes": {
    "primary": ["circles", "rectangles", "triangles"],
    "arrangement": "overlapping with transparency",
    "edges": "hard, clean, defined"
  },
  "restrictions": {
    "no_organic_shapes": true,
    "no_gradients": true,
    "no_texture": true,
    "no_representational_elements": true
  }
}
```

---

## Color Palettes

**Bold/Vibrant:**

```json
{
  "red": "#FF6B6B",
  "teal": "#4ECDC4",
  "yellow": "#FFE66D",
  "navy": "#2C3E50"
}
```

**Muted/Earthy:**

```json
{
  "brown": "#A67C52",
  "olive": "#8B9A6E",
  "sand": "#C4A77D",
  "slate": "#5D5C61"
}
```

**Monochromatic Drama:**

```json
{
  "deep": "#1A1A2E",
  "mid": "#16213E",
  "light": "#0F3460",
  "accent": "#E94560"
}
```

**Cool Tension:**

```json
{
  "ice_blue": "#A8D8EA",
  "deep_blue": "#0F3460",
  "violet": "#7B68EE",
  "accent_warm": "#FF6B35"
}
```

---

## Movement Types

| Type | Description | Use When |
|------|-------------|----------|
| **Dynamic** | Diagonal, explosive, action | Energy, tension, breakthrough |
| **Flowing** | Curved, organic, continuous | Grace, fluidity, meditation |
| **Static** | Horizontal, grounded, stable | Calm, contemplation, rest |
| **Radial** | Emanating from center | Focus, expansion, mandala |
| **Scattered** | Random, chaotic, distributed | Chaos, freedom, spontaneity |

---

## Restrictions (Negative Prompts)

```json
"restrictions": {
  "no_photorealistic": true,
  "no_literal_representation": true,
  "no_recognizable_objects": true,
  "no_faces": true,
  "no_boring_static_composition": true,
  "no_muddy_colors": true,
  "no_dull_palette": true,
  "no_clip_art": true,
  "no_generic_shapes": true,
  "no_centered_symmetrical_unless_intentional": true,
  "no_gradient_only": true
}
```
