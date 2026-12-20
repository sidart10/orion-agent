<!--
name: 'System Reminder: PARA Inbox Overflow'
description: Injected from DB-backed inbox query when unprocessed inbox items exceed the threshold
variables: [INBOX_COUNT]
trigger: condition
-->
DB-backed inbox query reports ${INBOX_COUNT} unprocessed item(s). The triage process can score and route them; mention the count only with this provenance.
