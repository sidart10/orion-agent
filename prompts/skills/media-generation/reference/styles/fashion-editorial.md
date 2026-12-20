# Fashion Editorial Style

High-end fashion photography featuring models with detailed wardrobe and environment.

## Required JSON Structure

```json
{
  "subject": "female/male fashion model in [setting]",
  "composition": {
    "camera_angle": "...",
    "framing": "full body | medium shot",
    "pose": {
      "position": "...",
      "legs": "...",
      "arms": "...",
      "body_language": "..."
    }
  },
  "character": {
    "gender": "...",
    "age_range": "...",
    "skin": { ... },
    "expression": { ... },
    "hair": { ... },
    "makeup": { ... }
  },
  "wardrobe": {
    "outfit": { ... },
    "boots/shoes": { ... },
    "accessories": { ... }
  },
  "environment": {
    "setting": "...",
    "ground": "...",
    "furniture": { ... }
  },
  "lighting": { ... },
  "aesthetic": { ... },
  "image_quality": { ... },
  "restrictions": { ... }
}
```

## Key Elements

### Character Definition
```json
"character": {
  "gender": "female",
  "age_range": "mid to late 20s",
  "appearance": "beautiful, natural, confident, high-fashion",
  "skin": {
    "tone": "light to medium skin tone with warm undertones",
    "texture": "highly realistic skin with visible pores, subtle natural imperfections",
    "finish": "healthy glow, no over-smoothing, realistic light interaction"
  },
  "expression": {
    "mood": "cool, composed, subtly alluring",
    "details": "neutral lips, relaxed jaw, calm confident gaze"
  }
}
```

### Wardrobe Detail
```json
"wardrobe": {
  "outfit": {
    "type": "full-body winter knit or fitted thermal set",
    "color": "deep festive red",
    "fit": "body-hugging, elegant, accentuating natural curves",
    "material": "soft knit or stretch fabric with visible weave texture"
  },
  "boots": {
    "type": "winter boots",
    "color": "matching red",
    "material": "soft suede-like texture",
    "details": "minimal design, no logos or text"
  }
}
```

---

## Full Example: Winter Fashion

```json
{
  "subject": "female fashion model lounging outdoors in a winter fashion editorial",
  "composition": {
    "camera_angle": "slightly elevated front angle",
    "framing": "full body shot",
    "pose": {
      "position": "reclining on a folding lounge chair",
      "legs": "legs extended and crossed casually at the ankles",
      "arms": "one arm resting on the chair, the other relaxed near the waist",
      "body_language": "effortless, confident, relaxed luxury"
    },
    "focus": "sharp focus on model, outfit, and skin texture",
    "depth_of_field": "moderate depth of field, background remains readable"
  },
  "character": {
    "gender": "female",
    "age_range": "mid to late 20s",
    "appearance": "beautiful, natural, confident, high-fashion",
    "skin": {
      "tone": "light to medium skin tone with warm undertones",
      "texture": "highly realistic skin with visible pores, subtle natural imperfections",
      "finish": "healthy glow, no over-smoothing, realistic light interaction"
    },
    "expression": {
      "mood": "cool, composed, subtly alluring",
      "details": "neutral lips, relaxed jaw, calm confident gaze"
    },
    "hair": {
      "color": "dark brown",
      "style": "loose hair tucked behind shoulders",
      "texture": "natural strands with realistic shine"
    },
    "makeup": {
      "base": "natural complexion makeup enhancing real skin texture",
      "eyes": "minimal eye makeup, clean lashes",
      "cheeks": "soft natural warmth",
      "lips": "natural satin finish, no heavy gloss"
    },
    "accessories": {
      "eyewear": "minimal black sunglasses with no logos"
    }
  },
  "wardrobe": {
    "outfit": {
      "type": "full-body winter knit or fitted thermal set",
      "color": "deep festive red",
      "fit": "body-hugging, elegant, accentuating natural curves",
      "material": "soft knit or stretch fabric with visible weave texture"
    },
    "boots": {
      "type": "winter boots",
      "color": "matching red",
      "material": "soft suede-like texture",
      "details": "minimal design, no logos or text"
    },
    "outerwear_detail": {
      "type": "faux fur throw or trim",
      "color": "soft cream white",
      "material": "plush faux fur with visible fibers"
    }
  },
  "environment": {
    "setting": "snow-covered outdoor terrace or ski resort lounge",
    "ground": "natural snow with realistic compression and footprints",
    "furniture": {
      "type": "folding lounge chairs",
      "color": "red fabric with neutral metal frame",
      "branding": "none"
    }
  },
  "lighting": {
    "style": "natural winter daylight",
    "key_light": "soft sunlight reflecting off snow",
    "fill_light": "ambient snow bounce light filling shadows naturally",
    "shadow_quality": "soft, realistic shadows beneath chair and boots"
  },
  "aesthetic": {
    "theme": "luxury winter fashion editorial",
    "mood": "cool, confident, relaxed, subtly sexy",
    "style": "editorial ski-lounge photography",
    "color_palette": [
      "deep red",
      "snow white",
      "neutral skin tones"
    ]
  },
  "image_quality": {
    "resolution": "ultra high resolution",
    "photorealism": "very high",
    "detail_level": "extreme detail in skin, fabric weave, snow texture, and shadows",
    "noise": "none",
    "sharpness": "tack sharp subject with natural tonal transitions"
  },
  "restrictions": {
    "no_branding": true,
    "no_logos": true,
    "no_text": true,
    "no_cartoon_style": true,
    "no_plastic_skin": true,
    "no_over_smoothing": true
  }
}
```

---

## Use Cases

- Fashion campaigns
- Seasonal collections (winter, summer)
- Luxury brand imagery
- Editorial spreads
- Lifestyle fashion
