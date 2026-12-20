<!--
name: 'System Reminder: Context Budget Critical'
description: Injected when context usage exceeds 90%
variables: [USED_PERCENT, SUGGESTION]
trigger: condition
-->
The context window is ${USED_PERCENT}% full — you are running low on room. ${SUGGESTION}. There is no user-callable compaction command; instead, finish the current task cleanly, write any state worth keeping to its durable home (the project's `CLAUDE.md`, a PARA note, or `orion knowledge store`), and give the user a short summary of where things stand. The harness handles compaction on its own once you wrap up.
