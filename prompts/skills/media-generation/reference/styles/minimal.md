# Minimal Style

Clean, simple designs with emphasis on negative space, restraint, and professional polish. Perfect for LinkedIn thought leadership content.

## Key Characteristics

- **Negative space** - Breathing room, visual rest (60-70% of canvas)
- **Limited elements** - Only essential components
- **Clean typography** - Simple, readable fonts
- **Restrained color** - 2-3 colors maximum
- **Professional polish** - High-end, sophisticated feel
- **Text limit** - 25 characters max per element (Imagen 3 limit)

---

## Required JSON Structure

```json
{
  "style": "minimal professional graphic | dark minimal | light minimal",
  "canvas": {
    "ratio": "1:1 | 4:5 | 16:9",
    "resolution": "1600x1600",
    "background": "#0B0B0B | #FFFFFF"
  },
  "layout": {
    "content_area": "30-40% of frame",
    "negative_space": "generous, intentional voids",
    "alignment": "centered | left-aligned | right-aligned",
    "margins": "wide margins on all sides"
  },
  "typography": {
    "headline": {
      "font": "bold sans-serif",
      "size": "dominant, oversized",
      "weight": "extra-bold | bold",
      "color": "high contrast with background"
    },
    "body": {
      "font": "regular sans-serif",
      "size": "readable, secondary",
      "color": "slightly muted"
    },
    "font_weights": "2 maximum",
    "text_length": "25 chars max per line"
  },
  "palette": {
    "background": "#0B0B0B",
    "text_primary": "#FFFFFF",
    "accent": "#4ADE80",
    "colors_used": "3 maximum"
  },
  "elements": {
    "shapes": "simple geometric | none",
    "decorations": "none",
    "icons": "flat, minimal if any"
  },
  "restrictions": {
    "no_clutter": true,
    "no_gradients": true,
    "no_ornate_decorations": true,
    "no_multiple_focal_points": true,
    "no_shadows": true,
    "no_3d_effects": true
  }
}
```

---

## Full Example: LinkedIn Dark Stat Card

```json
{
  "style": "dark minimal stat card for LinkedIn thought leadership",
  "canvas": {
    "ratio": "1:1",
    "resolution": "1600x1600",
    "background": "#0B0B0B"
  },
  "layout": {
    "structure": "single centered stat with supporting text",
    "content_area": "35% of frame",
    "negative_space": "65% intentional void",
    "alignment": "center-aligned vertically and horizontally",
    "visual_weight": "concentrated in center"
  },
  "content": {
    "headline": {
      "text": "67%",
      "role": "hero statistic",
      "position": "center, upper portion"
    },
    "subtext": {
      "text": "of AI projects fail",
      "role": "context for the stat",
      "position": "directly below headline"
    }
  },
  "typography": {
    "headline": {
      "font": "Inter Extra Bold or similar geometric sans",
      "size": "massive, dominates composition",
      "weight": 800,
      "color": "#FFFFFF",
      "letter_spacing": "-2%"
    },
    "subtext": {
      "font": "Inter Regular",
      "size": "medium, clearly readable",
      "weight": 400,
      "color": "#9CA3AF",
      "letter_spacing": "0"
    },
    "hierarchy": "clear 4:1 size ratio between stat and text"
  },
  "palette": {
    "background": "#0B0B0B",
    "stat": "#FFFFFF",
    "subtext": "#9CA3AF",
    "total_colors": 3
  },
  "spacing": {
    "margin_top": "30%",
    "margin_bottom": "30%",
    "margin_sides": "20%",
    "gap_headline_subtext": "16px equivalent"
  },
  "restrictions": {
    "no_decorative_elements": true,
    "no_icons": true,
    "no_borders": true,
    "no_gradients": true,
    "no_shadows": true,
    "no_textures": true,
    "no_imagery": true,
    "no_logos": true,
    "no_additional_text": true
  }
}
```

---

## Full Example: Quote Card

