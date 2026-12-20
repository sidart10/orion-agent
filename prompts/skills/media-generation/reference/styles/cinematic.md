# Cinematic Style

Movie-like visuals with dramatic lighting, epic scale, and film aesthetics. Every frame tells a story.

## Key Characteristics

- **Dramatic lighting** - Strong contrast, volumetric light, god rays
- **Film aesthetic** - Color grading, aspect ratio, grain
- **Epic scale** - Grandeur, scope, visual impact
- **Storytelling** - Emotional resonance in every frame
- **Atmosphere** - Haze, fog, dust particles for depth

---

## Required JSON Structure

```json
{
  "style": "cinematic film still | blockbuster | film noir | indie",
  "scene": {
    "setting": "epic location description",
    "time_of_day": "golden hour | blue hour | night | high noon",
    "weather": "clear | stormy | fog | rain",
    "atmosphere": "volumetric haze | dust motes | fog | smoke"
  },
  "subject": {
    "character": "description of person or focal point",
    "pose": "dynamic action | contemplative | heroic",
    "mood": "triumphant | melancholic | tense | serene"
  },
  "composition": {
    "aspect_ratio": "2.35:1 | 2.39:1 | 16:9 | 4:3",
    "framing": "rule of thirds | centered | dynamic diagonal",
    "shot_type": "wide establishing | medium | close-up",
    "depth_layers": "foreground | midground | background"
  },
  "camera": {
    "lens": "35mm anamorphic | 50mm spherical | 85mm portrait",
    "aperture": "T2.0 | T2.8 | T4.0",
    "effects": ["lens flare", "bokeh", "chromatic aberration"],
    "stabilization": "dolly | steadicam | handheld"
  },
  "lighting": {
    "key": "dramatic directional | soft diffused | natural",
    "type": "chiaroscuro | rim light | volumetric | practical",
    "direction": "backlit | side-lit | top-lit",
    "mood": "epic | intimate | mysterious | warm"
  },
  "color_grade": {
    "palette": "teal and orange | desaturated | warm golden | cold blue",
    "contrast": "high | medium | crushed blacks",
    "film_stock": "35mm grain | digital clean | vintage"
  },
  "restrictions": {
    "no_flat_lighting": true,
    "no_centered_composition": true,
    "no_stock_photo_look": true,
    "no_overexposed": true
  }
}
```

---

## Full Example: Epic Landscape

**Source pattern**: Emily's Medieval Castle and Japanese Street video prompts

```json
{
  "style": "cinematic epic landscape establishing shot",
  "scene": {
    "setting": "lone figure on mountain peak at sunset, vast valley below with distant city lights beginning to glow",
    "time_of_day": "golden hour, sun just touching horizon",
    "weather": "clear with high altitude haze",
    "atmosphere": {
      "volumetric": "god rays breaking through scattered clouds",
      "particles": "subtle dust motes in light beams",
      "depth": "atmospheric perspective on distant mountains"
    }
  },
  "subject": {
    "character": "silhouetted figure standing at cliff edge, back to camera",
    "pose": "contemplative, arms slightly raised in triumph",
    "scale": "small against vast landscape, emphasizing grandeur",
    "mood": "triumphant, awe-inspiring, emotional"
  },
  "composition": {
    "aspect_ratio": "2.35:1 widescreen",
    "framing": {
      "rule": "rule of thirds",
      "subject_position": "left third intersection",
      "horizon": "lower third for dramatic sky"
    },
    "shot_type": "wide establishing with environmental context",
    "depth_layers": {
      "foreground": "rocky cliff edge with textured stone",
      "midground": "figure silhouette against sky",
      "background": "valley, mountains, setting sun"
    },
    "leading_lines": "cliff edge draws eye to figure"
  },
  "camera": {
    "lens": "35mm anamorphic",
    "aperture": "T4.0 for deep focus",
    "focal_length_mm": 35,
    "effects": [
      "subtle anamorphic lens flare from sun",
      "horizontal bokeh streaks",
      "slight vignette"
    ],
    "height": "slightly below eye level for heroic feel",
    "stabilization": "locked tripod, steady"
  },
  "lighting": {
    "key": {
      "source": "setting sun, camera-right",
      "quality": "warm, golden, directional",
      "intensity": "strong backlight creating silhouette"
    },
    "fill": "ambient sky light, cool blue shadows",
    "rim": "golden edge light outlining figure",
    "volumetric": {
      "god_rays": "breaking through cloud gaps",
      "intensity": "visible but not overpowering"
    },
    "mood": "epic, triumphant, emotional"
  },
  "color_grade": {
    "palette": "teal and orange blockbuster",
    "shadows": "#1A3A4A teal-shifted",
    "midtones": "neutral, natural",
    "highlights": "#FF8C42 warm golden",
    "contrast": "high, crushed blacks for drama",
    "saturation": "slightly boosted on sky colors",
    "film_stock": "35mm with subtle grain"
  },
  "post_processing": {
    "grade": "teal shadows, orange highlights",
    "contrast_curve": "S-curve with lifted blacks",
    "grain": "fine 35mm film grain",
    "halation": "subtle bloom on bright highlights",
    "vignette": "gentle darkening at edges"
  },
  "restrictions": {
    "no_flat_lighting": true,
    "no_boring_composition": true,
    "no_overexposed_sky": true,
    "no_amateur_framing": true,
    "no_centered_subject": true,
    "no_clinical_look": true,
    "no_stock_photo_generic": true,
    "no_video_game_aesthetic": true
  }
}
```

