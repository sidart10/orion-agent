<!--
name: 'System Reminder: PARA Deadline Urgent'
description: Injected when the PARA hook detects a project deadline within 48 hours
variables: [PROJECT_NAME, DAYS_UNTIL]
trigger: condition
-->
Urgent PARA hook deadline signal: ${PROJECT_NAME} is due in ${DAYS_UNTIL} day(s). Verify with query_para before claiming priority; offer help if relevant.
