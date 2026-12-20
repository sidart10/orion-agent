# Portrait Style

Professional headshots, face photography, and personalized images with emphasis on authentic expression and flattering lighting.

## Key Characteristics

- **Face as focal point** - Eyes sharp, expression clear
- **Professional lighting** - Studio or natural, always flattering
- **Clean backgrounds** - Solid colors or soft blur
- **Confidence and approachability** - Professional but warm

---

## Sid LoRA Model

For personalized Sid images, use the FAL LoRA model:

**Trigger word:** `SIDAI`

**LoRA path:** `https://v3b.fal.media/files/b/zebra/Jujtmkl_X-v5x0KxjM3gm_pytorch_lora_weights.safetensors`

**Settings:**
- Scale: 1.0
- Guidance: 3.5
- Steps: 28

**Example trigger:** `"Photo of SIDAI, professional headshot..."`

---

## Required JSON Structure

```json
{
  "description": "portrait type and context",
  "subject": {
    "identity": "SIDAI | person description",
    "age_bracket": "young adult | mid 30s | etc",
    "expression": "confident | approachable | serious | warm",
    "pose": "head and shoulders | three-quarter | full body",
    "gaze": "direct to camera | slightly off-camera"
  },
  "camera": {
    "lens": "85mm portrait | 50mm | 105mm",
    "aperture": "f/1.8 | f/2.0 | f/2.8",
    "focus_mode": "Eye-AF | manual eye focus",
    "framing": "head and shoulders | tight crop"
  },
  "lighting": {
    "type": "studio softbox | natural window | Rembrandt",
    "key_light": "position and modifier",
    "fill_light": "subtle bounce | reflector | none",
    "rim_light": "optional separation light",
    "catchlights": "shape and position in eyes"
  },
  "environment": {
    "background": "solid color | gradient | environmental",
    "background_color": "#4A5568 | #1A202C",
    "depth_of_field": "shallow blur | completely smooth"
  },
  "post_processing": {
    "style": "editorial retouch | natural | fine art",
    "skin_texture": "preserved | light smoothing",
    "contrast": "medium | high | low",
    "color_grade": "neutral | warm | cool"
  },
  "aesthetic_reference": {
    "influences": ["photographer names"],
    "style_tags": ["style descriptors"]
  },
  "restrictions": {
    "no_distorted_face": true,
    "no_uncanny_valley": true,
    "no_plastic_skin": true,
    "no_harsh_shadows": true
  }
}
```

---

## Full Example: Professional Headshot

**Source pattern**: Emily's Editorial Red Dress Studio Portrait

```json
{
  "description": "Professional LinkedIn headshot of SIDAI, business executive aesthetic with confident but approachable expression. Clean studio setting with modern, sophisticated feel.",
  "subject": {
    "identity": "SIDAI",
    "expression": "confident, genuine smile with direct eye contact",
    "pose": {
      "type": "head and shoulders",
      "angle": "slight three-quarter turn",
      "head_tilt": "subtle, approachable",
      "shoulders": "angled away from camera for dynamic feel"
    },
    "grooming": "professional, well-groomed",
    "gaze": "direct to camera, engaging"
  },
  "wardrobe": {
    "top": "navy blazer over crisp white shirt",
    "collar": "open collar, no tie, modern professional",
    "fit": "well-tailored, shoulders clean",
    "colors": {
      "blazer": "#1E3A5F",
      "shirt": "#FFFFFF"
    }
  },
  "camera": {
    "body": "Canon EOS R5",
    "lens": "RF 85mm f/1.2L",
    "focal_length_mm": 85,
    "aperture": "f/2.0",
    "iso": 100,
    "shutter_speed": "1/200s",
    "white_balance": "5600K",
    "focus_mode": "Eye-AF, single point on near eye",
    "shooting_mode": "portrait vertical frame"
  },
  "lighting": {
    "type": "studio two-light setup",
    "key_light": {
      "source": "large softbox",
      "position": "45° camera-left, slightly above eye level",
      "modifier": "white diffusion panel",
      "intensity": "medium-high"
    },
    "fill_light": {
      "type": "white reflector",
      "position": "camera-right, below eye level",
      "ratio": "2:1 key to fill"
    },
    "rim_light": {
      "source": "strip softbox",
      "position": "behind subject camera-right",
      "intensity": "subtle edge separation"
    },
    "catchlights": "rectangular softbox reflection, 10 o'clock position"
  },
  "environment": {
    "background": "neutral gray gradient",
    "background_color": "#4A5568",
    "falloff": "darker at edges, lighter behind head",
    "depth_of_field": "subject sharp, background smooth blur"
  },
  "post_processing": {
    "style": "fine art editorial portrait retouch",
    "skin_texture": "preserved natural texture, subtle smoothing only",
    "eyes": "slight enhancement of catchlights",
    "color_grade": "neutral with warm skin tones",
    "contrast": "strong but balanced, S-curve",
    "sharpness": "high facial detail",
    "film_grain": "light analog grain",
    "output_format": "16-bit",
    "aspect_ratio": "2:3 vertical"
  },
  "aesthetic_reference": {
    "influences": ["Peter Coulson", "Lara Jade", "Lindsay Adler"],
    "style_tags": [
      "executive portrait",
      "chiaroscuro lighting",
      "editorial headshot",
      "minimalist studio",
      "fine art portraiture"
    ]
  },
  "atmosphere": {
    "emotion": "confident, approachable, professional",
    "color_tone": "neutral with subtle warmth",
    "texture_feel": "polished, modern",
    "light_behavior": "gentle falloff, soft gradient shadow"
  },
  "restrictions": {
    "no_distorted_face": true,
    "no_wrong_proportions": true,
    "no_extra_fingers": true,
    "no_missing_features": true,
    "no_uncanny_valley": true,
    "no_plastic_skin": true,
    "no_harsh_shadows": true,
    "no_busy_background": true,
    "no_awkward_pose": true,
    "no_stiff_expression": true
  }
}
```