---

## Full Example: Film Noir Portrait

```json
{
  "style": "film noir dramatic portrait",
  "scene": {
    "setting": "dimly lit office at night, venetian blind shadows",
    "time_of_day": "night, single desk lamp",
    "atmosphere": "cigarette smoke wisps, mysterious"
  },
  "subject": {
    "character": "detective in fedora, three-quarter profile",
    "expression": "contemplative, world-weary",
    "pose": "leaning against desk, one hand on face"
  },
  "composition": {
    "aspect_ratio": "4:3 vintage format",
    "framing": "medium close-up, negative space in shadow",
    "shot_type": "character study"
  },
  "camera": {
    "lens": "50mm spherical",
    "aperture": "T2.0",
    "effects": ["soft focus edges", "period-accurate look"]
  },
  "lighting": {
    "key": {
      "source": "single hard light through venetian blinds",
      "pattern": "horizontal stripe shadows across face",
      "direction": "camera-left, 45 degrees"
    },
    "type": "low-key, high contrast",
    "fill": "minimal, deep shadows preserved",
    "mood": "mysterious, fatalistic"
  },
  "color_grade": {
    "palette": "black and white with subtle sepia",
    "contrast": "extreme high contrast",
    "blacks": "deep, crushed",
    "highlights": "bright, slightly blown"
  },
  "restrictions": {
    "no_color": true,
    "no_flat_lighting": true,
    "no_modern_elements": true
  }
}
```

---

## Full Example: Intimate Indie Scene

```json
{
  "style": "indie film intimate character moment",
  "scene": {
    "setting": "rainy window, coffee shop interior",
    "time_of_day": "overcast afternoon",
    "atmosphere": "contemplative, quiet, gentle"
  },
  "subject": {
    "character": "young woman looking out rain-streaked window",
    "expression": "thoughtful, slightly melancholic",
    "pose": "chin resting on hand, natural and unposed"
  },
  "composition": {
    "aspect_ratio": "16:9",
    "framing": "profile, window reflections visible",
    "shot_type": "medium close-up, intimate"
  },
  "camera": {
    "lens": "35mm spherical",
    "aperture": "T1.4 for shallow depth",
    "effects": ["natural bokeh", "rain drops on glass sharp"]
  },
  "lighting": {
    "type": "natural overcast daylight",
    "key": "soft window light, diffused by clouds",
    "mood": "gentle, melancholic, intimate"
  },
  "color_grade": {
    "palette": "muted, desaturated naturals",
    "contrast": "low, soft",
    "warmth": "slightly cool, blue-grey cast"
  },
  "restrictions": {
    "no_dramatic_lighting": true,
    "no_saturated_colors": true,
    "no_posed_look": true
  }
}
```

---

## Color Grade Palettes

**Teal & Orange (Blockbuster):**

```json
{
  "shadows": "#0A3D62",
  "midtones": "#2C3E50",
  "highlights": "#FF6B35",
  "skin": "#D4A574"
}
```

**Film Noir:**

```json
{
  "black": "#0D0D0D",
  "dark_grey": "#1A1A1A",
  "highlight": "#E8E8E8",
  "accent": "#8B0000"
}
```

**Golden Hour:**

```json
{
  "warm_light": "#FFD700",
  "orange": "#FF6B35",
  "cool_shadow": "#4A5568",
  "sky": "#FF6B6B"
}
```

**Desaturated Indie:**

```json
{
  "muted_blue": "#7A8B99",
  "warm_grey": "#9B8B7A",
  "soft_white": "#E8E4E0",
  "shadow": "#4A4A4A"
}
```

---

## Aspect Ratios

| Format | Ratio | Use Case |
|--------|-------|----------|
| Anamorphic Wide | 2.35:1 | Epic landscapes, action |
| Academy Ratio | 4:3 | Vintage, intimate |
| HDTV | 16:9 | General cinematic |
| IMAX | 1.43:1 | Immersive, vertical |

---

## Restrictions (Negative Prompts)

```json
"restrictions": {
  "no_flat_lighting": true,
  "no_boring_composition": true,
  "no_overexposed": true,
  "no_washed_out": true,
  "no_amateur_framing": true,
  "no_centered_subject": true,
  "no_atmosphere_missing": true,
  "no_clinical_look": true,
  "no_video_game_screenshot": true,
  "no_stock_photo_generic": true,
  "no_dutch_angle_unless_intentional": true
}
```
