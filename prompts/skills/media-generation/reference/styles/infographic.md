# Infographic Style

Data visualization, charts, dashboards, and statistical graphics with emphasis on accuracy and accessibility.

## Key Characteristics

- **Data accuracy** - Values must be verified and proportionally represented
- **Visual hierarchy** - Most important metrics stand out
- **WCAG accessibility** - 4.5:1 minimum contrast ratio
- **Clean layout** - Grid-based, organized structure
- **Limited text** - 25 characters max per element (Imagen 3 limit)

---

## Required JSON Structure

```json
{
  "style": "professional dashboard | infographic | data visualization",
  "canvas": {
    "ratio": "1:1 | 4:5 | 16:9",
    "resolution": "1600x1600",
    "background": "#0B0B0B | #FFFFFF"
  },
  "data_visualization": {
    "chart_type": "bar | line | donut | kpi_cards | comparison",
    "data_accuracy": {
      "values_verified": true,
      "axis_starts_at_zero": true,
      "scale_proportional": true,
      "no_truncated_axes": true
    }
  },
  "layout": {
    "grid": "2x2 | 3-column | single hero",
    "spacing": "generous padding between elements",
    "alignment": "left-aligned text, centered charts"
  },
  "typography": {
    "headline": "bold sans-serif, 48-72pt equivalent",
    "metrics": "extra-bold, oversized numbers",
    "labels": "clean, readable, 12-16pt equivalent",
    "text_length": "25 chars max per element"
  },
  "accessibility": {
    "contrast_ratio": "4.5:1 minimum",
    "colorblind_safe": true,
    "clear_labels": true,
    "no_color_only_meaning": true
  },
  "palette": {
    "background": "#0B0B0B",
    "text": "#FFFFFF",
    "primary_data": "#4ADE80",
    "secondary_data": "#3B82F6",
    "accent": "#F59E0B"
  },
  "restrictions": {
    "no_3d_charts": true,
    "no_rainbow_colors": true,
    "no_truncated_axes": true,
    "no_cluttered_layout": true,
    "no_decorative_elements": true,
    "no_pie_charts_over_5_segments": true
  }
}
```

---

## Data Accuracy Rules

**CRITICAL**: AI-generated infographics must follow these rules to avoid misleading visuals:

1. **Axis starts at zero** - Bar charts must begin at 0, not truncated
2. **Proportional scaling** - If value A is 2x value B, the bar must be 2x height
3. **Verified numbers** - Only use statistics that are verified and sourced
4. **Clear labeling** - Every data point must have a visible label
5. **No implied trends** - Don't suggest patterns that aren't in the data

---

## Chart Type Selection

| Data Type | Recommended Chart | JSON Key |
|-----------|-------------------|----------|
| Single key metric | KPI card | `kpi_card` |
| Comparison (2-5 items) | Horizontal bar | `bar_horizontal` |
| Trend over time | Line graph | `line_graph` |
| Parts of whole (2-5) | Donut chart | `donut_chart` |
| Before/After | Split comparison | `comparison_split` |

---

## Full Example: LinkedIn Stats Dashboard

```json
{
  "style": "professional LinkedIn stats dashboard for tech thought leader",
  "canvas": {
    "ratio": "1:1",
    "resolution": "1600x1600",
    "background": "#0B0B0B"
  },
  "data_visualization": {
    "type": "kpi_dashboard_with_chart",
    "layout": "2x2 grid with hero metric",
    "data_accuracy": {
      "values_verified": true,
      "axis_starts_at_zero": true,
      "scale_proportional": true,
      "no_truncated_axes": true
    },
    "elements": [
      {
        "type": "hero_kpi",
        "position": "top_center_span",
        "metric": "67%",
        "label": "AI Projects Fail",
        "color": "#F59E0B"
      },
      {
        "type": "kpi_card",
        "position": "bottom_left",
        "metric": "$4.2T",
        "label": "Market by 2030",
        "color": "#4ADE80"
      },
      {
        "type": "kpi_card",
        "position": "bottom_right",
        "metric": "3x",
        "label": "ROI Increase",
        "color": "#3B82F6"
      }
    ]
  },
  "typography": {
    "hero_metric": {
      "font": "bold sans-serif",
      "size": "massive, dominates upper half",
      "color": "#F59E0B"
    },
    "kpi_values": {
      "font": "extra-bold sans-serif",
      "size": "large, prominent",
      "color": "#FFFFFF"
    },
    "labels": {
      "font": "regular sans-serif",
      "size": "small, readable",
      "color": "#9CA3AF"
    }
  },
  "accessibility": {
    "contrast_ratio": "4.5:1 on all text",
    "colorblind_safe": true,
    "colors_used": [
      "#F59E0B (warning/attention)",
      "#4ADE80 (positive/growth)",
      "#3B82F6 (neutral/info)"
    ]
  },
  "palette": {
    "background": "#0B0B0B",
    "text_primary": "#FFFFFF",
    "text_secondary": "#9CA3AF",
    "accent_warning": "#F59E0B",
    "accent_success": "#4ADE80",
    "accent_info": "#3B82F6"
  },
  "layout": {
    "grid": "hero top, 2-column bottom",
    "padding": "generous whitespace between cards",
    "visual_hierarchy": "67% metric draws eye first, then supporting stats"
  },
  "restrictions": {
    "no_decorative_elements": true,
    "no_gradients": true,
    "no_shadows": true,
    "no_icons": true,
    "no_logos": true,
    "no_text_over_25_chars": true
  }
}
```

