# Beauty Macro Style

Extreme close-up photography focusing on skin texture, pores, and micro-details.

## Required JSON Structure

```json
{
  "scene": {
    "type": "macro_beauty_editorial",
    "environment": { ... }
  },
  "subject": {
    "type": "model",
    "pose": "...",
    "visibility": { ... },
    "skin": {
      "texture_detail": { ... },
      "surface": { ... }
    }
  },
  "composition": {
    "framing": "extreme close-up macro crop",
    "focus_area": "...",
    "crop_rules": { ... }
  },
  "lighting": { ... },
  "camera": {
    "lens": "100mm macro",
    "aperture": "f/8",
    "focus": "razor-sharp on skin surface"
  },
  "resolution": { ... },
  "negative_prompt": [ ... ]
}
```

## Key Elements

### Skin Texture Detail
```json
"texture_detail": {
  "pores": "clearly visible, realistic size variation",
  "micro_texture": "fine skin grain preserved",
  "imperfections": "natural blemishes, subtle redness, unevenness retained",
  "facial_hair": "light stubble visible under skin surface"
}
```

### Surface Properties
```json
"surface": {
  "finish": "wet, dewy, high-moisture sheen",
  "water_elements": "tiny water droplets and condensation beads"
}
```

### Visibility Rules
```json
"visibility": {
  "face": "partial profile only",
  "eyes": "mostly out of frame or softly closed",
  "hair": "minimal visibility"
}
```

---

## Full Example: Skincare Macro

```json
{
  "scene": {
    "type": "macro_beauty_editorial",
    "environment": {
      "background": "clean off-white / light gray studio backdrop",
      "atmosphere": "clinical, fresh, premium skincare feel"
    }
  },
  "subject": {
    "type": "male model",
    "pose": "head slightly tilted upward, jawline exposed, neck elongated",
    "expression": "neutral, relaxed",
    "visibility": {
      "face": "partial profile only",
      "eyes": "mostly out of frame or softly closed",
      "hair": "minimal visibility"
    },
    "skin": {
      "tone": "natural warm neutral",
      "condition": "freshly hydrated",
      "texture_detail": {
        "pores": "clearly visible, realistic size variation",
        "micro_texture": "fine skin grain preserved",
        "imperfections": "natural blemishes, subtle redness, unevenness retained",
        "facial_hair": "light stubble visible under skin surface"
      },
      "surface": {
        "finish": "wet, dewy, high-moisture sheen",
        "water_elements": "tiny water droplets and condensation beads across face and neck"
      }
    }
  },
  "composition": {
    "framing": "extreme close-up macro crop",
    "focus_area": "jawline, cheek, neck transition",
    "crop_rules": {
      "top": "cuts above eyes",
      "bottom": "extends to upper chest",
      "sides": "tight facial profile crop"
    }
  },
  "lighting": {
    "setup": "macro beauty lighting",
    "key_light": "large soft light from side-front",
    "fill_light": "minimal fill to preserve depth",
    "highlight_behavior": "strong specular highlights on wet skin",
    "shadow_behavior": "soft but defined shadow roll-off",
    "avoid": "flat lighting"
  },
  "camera": {
    "lens": "100mm macro",
    "aperture": "f/8",
    "focus": "razor-sharp on skin surface",
    "depth_of_field": "shallow but controlled",
    "capture_style": "texture-first, zero diffusion"
  },
  "style": [
    "ultra photorealistic",
    "high-end skincare campaign",
    "macro dermatological realism",
    "texture-forward beauty editorial",
    "no retouching aesthetic"
  ],
  "resolution": {
    "quality": "ultra high resolution",
    "detail_level": "8k+",
    "clarity": "maximum micro-detail",
    "noise": "natural sensor grain only"
  },
  "negative_prompt": [
    "skin smoothing",
    "beauty blur",
    "airbrushed skin",
    "wax skin",
    "plastic look",
    "CGI",
    "stylized lighting",
    "makeup",
    "heavy color grading",
    "portrait lens compression",
    "low resolution",
    "oversharpen halos"
  ]
}
```

---

## Use Cases

- Skincare product campaigns
- Dermatology/medical aesthetics
- Texture studies
- Hydration product marketing
- Men's grooming
