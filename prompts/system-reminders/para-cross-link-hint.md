<!--
name: 'System Reminder: Cross-Entity Link Hint'
description: Suggests linking when conversation mentions a different entity
variables: [MATCHED_ENTITY_NAME, MATCHED_ENTITY_TYPE, ACTIVE_ENTITY_NAME]
trigger: condition
-->
This conversation mentions '${MATCHED_ENTITY_NAME}' (${MATCHED_ENTITY_TYPE}). Consider cross-linking with active project '${ACTIVE_ENTITY_NAME}'.
