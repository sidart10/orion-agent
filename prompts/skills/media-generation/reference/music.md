# Music Generation

Guide for creating, remixing, and extending music tracks via the `orion media music` CLI. All music generation runs through the Suno engine.

## Commands

| Command | Description | CLI |
|---------|-------------|-----|
| Generate | Create a new track from a text prompt | `orion media music generate --prompt "..." --style "..."` |
| Remix | Restyle an existing audio track | `orion media music remix --input <file> --prompt "..." --style "..."` |
| Extend | Continue an existing track | `orion media music extend --input <file> --prompt "..."` |
| Sound Effects | Generate short sound effects (MMAudio v2) | `orion media music sfx --prompt "..." [--duration <seconds>]` |

## Generate (Text-to-Music)

Create a new song from scratch. The `--style` flag is required.

```bash
orion media music generate --prompt "sunset drive, windows down" --style "lo-fi hip hop with vinyl crackle"
orion media music generate --prompt "epic battle scene" --style "orchestral cinematic" --instrumental
orion media music generate --prompt "heartbreak ballad" --style "indie folk" --vocal-gender female
```

## Remix

Restyle an existing audio file. Both `--style` and `--prompt` are required.

```bash
orion media music remix --input track.mp3 --prompt "more energetic with faster drums" --style "electronic dance"
orion media music remix --input jazz.mp3 --prompt "add electronic elements, keep sax" --style "jazz fusion" --audio-weight 0.7
orion media music remix --input pop.mp3 --prompt "reimagine as ambient drone" --style "ambient" --weirdness 0.8 --negative-tags "vocals,drums"
```

## Extend

Continue an existing track, maintaining musical continuity.

```bash
orion media music extend --input intro.mp3 --prompt "build toward a crescendo with strings"
orion media music extend --input song.mp3 --prompt "add a guitar solo" --style "blues rock" --continue-at 45
orion media music extend --input track.mp3 --prompt "fade out gently with piano" --instrumental
```

## Parameters

| Parameter | Applies To | Values | Description |
|-----------|-----------|--------|-------------|
| `--prompt` | All | Free text | Song description, lyrics, or direction |
| `--style` | All | Genre/mood string | Musical style (REQUIRED for generate and remix) |
| `--vocal-gender` | Generate | `male`, `female` | Voice gender for vocal tracks |
| `--instrumental` | Generate, Extend | Flag | Omit vocals entirely |
| `--audio-weight` | Remix | 0.0 - 1.0 | How much original audio to preserve (higher = more original) |
| `--weirdness` | Remix | 0.0 - 1.0 | Experimental/unconventional factor (higher = wilder) |
| `--negative-tags` | Remix, Extend | Comma-separated | Elements to avoid (e.g. "vocals,drums,bass") |
| `--continue-at` | Extend | Seconds | Timestamp in the original to continue from |

## Duration

Each generation produces 30-90 seconds of audio. You cannot specify exact duration -- the engine determines length based on the prompt and musical structure.

## Prompt Writing Tips

- **Describe mood and genre clearly.** "Upbeat lo-fi hip hop with vinyl crackle, Rhodes piano, brushed snare" -- not "make some music".
- **Name specific instruments.** "Acoustic guitar, upright bass, brushed drums, subtle organ" gives the model concrete targets.
- **Describe feel, not theory.** "Slow and melancholic, like walking alone in rain" -- not "Dorian mode, 6/8 time, 72 BPM".
- **For remixes, describe what should change.** "Strip to vocals and acoustic guitar, add reverb" -- not "remix this".
- **For extensions, hint at progression.** "Build energy with layered synths leading to a drop" -- not "continue the song".
- **Specify tempo by feel.** "Slow ballad", "driving uptempo", "around 120 BPM feel" -- not exact BPM targets.

## Anti-Patterns

- Do not request covers of copyrighted songs or name specific artists ("make it sound like Drake").
- Do not use dense music theory jargon the model may misinterpret.
- Do not expect precise tempo or key matching -- describe the feel instead.
- Do not chain multiple generate calls for a single song -- use extend to build on sections.
