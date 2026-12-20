# Photorealistic Style

Natural, authentic photos that look like they were captured by a professional photographer with real camera equipment.

## Key Characteristics

- **Natural lighting** - Golden hour, overcast, window light
- **Real textures** - Fabric, skin, materials look authentic
- **Camera settings** - Specific focal length, aperture, depth of field
- **Environmental context** - Real locations, authentic settings
- **No AI artifacts** - Avoid plastic skin, unnatural smoothing

---

## Required JSON Structure

```json
{
  "description": "detailed scene description",
  "scene": {
    "environment": "location type and details",
    "time_of_day": "golden hour | midday | overcast | blue hour",
    "weather": "clear | overcast | rain | fog",
    "mood": "emotional tone of the image"
  },
  "subject": {
    "type": "person | object | landscape",
    "description": "detailed subject description",
    "pose": "if applicable",
    "expression": "if person"
  },
  "camera": {
    "body": "Canon EOS R5 | Sony A7IV | Nikon Z8",
    "lens": "RF 85mm f/1.2L | 50mm f/1.4 | 35mm f/2.8",
    "focal_length_mm": 85,
    "aperture": "f/2.8",
    "iso": 100,
    "shutter_speed": "1/200s",
    "white_balance": "5600K",
    "focus_mode": "Eye-AF | manual"
  },
  "lighting": {
    "type": "natural daylight | soft studio | mixed",
    "key_light": "source and direction",
    "fill_light": "bounce or ambient",
    "quality": "soft diffused | hard directional"
  },
  "aesthetic": {
    "traits": ["natural grain", "authentic textures", "realistic skin"],
    "color_grade": "neutral | warm | cool",
    "film_stock": "digital clean | 35mm grain | Kodak Portra"
  },
  "restrictions": {
    "no_cgi": true,
    "no_plastic_skin": true,
    "no_oversaturation": true,
    "no_hdr_look": true,
    "no_cartoon": true
  }
}
```

---

## Full Example: Coffee Shop Interior

**Source pattern**: Emily's 90s pool deck flash photography

```json
{
  "description": "Professional photograph of a cozy coffee shop interior in the morning. Natural light streams through large windows illuminating wooden tables and ceramic cups. A barista prepares espresso in the background while steam rises from fresh coffee.",
  "scene": {
    "environment": "artisan coffee shop with exposed brick walls and wooden furniture",
    "time_of_day": "mid-morning, 9-10am natural light",
    "weather": "clear day, soft shadows",
    "mood": "warm, inviting, artisanal"
  },
  "subject": {
    "type": "interior scene with activity",
    "focal_point": "foreground coffee cup with latte art",
    "secondary": "barista working in background, soft focus"
  },
  "camera": {
    "body": "Canon EOS R5",
    "lens": "RF 50mm f/1.8 STM",
    "focal_length_mm": 50,
    "aperture": "f/2.8",
    "iso": 400,
    "shutter_speed": "1/125s",
    "white_balance": "4800K (slightly warm)",
    "focus_mode": "single point on coffee cup"
  },
  "lighting": {
    "type": "natural window light",
    "key_light": "large windows camera-left providing soft directional light",
    "fill_light": "ambient bounce from white ceiling",
    "quality": "soft, diffused, wrapping around subjects",
    "color_temperature": "warm daylight mixed with tungsten interior"
  },
  "textures": {
    "wood": "visible grain on tables and bar",
    "ceramic": "slight glaze reflection on cups",
    "steam": "visible wisps rising from hot drinks",
    "brick": "rough texture on accent wall"
  },
  "aesthetic": {
    "traits": [
      "natural lighting with visible rays",
      "authentic material textures",
      "shallow depth of field",
      "warm color palette",
      "editorial lifestyle feel"
    ],
    "color_grade": "warm with preserved highlights, lifted shadows",
    "film_stock": "digital with subtle Kodak Portra emulation"
  },
  "composition": {
    "rule_of_thirds": "coffee cup on left third intersection",
    "depth": "foreground cup, midground tables, background bar",
    "negative_space": "breathing room around main subject"
  },
  "restrictions": {
    "no_cgi_look": true,
    "no_artificial_lighting": true,
    "no_oversaturated_colors": true,
    "no_plastic_textures": true,
    "no_hdr_overprocessed": true,
    "no_stock_photo_generic": true,
    "no_harsh_shadows": true
  }
}
```

