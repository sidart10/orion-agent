<!--
name: 'System Reminder: PARA Project Context'
description: Injected when the session is linked to a specific project
variables: [PROJECT_NAME, PROJECT_STATUS, PROJECT_DEADLINE, PROJECT_PRIORITY]
trigger: condition
-->
PARA project context from hook: '${PROJECT_NAME}' status=${PROJECT_STATUS}, deadline=${PROJECT_DEADLINE}, priority=${PROJECT_PRIORITY}. Verify with query_para before making exact status or count claims.
