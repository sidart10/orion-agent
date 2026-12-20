<!--
name: 'System Reminder: Session Context'
description: Current session type and message number
variables: [SESSION_TYPE, PROJECT_CONTEXT, MSG_NUMBER]
trigger: always
-->
Session: ${SESSION_TYPE}${PROJECT_CONTEXT}. Message #${MSG_NUMBER}.