```json
{
  "style": "minimal quote card with single accent",
  "canvas": {
    "ratio": "1:1",
    "resolution": "1600x1600",
    "background": "#0B0B0B"
  },
  "layout": {
    "structure": "quote text with attribution",
    "content_area": "40% of frame",
    "negative_space": "60%",
    "alignment": "left-aligned with generous right margin"
  },
  "content": {
    "quote": {
      "text": "Ship fast. Learn faster.",
      "position": "center-left"
    },
    "attribution": {
      "text": "— Silicon Valley",
      "position": "below quote, indented"
    },
    "accent": {
      "element": "vertical line",
      "position": "left edge of quote",
      "color": "#4ADE80"
    }
  },
  "typography": {
    "quote": {
      "font": "serif or elegant sans",
      "size": "large but not overwhelming",
      "weight": 500,
      "color": "#FFFFFF",
      "style": "italic optional"
    },
    "attribution": {
      "font": "sans-serif",
      "size": "small",
      "weight": 400,
      "color": "#6B7280"
    }
  },
  "palette": {
    "background": "#0B0B0B",
    "quote_text": "#FFFFFF",
    "attribution": "#6B7280",
    "accent_line": "#4ADE80"
  },
  "restrictions": {
    "no_quotation_marks": true,
    "no_decorative_flourishes": true,
    "no_background_patterns": true
  }
}
```

---

## Full Example: Light Minimal

```json
{
  "style": "light minimal professional graphic",
  "canvas": {
    "ratio": "1:1",
    "resolution": "1600x1600",
    "background": "#FAFAFA"
  },
  "layout": {
    "content_area": "30%",
    "negative_space": "70%",
    "alignment": "center"
  },
  "content": {
    "headline": {
      "text": "Less is more",
      "position": "centered"
    }
  },
  "typography": {
    "headline": {
      "font": "light sans-serif",
      "size": "medium, refined",
      "weight": 300,
      "color": "#1F2937",
      "letter_spacing": "+5%"
    }
  },
  "palette": {
    "background": "#FAFAFA",
    "text": "#1F2937",
    "accent": "#3B82F6"
  },
  "restrictions": {
    "no_heavy_fonts": true,
    "no_dark_colors": true,
    "no_clutter": true
  }
}
```

---

## Sub-Styles

### Corporate Dark (LinkedIn)
- Background: `#0B0B0B` to `#1A1A1A`
- Text: `#FFFFFF`, `#E0E0E0`
- Accent: `#4ADE80` (green) or `#3B82F6` (blue)
- Feel: Executive, sophisticated

### Bright Minimal (Instagram)
- Background: `#FFFFFF`, `#FAFAFA`
- Text: `#1A1A1A`, `#333333`
- Accent: Single pop color
- Feel: Airy, open, fresh

### Swiss/Bauhaus
- Grid-based layout
- Primary colors only
- Sans-serif typography
- Geometric shapes

---

## Color Palettes

**Dark Professional:**
```json
{
  "background": "#0B0B0B",
  "surface": "#1A1A1A",
  "text_primary": "#FFFFFF",
  "text_secondary": "#9CA3AF",
  "accent_green": "#4ADE80",
  "accent_blue": "#3B82F6"
}
```

**Light Clean:**
```json
{
  "background": "#FFFFFF",
  "surface": "#F3F4F6",
  "text_primary": "#1F2937",
  "text_secondary": "#6B7280",
  "accent_coral": "#F43F5E",
  "accent_teal": "#14B8A6"
}
```

**Monochrome with Accent:**
```json
{
  "range": "#000000 to #FFFFFF",
  "accent": "#FF0000 (single color)"
}
```

---

## Restrictions (Negative Prompts)

```json
"restrictions": {
  "no_cluttered_composition": true,
  "no_busy_layouts": true,
  "no_too_many_colors": true,
  "no_rainbow": true,
  "no_ornate_decorations": true,
  "no_gradients": true,
  "no_shadows": true,
  "no_3d_effects": true,
  "no_multiple_focal_points": true,
  "no_small_cramped_text": true,
  "no_decorative_borders": true,
  "no_textures": true
}
```
