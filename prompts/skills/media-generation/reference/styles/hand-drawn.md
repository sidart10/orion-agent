# Hand-Drawn Style

Sketches, illustrations, tldraw-style diagrams, and whiteboard aesthetics with organic, human-made feel.

## Key Characteristics

- **Organic imperfection** - Lines aren't perfectly straight
- **Human touch** - Visible hand of the creator
- **Casual approachability** - Less formal, more friendly
- **Sketch aesthetics** - Marker, pencil, pen textures
- **Layer-based structure** - Build up from background to foreground

---

## Required JSON Structure

```json
{
  "style": "hand-drawn | whiteboard sketch | notebook illustration | technical drawing",
  "canvas": {
    "ratio": "4:5 | 1:1 | 16:9",
    "resolution": "1600x2000",
    "background": "cream paper | white | grid paper | kraft paper"
  },
  "palette": {
    "line_color": "#2F4F4F",
    "fill_1": "#8B7355",
    "fill_2": "#6B8E23",
    "accent": "#FF4FA3",
    "background": "#F5F5DC"
  },
  "layers": [
    {
      "type": "title | subtitle | paragraph | bullet_list | doodle | diagram",
      "content": "specific content details",
      "style": "marker | pencil | pen",
      "color": "palette reference"
    }
  ],
  "aesthetic": {
    "line_quality": "organic | slightly wobbly | confident strokes",
    "fill_style": "marker blocks | pencil shading | cross-hatch",
    "annotations": "hand-written labels | arrows | callouts"
  },
  "restrictions": {
    "no_perfect_geometry": true,
    "no_computer_generated_look": true,
    "no_gradients": true,
    "no_photorealistic": true
  }
}
```

---

## Full Example: Kawaii Notebook Illustration

**Source**: Emily's `10-kawaii-cat-notebook-illustration.json`

```json
{
  "style": "hand-drawn classroom anchor chart on cream lined notebook paper with kawaii illustration, clean handwritten markers, playful doodles",
  "canvas": {
    "ratio": "4:5",
    "resolution": "1600x2000",
    "background": "cream notebook paper with blue ruled lines and faint pink margin"
  },
  "palette": {
    "teal": "#19897A",
    "green": "#2E7D32",
    "pink": "#FF4FA3",
    "blue": "#1E63FF",
    "purple": "#7E57C2",
    "black": "#0B0B0B",
    "white": "#FAFAFA"
  },
  "layers": [
    {
      "type": "title",
      "text": "JSON Prompting 101",
      "marker_color": "teal",
      "weight": "extra-bold",
      "position": "top center"
    },
    {
      "type": "paragraph",
      "text": "How to structure prompts for image generation",
      "style": "handwritten, casual",
      "position": "below title"
    },
    {
      "type": "subtitle",
      "text": "Core Fields",
      "marker_color": "green",
      "position": "left aligned"
    },
    {
      "type": "bullet_list",
      "items": [
        "Define your canvas size",
        "Set up color palette",
        "Build content in layers",
        "Add style restrictions"
      ],
      "bullet_style": "checkmarks or dots",
      "marker_color": "black"
    },
    {
      "type": "bubble_group",
      "note": "three pink cloud bubbles with simple icons inside, no text",
      "shape": "cloud",
      "count": 3,
      "stroke_color": "pink",
      "position": "right side"
    },
    {
      "type": "doodle",
      "note": "kawaii black cat sitting, no text or labels",
      "style": "rounded head, big eyes, tiny nose, small body, sitting side view, matte fill",
      "fill_color": "black",
      "no_text_on_doodle": true,
      "position": "bottom right corner"
    },
    {
      "type": "decorative",
      "note": "surreal doodle eye in corner",
      "stroke_color": "purple",
      "position": "lower-left corner"
    }
  ],
  "aesthetic": {
    "line_quality": "organic, slightly imperfect, hand-drawn feel",
    "fill_style": "flat marker fills with visible edges",
    "annotations": "hand-written in marker style",
    "overall_mood": "friendly, educational, approachable"
  },
  "restrictions": {
    "no_perfect_geometry": true,
    "no_computer_generated_look": true,
    "no_gradients": true,
    "no_photorealistic_elements": true,
    "no_sharp_vector_edges": true,
    "no_3d_effects": true,
    "no_corporate_stiff_aesthetic": true,
    "no_clip_art": true
  }
}
```

---

## Full Example: Whiteboard Diagram

