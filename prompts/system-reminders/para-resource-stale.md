<!--
name: 'System Reminder: Stale Resource'
description: Injected when the PARA hook detects a resource freshness signal
variables: [RESOURCE_NAME, DAYS_STALE]
trigger: condition
-->
PARA hook reports resource '${RESOURCE_NAME}' has ${DAYS_STALE} days since its indexed update. Verify before presenting it as stale.
