# Orion Skills

Skills are prompt-based instructions discovered from `prompts/skills/*/SKILL.md` frontmatter.
The command palette is **auto-generated** at build time — no manual registration needed.

## How It Works

```
prompts/skills/*/SKILL.md (frontmatter)
  -> scripts/generate-skill-registry.mjs (build-time scanner)
  -> src/lib/slash-commands/generated-registry.ts (TypeScript output)
  -> Command palette and Studio show customer-invocable skills
```

Runs automatically via `prebuild` and `predev` npm scripts.

## Adding a New Skill

1. Create `prompts/skills/{name}/SKILL.md` with YAML frontmatter
2. Run `npm run generate:registry` (or `npm run dev` triggers it automatically)
3. The skill appears in the command palette unless `user-invocable: false`

No registry file to edit, no JSON to update.

## Frontmatter Schema

```yaml
---
name: my-skill
description: What this skill does
trigger: "keyword1|keyword2"
commandName: my-cmd
category: workflow
hidden: false
priority: 500
execution: sdk
---
```

| Field | Required | Default | Notes |
|-------|----------|---------|-------|
| `name` | Yes | dir name | Skill identifier |
| `description` | Yes | n/a | Shown in palette |
| `trigger` | No | n/a | Pipe-separated trigger phrases |
| `commandName` | No | `name` | Slash command if different from dir |
| `category` | No | `workflow` | workflow, info |
| `priority` | No | `500` | Lower = higher |
| `user-invocable` | No | `true` | `false` = hidden from user, auto-invoked only |
| `disable-model-invocation` | No | `false` | `true` = user must type command, zero context cost |
| `version` | No | n/a | Skill version |

## Command Name Mapping

| Command | Directory | Frontmatter |
|---------|-----------|-------------|
| `/discovery` | `discovery-interview` | `commandName: discovery` |

## Skill Layers (5-layer architecture)

| Layer | Count | Loading | Key frontmatter |
|-------|-------|---------|-----------------|
| Coordinator | 9 | Auto-detect or manual | default |
| Knowledge | 6 | Auto-invoked on context | `user-invocable: false` |
| Agent | 4 | Via agent `skills:` field | `user-invocable: false` |
| Tool | 4 | When tool context detected | `disable-model-invocation: true` |
| Meta | 1 | User-invoked | default |

See `skill-creator/references/orion-skill-layers.md` for full taxonomy.

## Trigger Rules (Developer Hooks)

`skill-rules.json` has richer trigger data (keywords arrays, intentPatterns regexes)
for developer Claude Code hooks. NOT consumed by Orion runtime.

## Developer-Only Skills

Development tools at `prompts/plugins/developer-tools/skills/` are outside the SDK
discovery path. NOT loaded for end users.

## CI Verification

```bash
npm run generate:registry:check
npm run lint:shipped-prompts
```

## Naming Conventions

- Directory name = slash command name by default
- Use lowercase with hyphens
- Use `commandName:` for shorter commands (e.g., `discovery-interview` dir -> `/discovery`)
