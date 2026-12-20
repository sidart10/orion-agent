# Commercial Style

Product + model interaction with oversized or hero product placement.

## Required JSON Structure

```json
{
  "subject": "model interacting with oversized product",
  "character": {
    "gender": "...",
    "body_type": "...",
    "skin_tone": "...",
    "expression": "...",
    "pose": "..."
  },
  "wardrobe": { ... },
  "hero_product": {
    "brand": "...",
    "product_name": "...",
    "scale": "extreme oversized | human-sized",
    "design": { ... },
    "interaction": "..."
  },
  "environment": { ... },
  "lighting": { ... },
  "camera": { ... },
  "render_style": { ... },
  "style_tags": [ ... ]
}
```

## Key Elements

### Hero Product Definition
```json
"hero_product": {
  "brand": "Fenty Beauty",
  "product_name": "Gloss Bomb Lip Luminizer",
  "product_state": "closed, cap attached, realistic retail form",
  "scale": "extreme oversized, towering, significantly larger than the model's torso",
  "relative_size": "lip gloss height equals or exceeds model shoulder height",
  "design": {
    "form": "classic rectangular lip gloss tube",
    "cap": "signature metallic Fenty cap, attached",
    "material": "clear acrylic tube with visible gloss volume",
    "finish": "realistic cosmetic gloss shine, smooth surface",
    "color": "rich cherry-red gloss",
    "branding": "FENTY BEAUTY text clearly visible and correctly proportioned"
  },
  "interaction": "model naturally leans her elbow and forearm on the giant lip gloss as if it were furniture",
  "restrictions": [
    "no stack",
    "no layered product",
    "no exploded view",
    "no sculptural abstraction",
    "single gloss only"
  ]
}
```

### Model Interaction
- Natural pose interacting with oversized product
- Product as furniture/prop
- Maintains scale believability

---

## Full Example: Fenty Campaign

```json
{
  "subject": "fashion model leaning against a massively oversized beauty product",
  "character": {
    "gender": "female",
    "age_range": "early 20s",
    "body_type": "slim, athletic",
    "skin_tone": "light natural skin tone",
    "hair": "dark brown hair in a high ponytail with loose front strands",
    "face_structure": "soft jawline, refined nose, expressive eyes",
    "expression": "confident, thoughtful, editorial gaze",
    "pose": "upper body relaxed, elbow resting on product, fingers near lips"
  },
  "wardrobe": {
    "top": "black cropped zip-up hoodie",
    "bottom": "minimal white briefs",
    "socks": "white crew socks",
    "shoes": "black prada loafer",
    "style": "clean fashion editorial, sporty minimal"
  },
  "hero_product": {
    "brand": "Fenty Beauty",
    "product_name": "Gloss Bomb Lip Luminizer",
    "product_state": "closed, cap attached, realistic retail form",
    "scale": "extreme oversized, towering, significantly larger than the model's torso",
    "relative_size": "lip gloss height equals or exceeds model shoulder height",
    "design": {
      "form": "classic rectangular lip gloss tube",
      "cap": "signature metallic Fenty cap, attached",
      "material": "clear acrylic tube with visible gloss volume",
      "finish": "realistic cosmetic gloss shine, smooth surface",
      "color": "rich cherry-red gloss",
      "branding": "FENTY BEAUTY text clearly visible and correctly proportioned"
    },
    "interaction": "model naturally leans her elbow and forearm on the giant lip gloss as if it were furniture",
    "restrictions": [
      "no stack",
      "no layered product",
      "no exploded view",
      "no sculptural abstraction",
      "single gloss only"
    ]
  },
  "environment": {
    "location": "studio",
    "background": "neutral warm beige backdrop",
    "floor": "seamless studio floor",
    "vibe": "luxury beauty campaign, minimal and clean"
  },
  "lighting": {
    "type": "soft editorial studio lighting",
    "emphasis": "subtle highlights on model's face and strong specular shine on gloss tube",
    "shadows": "controlled and soft"
  },
  "camera": {
    "shot_type": "medium-close fashion editorial",
    "framing": "model's face and upper body dominant, product still visibly massive",
    "lens": "50mm",
    "focus": "tack-sharp face, sharp product edges"
  },
  "render_style": {
    "photorealism": "very high",
    "priority": "model realism first, product scale second",
    "texture_accuracy": "realistic skin pores, fabric folds, cosmetic plastic reflections"
  },
  "style_tags": [
    "fenty beauty campaign",
    "hero product scale",
    "beauty editorial",
    "model-driven composition",
    "photorealistic",
    "luxury advertising"
  ]
}
```

---

## Use Cases

- Beauty brand campaigns
- Product launches
- Hero product advertising
- Scale play / surrealist commercial
- Luxury cosmetics marketing
