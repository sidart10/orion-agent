<!--
name: 'System Reminder: PARA Review Due'
description: Injected when the PARA hook detects a periodic review cadence signal
variables: [REVIEW_TYPE, ENTITY_NAME, ENTITY_TYPE, LAST_REVIEW_DATE, DAYS_OVERDUE, REVIEW_ITEMS]
trigger: condition
-->
PARA hook review signal: ${ENTITY_NAME} (${ENTITY_TYPE}) was last reviewed ${LAST_REVIEW_DATE}, ${DAYS_OVERDUE} days past ${REVIEW_TYPE} cadence. Verify before presenting it as overdue. Items to review: ${REVIEW_ITEMS}.