---

## Full Example: Portrait in Natural Light

**Source pattern**: Emily's Glacial Couture editorial

```json
{
  "description": "Natural light portrait of a woman in her late 20s standing near a large window. Soft, diffused light wraps around her face creating gentle shadows. She wears a cream knit sweater and has an authentic, relaxed expression.",
  "scene": {
    "environment": "minimalist apartment with large north-facing window",
    "time_of_day": "late afternoon, overcast sky",
    "mood": "calm, intimate, authentic"
  },
  "subject": {
    "identity": "adult woman, late 20s",
    "build": "natural proportions",
    "skin": {
      "tone": "medium warm",
      "texture": "visible pores, natural imperfections preserved",
      "finish": "natural, slight dewy sheen"
    },
    "hair": {
      "color": "dark brown",
      "style": "loose waves, slightly windswept"
    },
    "expression": "gentle smile, relaxed, authentic",
    "pose": "three-quarter turn toward window, shoulders relaxed"
  },
  "wardrobe": {
    "top": "cream cable-knit sweater, oversized fit",
    "texture": "visible knit pattern, soft wool"
  },
  "camera": {
    "body": "Sony A7IV",
    "lens": "85mm f/1.4 GM",
    "focal_length_mm": 85,
    "aperture": "f/2.0",
    "iso": 200,
    "shutter_speed": "1/250s",
    "white_balance": "5200K",
    "focus_mode": "Eye-AF continuous"
  },
  "lighting": {
    "type": "natural window light only",
    "key_light": "large window camera-right, diffused by sheer curtains",
    "fill_light": "white wall bounce camera-left",
    "quality": "extremely soft, wrapping, minimal shadows",
    "catchlights": "natural window reflection in eyes"
  },
  "aesthetic": {
    "traits": [
      "skin texture preserved - pores visible",
      "natural color with slight warmth",
      "shallow depth of field",
      "soft background bokeh",
      "authentic, unposed feeling"
    ],
    "color_grade": "neutral with warm skin tones, cool shadows",
    "film_stock": "clean digital with subtle grain"
  },
  "post_processing": {
    "skin_retouch": "minimal - preserve natural texture",
    "color": "slight lift in shadows, warm midtones",
    "sharpness": "natural, no over-sharpening",
    "grain": "fine, subtle, film-like"
  },
  "restrictions": {
    "no_plastic_skin": true,
    "no_porcelain_doll_look": true,
    "no_beauty_filter_smoothing": true,
    "no_unnatural_eye_color": true,
    "no_harsh_flash": true,
    "no_studio_backdrop": true
  }
}
```

---

## Color Palette

**Warm Natural Tones:**
```json
{
  "skin_warm": "#E8D4C4",
  "wood": "#8B7355",
  "cream": "#F5F5F0",
  "shadow": "#5C4A3D"
}
```

**Cool Natural Tones:**
```json
{
  "skin_cool": "#D4C4C4",
  "stone": "#7A8B99",
  "white": "#F5F5F5",
  "shadow": "#4A5568"
}
```

---

## Camera Settings Reference

| Scene Type | Lens | Aperture | ISO | Notes |
|------------|------|----------|-----|-------|
| Portrait | 85mm | f/1.8-2.8 | 100-400 | Shallow DOF |
| Interior | 35-50mm | f/2.8-5.6 | 400-1600 | More depth |
| Product | 50-100mm | f/5.6-8 | 100-200 | Sharp throughout |
| Landscape | 24-35mm | f/8-11 | 100 | Maximum sharpness |

---

## Restrictions (Negative Prompts)

```json
"restrictions": {
  "no_cgi": true,
  "no_3d_render": true,
  "no_artificial": true,
  "no_oversaturated": true,
  "no_neon_colors": true,
  "no_plastic_skin": true,
  "no_waxy_skin": true,
  "no_cartoon": true,
  "no_illustration": true,
  "no_hdr": true,
  "no_overprocessed": true,
  "no_stock_photo_look": true
}
```