---

## Full Example: Bar Chart Comparison

```json
{
  "style": "horizontal bar chart comparing AI adoption rates",
  "canvas": {
    "ratio": "16:9",
    "resolution": "1920x1080",
    "background": "#FFFFFF"
  },
  "data_visualization": {
    "type": "horizontal_bar_chart",
    "data_accuracy": {
      "values_verified": true,
      "axis_starts_at_zero": true,
      "scale_proportional": true
    },
    "data": [
      { "label": "Finance", "value": 78, "color": "#4ADE80" },
      { "label": "Healthcare", "value": 62, "color": "#3B82F6" },
      { "label": "Retail", "value": 54, "color": "#8B5CF6" },
      { "label": "Manufacturing", "value": 41, "color": "#F59E0B" }
    ],
    "axis": {
      "x_label": "Adoption Rate (%)",
      "starts_at": 0,
      "ends_at": 100,
      "gridlines": "subtle gray, every 25%"
    }
  },
  "typography": {
    "title": {
      "text": "AI Adoption by Industry",
      "font": "bold sans-serif",
      "size": "large",
      "position": "top left"
    },
    "bar_labels": {
      "font": "regular sans-serif",
      "size": "medium",
      "position": "left of bars"
    },
    "value_labels": {
      "font": "bold sans-serif",
      "size": "medium",
      "position": "end of bars",
      "format": "78%"
    }
  },
  "accessibility": {
    "contrast_ratio": "4.5:1",
    "colorblind_safe": true,
    "value_labels_on_bars": true
  },
  "palette": {
    "background": "#FFFFFF",
    "text": "#1F2937",
    "gridlines": "#E5E7EB",
    "bars": ["#4ADE80", "#3B82F6", "#8B5CF6", "#F59E0B"]
  },
  "restrictions": {
    "no_3d_effects": true,
    "no_decorative_elements": true,
    "no_truncated_axis": true,
    "max_4_categories": true
  }
}
```

---

## Color Palettes

**Dark Mode (LinkedIn Professional):**
```json
{
  "background": "#0B0B0B",
  "surface": "#1A1A1A",
  "text_primary": "#FFFFFF",
  "text_secondary": "#9CA3AF",
  "success": "#4ADE80",
  "info": "#3B82F6",
  "warning": "#F59E0B",
  "error": "#EF4444"
}
```

**Light Mode (Corporate):**
```json
{
  "background": "#FFFFFF",
  "surface": "#F3F4F6",
  "text_primary": "#1F2937",
  "text_secondary": "#6B7280",
  "primary": "#2563EB",
  "secondary": "#7C3AED",
  "accent": "#059669"
}
```

**Colorblind-Safe Palette:**
```json
{
  "blue": "#0077BB",
  "orange": "#EE7733",
  "cyan": "#33BBEE",
  "magenta": "#EE3377",
  "teal": "#009988",
  "grey": "#BBBBBB"
}
```

---

## Negative Prompts (Restrictions)

```json
"restrictions": {
  "no_3d_charts": true,
  "no_rainbow_colors": true,
  "no_truncated_axes": true,
  "no_cluttered_layout": true,
  "no_decorative_elements": true,
  "no_pie_charts_over_5_segments": true,
  "no_illegible_text": true,
  "no_misaligned_elements": true,
  "no_gradients_on_data": true,
  "no_shadows_on_bars": true
}
```

---

## Use Cases

- LinkedIn thought leadership stats
- Business KPI dashboards
- Industry comparison charts
- Growth/trend visualizations
- Survey result summaries
