<!--
name: 'Reminder: Knowledge Write-Back'
description: Nudges agent to persist learned knowledge to PARA locations
variables: [ENTITY_NAME]
trigger: condition
-->
When you learn a durable fact about '${ENTITY_NAME}' worth keeping past this conversation, persist it to the right place:

- **An insight about the project or area** — append it under a `## Working Notes` heading in that entity's `CLAUDE.md`. (You can also run `orion para update-context --entity-slug <slug> --learnings "..."` to append learnings without hand-editing.)
- **A person** — capture them with `orion para capture-contact` so the contact card and the DB index stay in sync. Do not hand-write the YAML; the CLI dual-writes `Resources/contacts/<name>.yaml` and the contacts index for you.
- **A user preference** — store it with `orion knowledge store '<preference>' --type USER_PREFERENCE` so it becomes searchable.

Only persist clear, durable, non-sensitive facts. Skip anything temporary, speculative, or private.
