# Product Style

Product photography with hand/model interaction - cosmetics, beauty, luxury items.

## Required JSON Structure

```json
{
  "subject": "product shot description",
  "composition": {
    "camera_angle": "close-up | macro | 45-degree",
    "framing": "product centered | hand holding",
    "orientation": "vertical | horizontal",
    "focus": "sharp focus on product and details",
    "depth_of_field": "shallow with smooth falloff"
  },
  "character": {
    "hand": {
      "skin_tone": "...",
      "skin_texture": "...",
      "pose": "..."
    },
    "nails": {
      "length": "...",
      "shape": "...",
      "color": "...",
      "finish": "..."
    }
  },
  "product": {
    "type": "...",
    "branding": "no brand | brand name",
    "color": "...",
    "finish": "...",
    "design": "..."
  },
  "environment": { ... },
  "lighting": { ... },
  "aesthetic": { ... },
  "image_quality": { ... },
  "restrictions": { ... }
}
```

## Key Elements

### Hand Detail
```json
"hand": {
  "skin_tone": "light to medium warm skin tone",
  "skin_texture": "highly realistic skin with visible pores, fine lines, natural softness",
  "finish": "clean, healthy glow with subtle specular highlights",
  "pose": "relaxed yet elegant grip, fingers gently curved around the product"
}
```

### Nail Specification
```json
"nails": {
  "length": "short to medium",
  "shape": "soft almond",
  "color": "classic glossy red",
  "finish": "high-shine lacquer with realistic reflections",
  "manicure": "perfectly groomed, elegant and charming"
}
```

### Product Definition
```json
"product": {
  "type": "lip gloss",
  "branding": "no brand, no text, no logos",
  "color": "rich red",
  "finish": "high-gloss plastic tube with smooth reflections",
  "design": "minimal, clean cosmetic packaging",
  "cap": "matching red cap with seamless closure",
  "scale": "realistic hand-held size"
}
```

---

## Full Example: Lip Gloss Hand

```json
{
  "subject": "aesthetic beauty product shot featuring a female hand holding lip gloss",
  "composition": {
    "camera_angle": "close-up product-focused shot",
    "framing": "hand and product centered, cropped at wrist",
    "orientation": "vertical editorial composition",
    "focus": "sharp focus on hand, nails, and lip gloss tube",
    "depth_of_field": "shallow depth of field with smooth background falloff"
  },
  "character": {
    "gender": "female",
    "age_range": "early 20s",
    "hand": {
      "skin_tone": "light to medium warm skin tone",
      "skin_texture": "highly realistic skin with visible pores, fine lines, natural softness",
      "finish": "clean, healthy glow with subtle specular highlights",
      "pose": "relaxed yet elegant grip, fingers gently curved around the product"
    },
    "nails": {
      "length": "short to medium",
      "shape": "soft almond",
      "color": "classic glossy red",
      "finish": "high-shine lacquer with realistic reflections",
      "manicure": "perfectly groomed, elegant and charming"
    }
  },
  "wardrobe": {
    "sleeve": {
      "type": "festive garment sleeve",
      "color": "deep Christmas red",
      "trim": "soft white faux fur cuff",
      "material": "luxury fabric with visible fibers",
      "note": "no gloves, bare hand visible"
    }
  },
  "product": {
    "type": "lip gloss",
    "branding": "no brand, no text, no logos",
    "color": "rich red",
    "finish": "high-gloss plastic tube with smooth reflections",
    "design": "minimal, clean cosmetic packaging",
    "cap": "matching red cap with seamless closure",
    "scale": "realistic hand-held size"
  },
  "environment": {
    "background": {
      "type": "studio backdrop",
      "color": "soft neutral beige / warm off-white",
      "texture": "smooth seamless surface with no visible noise"
    }
  },
  "lighting": {
    "style": "luxury beauty product lighting",
    "key_light": "soft directional key light highlighting nails and product",
    "fill_light": "gentle fill preserving skin texture",
    "shadow_quality": "soft, natural shadows beneath fingers",
    "reflection_control": "clean highlights on lip gloss tube and nail polish"
  },
  "aesthetic": {
    "theme": "Christmas beauty campaign",
    "mood": "elegant, festive, minimal, premium",
    "color_palette": [
      "classic red",
      "soft white",
      "warm neutrals"
    ],
    "style": "high-end cosmetic advertising"
  },
  "image_quality": {
    "resolution": "ultra high resolution",
    "photorealism": "extreme",
    "detail_level": "maximum detail in skin, nails, fabric fibers, and reflections",
    "noise": "none",
    "sharpness": "tack sharp subject with smooth tonal transitions"
  },
  "restrictions": {
    "no_branding": true,
    "no_text": true,
    "no_gloves": true,
    "no_cartoon_style": true,
    "no_plastic_skin": true,
    "no_over_smoothing": true
  }
}
```

---

## Use Cases

- Cosmetic product photography
- Nail polish campaigns
- Beauty accessories
- Skincare product shots
- Luxury item presentation
