<!--
name: 'System Reminder: PARA Snapshot'
description: Hook-derived PARA hint injected on every message; not an exact-count source
variables: [ACTIVE_PROJECTS, PROJECT_NAMES, AREAS_COUNT, AREA_NAMES, RESOURCES_COUNT, RESOURCE_NAMES, INBOX_COUNT]
trigger: always
-->
PARA hint (hook, not exact): projects ${PROJECT_NAMES} (${ACTIVE_PROJECTS}); areas ${AREA_NAMES} (${AREAS_COUNT}); resources ${RESOURCE_NAMES} (${RESOURCES_COUNT}); inbox ${INBOX_COUNT}.
