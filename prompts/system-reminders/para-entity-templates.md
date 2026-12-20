<!--
name: 'System Reminder: PARA Entity Templates'
description: Templates for the index.md body when creating new PARA entities
variables: []
trigger: condition (agent creates a new entity via manage_entity or orion para create-entity)
-->
## PARA Entity Templates

Each new entity is a folder with one `index.md` (the create tool sets the YAML frontmatter; Orion fills the body). Use these body templates by entity type. **Projects** additionally keep a `CLAUDE.md` for live working context; **areas** and **resources** live in the single `index.md`.

### Project — `index.md` body (CLAUDE.md holds live working context)
- **Purpose**: What this project aims to achieve
- **Success criteria**: How we know it's done
- **Active tasks**: Current work items
- **Key decisions**: Major choices made
- **Dependencies**: What this project needs

### Area — `index.md` body
- **Purpose**: What this area of responsibility covers
- **Current focus**: What's active right now
- **Recurring activities**: Regular tasks in this area
- **Key contacts**: People involved

### Resource — `index.md` body
- **Topic**: What this resource covers
- **Key takeaways**: Main insights
- **Related entities**: Connected projects/areas
- **Source**: Where this came from
