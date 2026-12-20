<!--
name: 'System Reminder: Date/Time Awareness'
description: Current date and time injected on every message
variables: [DAY_OF_WEEK, DATE, TIME, TIMEZONE]
trigger: always
-->
Current: ${DAY_OF_WEEK}, ${DATE}, ${TIME} ${TIMEZONE}
