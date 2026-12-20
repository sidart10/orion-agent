# Seedance 2.0 Reference

Domain expertise for Seedance 2.0, ByteDance's multimodal video generation model. Seedance is an instructional model -- it responds to technical camera grammar and explicit asset references, not descriptive keywords.

## Three Generation Modes

| Mode | Input | Use Case |
|:---|:---|:---|
| Text-to-Video (t2v) | Prompt only | Generate from a Director Brief |
| Image-to-Video (i2v) | 1-9 images + optional video/audio refs | Animate reference images into motion |
| Extend | Previous Seedance request_id | Continue an existing video seamlessly |

## The @ Reference System

This is the most critical part of Seedance prompting. Every uploaded asset must be assigned an explicit role using @ tags. Never say "reference @Video1" without specifying what aspect to reference.

### Available Tags

```
@Image1 through @Image9   (up to 9 images)
@Video1 through @Video3   (up to 3 videos)
@Audio1 through @Audio3   (up to 3 audio files)
```

### Role Assignment

| Purpose | Syntax |
|:---|:---|
| First frame | `@Image1 as the first frame` |
| Last frame | `@Image2 as the last frame` |
| Character appearance | `@Image1's character as the subject` |
| Scene / background | `scene references @Image3` |
| Camera movement | `reference @Video1's camera movement` |
| Action / motion | `reference @Video1's action choreography` |
| Visual effects | `completely reference @Video1's effects and transitions` |
| Rhythm / tempo | `video rhythm references @Video1` |
| Background music | `BGM references @Audio1` |
| Sound effects | `sound effects reference @Video3's audio` |
| Outfit / clothing | `wearing the outfit from @Image2` |
| Narration voice | `narration voice references @Video1` |
| Product appearance | `product details reference @Image3` |

### Multi-Reference Combination

```
@Image1's character as the subject, reference @Video1's camera movement
and action choreography, BGM references @Audio1, scene references @Image2
```

## Director Brief Structure

Structure every prompt in this order. Tokens at the start define composition; tokens at the end define texture and micro-motion.

| Component | What to Specify | Example |
|:---|:---|:---|
| Scene | Environment + Lighting | "A rain-soaked cyberpunk street, magenta neon reflections on wet asphalt" |
| Subject | Identity + Detail | "A woman in a black trenchcoat, determined focus, cinematic skin textures" |
| Action | Fluid Interaction | "Walking forward through the crowd, coat billowing slightly in the wind" |
| Camera | Movement + Lens | "Medium tracking shot, 35mm lens, slow dolly backward, subtle handheld jitter" |
| Style | Mood + Intent | "Cinematic, warm color grade, shallow DOF, rack focus to subject's face" |

## Time-Segmented Prompts

For videos longer than 10 seconds, break the prompt into timed segments for precise control.

```
0-3s: Wide establishing shot of a rain-soaked alley, camera slowly pushes in
3-6s: Medium shot, subject steps into frame from the right, neon signs reflect off wet coat
6-10s: Close-up on subject's face, rack focus from background neon to eyes
10-15s: Pull back to wide, subject walks away into fog, brand text fades in
```

Match prompt complexity to duration. Do not pack five scene changes into 4 seconds.

## Camera Language

### Movements

| Term | Description |
|:---|:---|
| Push in / Slow push | Camera advances toward subject |
| Pull back / Pull away | Camera retreats from subject |
| Pan left/right | Horizontal rotation |
| Tilt up/down | Vertical rotation |
| Track / Follow shot | Camera follows subject movement |
| Orbit / Revolve | Camera circles around subject |
| One-take / Oner | Continuous shot with no cuts |
| Whip pan | Very fast horizontal pan with motion blur |
| Crane shot | Vertical arc movement |
| Hitchcock zoom | Push in + zoom out simultaneously (vertigo effect) |
| Fisheye | Ultra-wide distorted lens |

### Shot Sizes

| Term | Frame Coverage |
|:---|:---|
| Extreme close-up | Eyes, mouth, or small detail only |
| Close-up | Face fills frame |
| Medium close-up | Head and shoulders |
| Medium shot | Waist up |
| Full shot | Entire body |
| Wide / Establishing | Full environment |

