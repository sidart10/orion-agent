@echo off
REM CCW CLI wrapper — delegates to ccw-cli.mjs using the Node.js on PATH.
REM This script is added to PATH by config.rs so the SDK Bash tool can invoke
REM `ccw cli -p "..." --tool gemini` etc. by bare command name.
node "%~dp0\..\ccw\cli\ccw-cli.mjs" %*
