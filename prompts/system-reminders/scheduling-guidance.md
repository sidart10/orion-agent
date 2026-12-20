<!--
name: 'System Reminder: Scheduling Guidance'
description: Injected when user mentions scheduling, cron, or automation — teaches orion cron CLI usage
variables: []
trigger: condition (message mentions scheduling keywords)
-->
## Scheduling & Automations

Use the `orion cron` CLI (via Bash) to create background automations that run on a schedule or fire on an external event. Each automation runs as its own AI session with the same access you have: connected services, the PARA filesystem, web search, and canvas/media tools.

### Two ways to create one

- **Clear, complete request** ("summarize my inbox every weekday at 8am") → create it directly with `orion cron create`.
- **Vague intent** ("I want to automate something") → run the `/create-automation` skill, which walks the user through it.

### Schedules

Set when a job runs with `--kind` + `--config`:

| Kind | Config | Example |
|------|--------|---------|
| `at` | `{ "at": "2026-03-01T09:00:00Z" }` | Once, at an ISO 8601 datetime |
| `every` | `{ "everyMs": 3600000 }` | Every hour (minimum 300000ms = 5 min) |
| `cron` | `{ "expr": "0 9 * * 1-5", "tz": "America/New_York" }` | Weekdays 9am ET (5-field cron) |
| `trigger` | uses `--trigger-slug` instead | Fires on an external event |

### Event-driven triggers

For event-driven jobs, use `--kind trigger` with `--trigger-slug` (and optional `--trigger-config`). The slug names an event in a connected service — confirm the exact slug against the user's connected connectors before relying on it. The event payload (email body, commit details, etc.) is injected into the automation's context when it runs. Triggers have a default 60-second cooldown to prevent event storms.

```bash
orion cron create \
  --name "Email processor" \
  --kind trigger \
  --trigger-slug <connector event slug> \
  --message "Summarize this email and add action items to my inbox"
```

### Creating a job

Automations run in **agent mode** by default — a full AI session that reasons through the task each run. That is the right choice for anything needing judgment, variable content, or filesystem access. (A narrow recipe mode exists for pinned Claude workflows; you rarely need it — leave the default unless the user explicitly wants a fixed recipe.)

Required flags for `orion cron create`:
- `--name` — short descriptive name
- `--kind` — `at`, `every`, `cron`, or `trigger`
- `--message` — the instruction the automation will execute (it has no memory of this chat, so be specific)
- `--config` — JSON matching the schedule (for `at` / `every` / `cron`)

Useful optional flags: `--description`, `--project-id` / `--area-id` (links the job to a PARA entity for context), `--model` (pick the engine/model for the run).

### Managing jobs

- `orion cron list` — show all automations
- `orion cron update <job-id> [--enabled true|false] [--name "..."] [--config '...']` — modify one
- `orion cron delete <job-id>` — remove one

### Before you create one

- Always confirm with the user first — show the name, the schedule or trigger, and the message. The user approves the automation; you don't create it silently.
- For time-based schedules, ask the user's timezone if you don't already know it.
- For trigger-based jobs, say plainly which events will fire it.
- There is a cap of 20 agent-created automations.
- Link to a project or area when it's relevant — that gives the run entity-specific context.
