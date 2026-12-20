---
name: content-writer
description: "Generate platform-optimized content. Use when the user wants to write posts, tweets, threads, scripts, or newsletters for LinkedIn, Twitter, YouTube, or Substack."
trigger: "write post|write tweet|write thread|write script|write newsletter|content for|draft post"
version: "1.0.0"
---

# /content-writer — Universal Content Generation

Generate platform-optimized content using proven formulas. Specify WHAT to write about and which platform — the skill handles formatting, hooks, and optimization.

## Voice System

### Voice Loading Priority

1. **Explicit voice** — User specifies voice → Load from `voices/{voiceId}.yaml`
2. **Default voice** — Entity's CLAUDE.md voice context, or generic professional tone

### Available Built-in Voices

| Voice ID | Creator | Style | Best For |
|----------|---------|-------|----------|
| `gregIsenberg` | Greg Isenberg | Casual, lowercase, trailing questions | Twitter thought leadership |
| `deedydas` | Deedy Das | Data-driven, professional, analytical | Twitter tech/VC analysis |
| `justinWelsh` | Justin Welsh | PAIPS formula, relatable enemy | LinkedIn viral posts |
| `paulGraham` | Paul Graham | Essay style, philosophical, self-riffing | Substack newsletters |
| `mrBeast` | MrBeast | Suspense hooks, retention tactics | YouTube scripts |
| `aliAbdaal` | Ali Abdaal | Educational, friendly, Top 5 format | YouTube educational content |

### Voice Auto-Suggest Logic

When user requests content without specifying voice, suggest based on platform + topic:

```
LinkedIn + business/branding -> justinWelsh
Twitter + startups/philosophy -> gregIsenberg
Twitter + tech/AI/data -> deedydas
Substack + essays/deep-dives -> paulGraham
YouTube + entertainment/viral -> mrBeast
YouTube + educational/how-to -> aliAbdaal
```

---

## Platform Routing

### Auto-Detection

```
"Write LinkedIn post" -> linkedin-post template
"Write tweet" -> twitter-single-tweet template
"Write Twitter thread" -> twitter-thread template
"Write Twitter long-form" -> twitter-long-form template
"Write YouTube script" -> long-form-youtube template
"Write Shorts script" -> short-form-vertical template
"Write Substack" -> substack-newsletter template
```

---

## Instructions

### 1. Determine Voice

If user specifies voice, load from `voices/{voiceId}.yaml`. Otherwise, check for custom voice profiles, then suggest based on platform + topic.

### 2. Route to Platform Template

Load the appropriate prompt template from the `prompts/` directory of this skill. **Read the template** to understand platform-specific structure.

Available templates:
- `prompts/linkedin-post.md` — LinkedIn posts
- `prompts/twitter-single-tweet.md` — Single tweets
- `prompts/twitter-thread.md` — Twitter threads
- `prompts/twitter-long-form.md` — Long-form Twitter
- `prompts/long-form-youtube.md` — YouTube scripts
- `prompts/short-form-vertical.md` — Shorts/Reels/TikTok
- `prompts/substack-newsletter.md` — Newsletters

### 3. Apply Voice + Generate

Inject voice traits into generation:
- **Tone/Energy** from `traits.tone`, `traits.energy`
- **Vocabulary** from `traits.vocabulary.power`, `traits.vocabulary.avoided`
- **Hooks** from `patterns.openingHooks`
- **CTAs** from `patterns.closingCTAs`
- **Structure** from `patterns.bodyStructure`

### 4. Quality Checks

Auto-validate:
- Character limits per platform
- Hook strength (first 210 chars LinkedIn, 280 Twitter)
- Voice consistency
- Engagement elements present

### 5. Output

Return:
- Copy-ready post
- Alternative versions (optional)
- Visual suggestions (optional, → media-generation skill)

---

## Writing Rules (All Content)

### Direct Affirmative Statements

**Avoid:** "X isn't just about Y", "X is more than just Y"
**Use:** "X matters as much as Y. Maybe more."

### Platform Standards

| Platform | Hook Zone | Word Limit | Extras |
|----------|-----------|------------|--------|
| LinkedIn | First 210 chars | <200 words | 1-3 emojis, 3-5 hashtags |
| Twitter Single | <280 chars total | <280 chars | Line breaks, authentic |
| Twitter Thread | First tweet hook | <250 chars/tweet, ~7 tweets | Cliffhangers between tweets |
| YouTube Long | 0-30 seconds | Script length varies | Pattern interrupts every 45-60s |
| YouTube Shorts | First 3 seconds | 15-60 seconds | Fast cuts, single idea |
| Substack | Subject line | Varies | Curiosity-driven, conversational |

---

## Usage Examples

**Basic (auto-detect voice):**
```
"Write LinkedIn post about creator burnout"
```

**With voice:**
```
"Write LinkedIn post about burnout in Justin Welsh style"
"Write tweet about AI in Greg Isenberg voice"
"Write YouTube script in Ali Abdaal format"
```

---

## Files in This Skill

```
content-writer/
├── SKILL.md                        ← This file
├── voices/
│   ├── gregIsenberg.yaml           # Casual, trailing questions
│   ├── deedydas.yaml               # Data-driven, analytical
│   ├── justinWelsh.yaml            # PAIPS formula
│   ├── paulGraham.yaml             # Essay style
│   ├── mrBeast.yaml                # Suspense hooks
│   ├── aliAbdaal.yaml              # Educational, Top 5
├── prompts/
│   ├── linkedin-post.md            # LinkedIn template
│   ├── twitter-single-tweet.md     # Tweet template
│   ├── twitter-thread.md           # Thread template
│   ├── twitter-long-form.md        # Long-form tweet template
│   ├── long-form-youtube.md        # YouTube script template
│   ├── short-form-vertical.md      # Shorts/Reels template
│   └── substack-newsletter.md      # Newsletter template
├── examples/
│   ├── ali-abdaal-top5-example.md
│   ├── linkedin-justin-welsh-paips.md
│   ├── mkbhd-tech-review-example.md
│   ├── short-form-60s-example.md
│   ├── twitter-single-greg-isenberg.md
│   └── twitter-thread-listicle.md
└── reference/
    ├── social-media-best-practices.md
    ├── twitter-pattern-analysis.md
    └── youtube-best-practices.md
```

---

## Voice File Format

```yaml
voiceId: creatorName
displayName: "Full Name"
source: builtIn | learned

metadata:
  creatorType: founder | creator | writer | educator
  contentStyle: conversational | professional | educational
  platforms: [linkedin, twitter, youtube]

traits:
  tone: casual | professional | friendly
  structure: storytelling | analytical | educational
  hookStyle: curiosityDriven | dataDriven | valuePacked
  vocabulary:
    power: ["signature phrases"]
    avoided: ["words to avoid"]

patterns:
  openingHooks: ["Hook templates"]
  bodyStructure: ["Structure steps"]
  closingCTAs: ["CTA templates"]

examples:
  - platform: twitter
    post: |
      Example post content
```

---

## Integration

| Skill | Relationship |
|-------|--------------|
| `media-generation` | Visual suggestions for posts |
| `create-social-post` | Full pipeline including publish |
| `plan-content` | Upstream idea selection |
| `deep-research` | Research-backed content |
