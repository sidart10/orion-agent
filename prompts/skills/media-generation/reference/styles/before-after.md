# Before/After Style

Split-screen comparisons showing transformation (skincare, makeup, cosmetic procedures).

## Required JSON Structure

```json
{
  "task": "photorealistic_before_after_comparison",
  "output": {
    "type": "single_image",
    "layout": "vertical_split",
    "left_panel": "BEFORE",
    "right_panel": "AFTER"
  },
  "composition": {
    "split": {
      "direction": "vertical",
      "ratio": "50/50",
      "divider": "clean_sharp_edge"
    },
    "camera_lock": true,
    "pose_lock": true
  },
  "subject": { ... },
  "before_left_state": { ... },
  "after_right_state": { ... },
  "lighting": { ... },
  "camera": { ... },
  "quality": { ... },
  "constraints": [ ... ]
}
```

## Key Elements

### Split Composition
- `direction`: vertical (left/right) or horizontal (top/bottom)
- `ratio`: 50/50 for equal comparison
- `camera_lock`: true - SAME camera position both sides
- `pose_lock`: true - SAME pose both sides

### Before/After States
- Define EACH state separately with specific details
- Use medical/technical terminology for conditions
- Maintain identity consistency

### Constraints (Critical)
- `same_camera_same_pose_same_lighting`
- `no_text_no_labels_no_watermarks`
- `no_beauty_filters`
- `no_face_shape_change`
- `maintain_identity_consistency`

---

## Full Example: Acne Transformation

```json
{
  "task": "photorealistic_before_after_comparison",
  "output": {
    "type": "single_image",
    "layout": "vertical_split",
    "left_panel": "BEFORE_ACNE",
    "right_panel": "AFTER_CLEAR",
    "text": "none"
  },
  "composition": {
    "split": {
      "direction": "vertical",
      "ratio": "50/50",
      "divider": "clean_sharp_edge"
    },
    "camera_lock": true,
    "framing": {
      "shot_type": "tight_face_closeup",
      "crop": "forehead_to_upper_chest",
      "face_scale": "identical_both_sides"
    },
    "pose": {
      "head_angle": "same_three_quarter_angle",
      "camera_height": "eye_level",
      "gaze_direction": "identical",
      "expression": "neutral_relaxed",
      "pose_lock": true
    }
  },
  "subject": {
    "identity": "same_woman",
    "gender": "female",
    "age_range": "early_20s",
    "hair": {
      "color": "light_brown_blonde",
      "style": "messy_updo_with_loose_strands",
      "locked": true
    },
    "skin_rendering": {
      "photorealism": "ultra_high",
      "texture": "real_pores_micro_details",
      "finish": "natural_skin_sheen",
      "no_plastic_skin": true
    }
  },
  "before_left_state": {
    "skin_condition": {
      "overall": "acne_affected_skin",
      "details": [
        "inflamed_red_papules",
        "small_pustules",
        "post_inflammatory_red_marks",
        "uneven_redness"
      ],
      "placement": [
        "cheek_area",
        "jawline",
        "lower_face"
      ],
      "realism_note": "medically_plausible_acne_texture"
    }
  },
  "after_right_state": {
    "skin_condition": {
      "overall": "clear_healthy_skin",
      "details": [
        "even_skin_tone",
        "no_active_acne",
        "natural_texture_visible",
        "very_subtle_freckles_optional"
      ]
    }
  },
  "lighting": {
    "type": "soft_clinical_daylight",
    "direction": "single_direction_locked",
    "softness": "very_soft_diffused",
    "intensity": "identical_both_panels",
    "white_balance": "cool_neutral_daylight_5500K",
    "color_cast": "none",
    "skin_accuracy": "true_to_life_no_warm_bias",
    "highlight_behavior": "clean_soft_highlights_no_yellow_tint",
    "shadow_behavior": "gentle_lifted_shadows_preserving_texture"
  },
  "camera": {
    "lens_equivalent": "28mm",
    "focus": "tack_sharp_on_skin",
    "depth_of_field": "moderate_soft_background",
    "exposure": "matched"
  },
  "background": {
    "environment": "minimal_indoor_setting",
    "consistency": "identical_background_and_blur"
  },
  "quality": {
    "resolution": "ultra_high_resolution",
    "detail_level": "extreme",
    "grain": "subtle_real_camera_grain",
    "artifacts": "none"
  },
  "constraints": [
    "acne_face_must_be_on_left",
    "clear_skin_must_be_on_right",
    "same_camera_same_pose_same_lighting",
    "no_text_no_labels_no_watermarks",
    "no_beauty_filters",
    "no_face_shape_change",
    "maintain_identity_consistency"
  ]
}
```

---

## Use Cases

- Skincare product results
- Cosmetic procedure outcomes (lip filler, etc.)
- Makeup transformations
- Hair treatments
- Weight/fitness transformations