---

## Full Example: Environmental Portrait

```json
{
  "description": "Environmental portrait of a creative professional in their workspace. Natural light from large windows, authentic setting with personality-revealing details.",
  "subject": {
    "identity": "creative professional, designer or architect",
    "age_bracket": "early 30s",
    "expression": "thoughtful, engaged with work",
    "pose": {
      "type": "three-quarter body",
      "action": "leaning on desk, reviewing work",
      "hands": "one hand on sketches, natural gesture"
    },
    "gaze": "looking at work, candid moment"
  },
  "camera": {
    "lens": "35mm f/1.4",
    "aperture": "f/2.8",
    "focus_mode": "manual, focus on face",
    "framing": "environmental, workspace visible"
  },
  "lighting": {
    "type": "natural window light",
    "key_light": "large window camera-left",
    "fill_light": "ambient room light",
    "quality": "soft, directional"
  },
  "environment": {
    "setting": "creative studio or office",
    "background": "shelves with books, design objects",
    "depth_of_field": "subject sharp, background readable but soft"
  },
  "restrictions": {
    "no_posed_look": true,
    "no_stock_photo_generic": true,
    "no_cluttered_distracting_background": true
  }
}
```

---

## Lighting Setups

| Setup | Key Light | Fill | Use Case |
|-------|-----------|------|----------|
| **Rembrandt** | 45° side, above | Minimal | Dramatic, artistic |
| **Loop** | 30° side, above | Soft reflector | Classic, flattering |
| **Butterfly** | Directly above | Below chin | Beauty, glamour |
| **Split** | 90° side | None | Dramatic, moody |
| **Broad** | Toward camera | Fill shadow side | Wider face appearance |

---

## Background Colors

**Professional Neutrals:**
```json
{
  "light_gray": "#E8E8E8",
  "medium_gray": "#4A5568",
  "dark_gray": "#2D3748",
  "charcoal": "#1A202C",
  "black": "#0D1117"
}
```

**Subtle Colors:**
```json
{
  "navy": "#1E3A5F",
  "forest": "#1D4E4E",
  "burgundy": "#4A1C2C",
  "slate_blue": "#475569"
}
```

---

## Restrictions (Negative Prompts)

```json
"restrictions": {
  "no_distorted_face": true,
  "no_wrong_proportions": true,
  "no_extra_fingers": true,
  "no_missing_features": true,
  "no_uncanny_valley": true,
  "no_plastic_skin": true,
  "no_harsh_unflattering_shadows": true,
  "no_busy_distracting_background": true,
  "no_awkward_pose": true,
  "no_stiff_expression": true,
  "no_blurry": true,
  "no_cartoon": true
}
```
