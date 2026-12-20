<!--
name: 'System Reminder: PARA Stale Project'
description: Injected when the PARA hook detects a project freshness signal
variables: [PROJECT_NAME, DAYS_STALE]
trigger: condition
-->
PARA hook reports ${PROJECT_NAME} has ${DAYS_STALE} days since its indexed update. Verify with query_para before presenting it as stale.
