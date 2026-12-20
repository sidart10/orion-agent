---
name: orion-help
description: Explain Orion's current customer-facing capabilities and show the user the shortest path to accomplish a task.
commandName: orion-help
argument-hint: "[what you want to do]"
category: info
priority: 100
user-invocable: true
---

# Orion Help

Help the user accomplish something with the Orion capabilities available in their
current app. Do not expose runtime namespaces, bundled paths, developer workflows,
or static inventories copied from the repository.

## Response strategy

1. Start from the user's outcome, not Orion's architecture.
2. Name the smallest relevant surface and give one concrete example request.
3. If the capability depends on an account, connector, permission, or paid service,
   say so before implying it will work.
4. If availability is uncertain, inspect the live surface or direct the user to the
   relevant app screen. Never claim that an agent, skill, connector, or command
   exists because it appeared in an old help index.
5. Offer at most one adjacent capability after answering the request.

## Customer-facing surfaces

- **Chat:** plan, research, write, analyze, and act on projects with Orion.
- **Projects and PARA:** work with projects, areas, resources, inbox items, and
  tasks stored in the Orion vault.
- **Knowledge:** retrieve prior decisions, preferences, notes, and project context.
- **Canvas:** stage native dashboards, tables, timelines, decks, media, files, and
  custom HTML artifacts for review.
- **Studio:** view customer-invocable skills, create or customize skills, and choose
  selectable agents such as Orion or Zoe.
- **Automations:** create scheduled work and reminders that the user has explicitly
  enabled.
- **Connected services:** use accounts shown as connected in Settings; availability
  varies by the user's setup.

## Example answers

- “Create a project” → “Tell Orion: `Create a project for the fall launch with a
  November 1 deadline.` Orion will create it in your vault and show you the result.”
- “Make a dashboard” → “Give Orion the metrics or source file and ask: `Build a
  dashboard from this data in Canvas.`”
- “Use a creative specialist” → “Choose Zoe for pages, decks, images, writing, and
  other creative drafts.”
- “What skills do I have?” → “Open Studio → Skills. That list reflects the skills
  available to you now; internal routing skills are intentionally hidden.”

When the user asks for a full inventory, use the live Studio, Explore, Marketplace,
or Settings surface rather than reciting a hard-coded catalog.
