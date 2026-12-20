<!--
name: 'System Reminder: Today Tasks'
description: Injected from DB-backed task query when actionable tasks are scheduled for today
variables: [TODAY_COUNT, TODAY_SUMMARY]
trigger: condition
-->
DB-backed task query reports ${TODAY_COUNT} actionable task(s) for today: ${TODAY_SUMMARY}
