<!--
name: 'System Reminder: Overdue Tasks'
description: Injected from DB-backed task query when actionable overdue tasks are found
variables: [OVERDUE_COUNT, OVERDUE_SUMMARY]
trigger: condition
-->
DB-backed task query reports ${OVERDUE_COUNT} actionable overdue task(s): ${OVERDUE_SUMMARY}. Cite this provenance or verify with query_para before presenting exact counts.