```json
{
  "style": "whiteboard diagram with marker strokes, tldraw aesthetic",
  "canvas": {
    "ratio": "16:9",
    "resolution": "1920x1080",
    "background": "#FFFFFF clean whiteboard"
  },
  "palette": {
    "primary_line": "#2F4F4F",
    "box_fill": "#E8F4F8",
    "arrow": "#FF6B35",
    "highlight": "#FFE66D",
    "text": "#1A1A1A"
  },
  "layers": [
    {
      "type": "title",
      "text": "System Architecture",
      "style": "bold marker, underlined",
      "position": "top left"
    },
    {
      "type": "diagram_boxes",
      "boxes": [
        {
          "label": "Frontend",
          "shape": "rounded rectangle",
          "fill": "light blue",
          "position": "left"
        },
        {
          "label": "API",
          "shape": "rounded rectangle",
          "fill": "light green",
          "position": "center"
        },
        {
          "label": "Database",
          "shape": "cylinder sketch",
          "fill": "light orange",
          "position": "right"
        }
      ]
    },
    {
      "type": "arrows",
      "connections": [
        {
          "from": "Frontend",
          "to": "API",
          "label": "REST",
          "style": "hand-drawn arrow"
        },
        {
          "from": "API",
          "to": "Database",
          "label": "SQL",
          "style": "hand-drawn arrow"
        }
      ]
    },
    {
      "type": "annotations",
      "notes": [
        {
          "text": "React",
          "position": "near Frontend",
          "style": "small handwritten"
        }
      ]
    }
  ],
  "aesthetic": {
    "line_quality": "slightly wobbly marker strokes",
    "fill_style": "light marker fills, not solid",
    "arrows": "hand-drawn with slight curve",
    "text": "handwritten marker style"
  },
  "restrictions": {
    "no_perfect_lines": true,
    "no_computer_generated": true,
    "no_gradients": true,
    "no_drop_shadows": true
  }
}
```

---

## Full Example: Technical Pencil Sketch

```json
{
  "style": "technical pencil sketch on graph paper",
  "canvas": {
    "ratio": "1:1",
    "resolution": "1600x1600",
    "background": "light blue graph paper with 5mm grid"
  },
  "palette": {
    "pencil_dark": "#2B2B2B",
    "pencil_light": "#6B6B6B",
    "annotation_red": "#C41E3A",
    "highlight_yellow": "#FFE66D"
  },
  "layers": [
    {
      "type": "main_drawing",
      "subject": "isometric cube with internal details",
      "style": "technical pencil, cross-hatching for shading",
      "line_weight": "varied - heavier outlines, lighter details"
    },
    {
      "type": "dimensions",
      "style": "dimension lines with arrows",
      "text": "measurements in mm"
    },
    {
      "type": "annotations",
      "style": "red pencil notes",
      "content": "callouts pointing to features"
    }
  ],
  "aesthetic": {
    "line_quality": "confident pencil strokes",
    "shading": "cross-hatching, parallel lines",
    "precision": "technical but hand-drawn"
  },
  "restrictions": {
    "no_color_fills": true,
    "no_digital_effects": true,
    "no_perfect_computer_lines": true
  }
}
```

---

## Sub-Styles

### Whiteboard/tldraw

- Marker on white background
- Simple shapes, hand-written labels
- Casual annotations, arrows
- Quick sketch energy

### Technical Sketch

- Pencil or pen on paper
- More detailed, architectural feel
- Crosshatching for shading
- Blueprint-like precision

### Kawaii Illustration

- Cute, rounded characters
- Bright marker colors
- Playful doodles
- Notebook paper background

### Editorial Illustration

- More refined, polished sketch
- Character design, editorial style
- Color fills with visible strokes
- Artistic interpretation

---

## Color Palettes

**tldraw Style:**

```json
{
  "background": "#F5F5DC",
  "lines": "#2F4F4F",
  "fill_brown": "#8B7355",
  "fill_olive": "#6B8E23",
  "fill_blue": "#4682B4",
  "accent": "#CD853F"
}
```

**Pencil Sketch:**

```json
{
  "paper": "#FFFEF5",
  "graphite_dark": "#2B2B2B",
  "graphite_light": "#8B8B8B",
  "red_pencil": "#C41E3A"
}
```

**Kawaii Markers:**

```json
{
  "pink": "#FF4FA3",
  "teal": "#19897A",
  "purple": "#7E57C2",
  "yellow": "#FFE66D",
  "black": "#0B0B0B"
}
```

---

## Restrictions (Negative Prompts)

```json
"restrictions": {
  "no_perfect_geometry": true,
  "no_computer_generated": true,
  "no_sharp_vector_edges": true,
  "no_gradient_fills": true,
  "no_3d_effects": true,
  "no_photorealistic": true,
  "no_cgi": true,
  "no_corporate_stiff": true,
  "no_clip_art": true,
  "no_stock_illustration": true
}
```
