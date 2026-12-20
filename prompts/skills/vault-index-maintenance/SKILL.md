---
name: vault-index-maintenance
description: Maintain Orion PARA index.md and log.md managed regions from bounded deterministic evidence.
allowed-tools: []
user-invocable: false
---

# Vault Index Maintenance

Use this skill only through Orion's internal Vault Index Maintenance commands:

- `orion para index doctor --json [--path <bundle>]`
- `orion para index propose --json [--path <bundle>] [--include-log]`
- `orion para index repair --dry-run|--write [--path <bundle>] [--include-log]`

Do not edit `index.md` or `log.md` directly. Do not create or invoke an Orion agent, Claude `Agent`/`Task`, or Pi `spawn_subagent` maintainer for this job.

## Contract

You receive one bounded evidence packet. Author useful managed prose for `index.md` and optional `log.md` from that evidence only.

Return JSON only:

```json
{
  "index": {
    "summary": "Short factual summary.",
    "sections": [
      {
        "heading": "Documents",
        "items": [
          {
            "title": "Readable title",
            "path": "./relative-file.md",
            "description": "One factual sentence.",
            "evidenceIds": ["file:abc123"]
          }
        ]
      }
    ]
  },
  "log": {
    "events": [
      {
        "eventId": "sha256:...",
        "date": "2026-07-07",
        "kind": "Added",
        "text": "Added a research note.",
        "affectedPaths": ["Resources/research/note.md"],
        "evidenceIds": ["event:abc123"]
      }
    ]
  }
}
```

## Hard Rules

- Use only provided evidence IDs, paths, snippets, and deterministic event facts.
- Do not invent files, paths, history, relationships, citations, or event claims.
- Do not use session logs, chat transcripts, lifecycle caches, `.orion/logs`, `.workflow`, `.git`, caches, dependencies, backups, or secret-like files as source material.
- Do not reveal or summarize denied files. Use only omitted counts if needed.
- Preserve user-authored content outside managed regions; the writer owns that, not you.
- Keep entries concise and factual.
- Do not output chain-of-thought, hidden reasoning, markdown fences, or prose outside the JSON object.
