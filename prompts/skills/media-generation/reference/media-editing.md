# Media Editing and Enhancement

Guide for image editing, enhancement, and video effects via the `orion media` CLI. Covers prompt-based editing, automated enhancement, and style transfer operations.

## Image Editing (Prompt-Based)

Edit existing images using natural language instructions. Three providers available, each with different strengths.

### Gemini (Default)

```bash
orion media image edit --input photo.png --instruction "make the sky orange"
orion media image edit --input photo.png --instruction "remove the person on the left" --model fast
```

Best for natural photo edits, object removal, color changes, and lighting adjustments. Uses `--instruction` flag.

### Flux Kontext

```bash
orion media image edit --input photo.png --prompt "add bold white text saying SALE" --provider flux-kontext
```

Best for precise text insertion, composition changes, and graphic design edits. Uses `--prompt` flag (not `--instruction`).

### GPT-4o

```bash
orion media image edit --input photo.png --prompt "convert to watercolor painting style" --provider gpt4o
```

Good general-purpose editing with strong style transformation. Uses `--prompt` flag.

### Provider Selection

| Provider | Flag | Best For |
|----------|------|----------|
| Gemini (default) | `--instruction "..."` | Natural photo edits, object removal, relighting |
| Flux Kontext | `--provider flux-kontext --prompt "..."` | Text overlay, precise composition, graphic design |
| GPT-4o | `--provider gpt4o --prompt "..."` | Style transformation, artistic reinterpretation |

## Image Enhancement

Automated enhancement operations that require no prompt -- just an input image.

| Operation | CLI Command | Notes |
|-----------|-------------|-------|
| Upscale | `orion media enhance upscale --input <file>` | Increases resolution while preserving detail |
| Background Removal | `orion media enhance remove-bg --input <file>` | Works best with clear subject-background separation |
| Face Swap | `orion media enhance face-swap --input <target> --face <source>` | Similar lighting and angle between images improves quality |
| Colorize | `orion media enhance colorize --input <file>` | Converts B&W photographs to color |
| Product Shot | `orion media enhance product-shot --person <model.jpg> --product <item.jpg> --prompt "..."` | Composites a person with a product in a described scene |

### Product Shot Details

Product photography requires three inputs: a person/model image, a product image, and a scene description prompt. The API composites them into a professional product photograph.

```bash
orion media enhance product-shot \
  --person model-photo.jpg \
  --product handbag.png \
  --prompt "luxury fashion editorial, marble countertop, soft studio lighting"
```

## Video Effects

Apply visual effects to static images, producing short video clips.

```bash
# Apply a named video effect (film noir, balloon, glass break, etc.)
orion media effects video-effect --input photo.png --effect film-noir
orion media effects video-effect --input photo.png --effect balloon --aspect-ratio 9:16 --duration 5
```

| Parameter | Description |
|-----------|-------------|
| `--effect` | Effect name (e.g. `film-noir`, `balloon`, `glass-break`) |
| `--aspect-ratio` | Output aspect ratio (e.g. `16:9`, `9:16`) |
| `--duration` | Duration in seconds |
| `--quality` | Quality preset |

## Style Transfer

Apply artistic styles to images. Returns a PNG image (not video).

```bash
orion media effects style --input photo.png --effect ghibli
orion media effects style --input photo.png --effect cyberpunk
```

Available styles: `ghibli`, `anime`, `cyberpunk`, `polaroid`.

## Image Blending

Composite multiple images (2-14) together with an instruction describing the desired result.

```bash
orion media image blend --inputs photo1.png photo2.png --instruction "merge these into a double exposure"
```

## Best Practices

- **Be specific with edit instructions.** "Make it brighter" is vague. "Increase exposure on the subject's face while keeping the background dark" is specific.
- **Match provider to task.** Use Gemini for photorealistic edits, Flux Kontext when text or precise layout matters, GPT-4o for style shifts.
- **Background removal** works best when the subject has clear edges against a contrasting background. Busy or camouflaged subjects may produce rough edges.
- **Face swap** produces the best results when source and target faces share similar lighting direction, head angle, and approximate scale.
- **Product shots** need a clean product image (ideally on transparent or white background) and a model image with a natural pose.

## Lipsync (Future)

Four lipsync models are available in the backend API but not yet wired to CLI commands: Sync Labs (highest quality), LatentSync (open source), Creatify (fastest), Veed (most reliable). These will be exposed as `orion media avatar lipsync` in a future release.