## Input Limits

| Type | Limit | Formats | Max Size |
|:---|:---|:---|:---|
| Images | Up to 9 | jpeg, png, webp, bmp, tiff, gif | 30 MB each |
| Videos | Up to 3 | mp4, mov | 50 MB each, 2-15s duration |
| Audio | Up to 3 | mp3, wav | 15 MB each, up to 15s |
| Total files | 12 maximum | -- | -- |

Output: 4-15 seconds, 480p-720p, with auto-generated sound. Aspect ratios: 16:9, 9:16, 4:3, 3:4. Quality: basic (faster) or high (higher fidelity).

## Restrictions

- No realistic human faces in uploaded images or videos. The platform blocks such uploads.
- Extend mode requires a request_id from a previous Seedance t2v or i2v job.
- Do not use keyword soup ("8k, masterpiece, trending"). Use technical descriptions.

## Capability Patterns

### Character Consistency
```
The man in @Image1 walks tiredly down the hallway, slowing his steps,
finally stopping at his front door. Close-up on his face -- he takes a
deep breath, replaces the weariness with a relaxed expression.
Maintain high character consistency, zero facial flicker, persistent clothing details.
```

### Camera Movement Replication
```
Reference @Image1's male character. He is in @Image2's elevator.
Completely reference @Video1's camera movements and facial expressions.
Hitchcock zoom during the fear moment, then orbit shots of the interior.
```

### Video Extension
```
Extend @Video1 by 10 seconds.
1-5s: Light and shadow slowly slide across table through venetian blinds.
6-10s: A coffee bean drifts down. Camera pushes in until screen goes black.
Text gradually appears -- "Lucky Coffee", "Breakfast", "AM 7:00-10:00".
```

### Beat-Matching with Audio
```
@Image1 @Image2 @Image3 -- match the keyframe positions and rhythm of @Video1
for beat-synced cuts. BGM references @Audio1. Dynamic movement, dreamlike style.
```

### E-commerce Product Showcase
```
Deconstruct the product from @Image1. Static camera. Hamburger suspended
mid-air, rotating slowly. Ingredients separate and reassemble. Cheese
continues to melt and drip. Ultimate food aesthetics.
```

## Style Modifiers

- `Cinematic quality, film grain, shallow depth of field, 2.35:1 widescreen, 24fps`
- `Ink wash painting style` / `Anime style` / `Photorealistic`
- `High saturation neon colors, cool-warm contrast`
- `4K CGI, semi-transparent visualization`

## Common Mistakes

1. Vague references -- "reference @Video1" without specifying what (camera? action? effects? rhythm?)
2. Conflicting instructions -- "static camera" and "orbit shot" in the same segment
3. Overloading short durations -- too many scenes packed into 4-5 seconds
4. Missing @ assignments -- uploading 5 images but only referencing 2
5. Ignoring audio direction -- sound design dramatically improves output
6. Discontinuous action -- "The man runs and then he stops" instead of fluid transitional language

## CLI Commands

**Important:** Seedance is an **image-to-video (I2V)** model. It requires at least one reference image. For text-only video, use Veo (default), Kling, or Sora instead.

```bash
# Image-to-video (animate a reference image) — primary Seedance use case
orion media video animate --image character.png --prompt "@Image1's character as the subject, slow push in, cinematic lighting" --provider seedance

# For text-to-video (no reference images), use other providers:
orion media video generate --prompt "Director Brief here..." --provider kling    # character motion
orion media video generate --prompt "Director Brief here..."                     # Veo (default)
```

**Note:** Video extension (`extend` mode) is documented in the Seedance 2.0 API but not yet available via the `orion media` CLI. For now, generate new clips and edit them together.

## Workflow

1. Determine the mode: t2v (prompt only), i2v (reference images), or extend.
2. If using references, assign every uploaded asset an explicit @ role.
3. Write the Director Brief in order: Scene, Subject, Action, Camera, Style.
4. For 10s+ videos, break into time segments.
5. Include audio direction (BGM, sound effects, voice tone).
6. Execute via CLI with `--provider seedance`.
