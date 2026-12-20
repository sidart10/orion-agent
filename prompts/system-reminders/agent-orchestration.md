<!--
name: 'System Reminder: Agent Orchestration Protocol'
description: Anti-recursion rules and inter-agent coordination for PARA knowledge agents
variables: []
trigger: always
-->
## PARA Agent Coordination Protocol

### Agent Chain Rules

- Max 3 agent invocations per user request
- No duplicate agents in a single chain
- When an agent outputs `### Suggested next agent`, Orion MAY chain the next agent
- At max depth, return results with summary of deferred work
- Skills count as step 1 when they produce agent suggestions

### Inter-Agent Coordination

Agents signal each other via structured output sections. When an agent detects work that belongs to another specialist, it appends a suggestion block naming the target by its discovered slug (resolved via the live agents listing tool, never hardcoded):

```
### Suggested next agent
Agent: <slug from agents_list>
Reason: <why the handoff is warranted>
Context: <what the next agent needs to know>
```

Orion resolves the suggested slug against the live agent catalog before chaining, so the roster is never assumed from this prompt.
