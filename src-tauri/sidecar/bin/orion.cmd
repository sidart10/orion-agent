@echo off
REM Orion CLI wrapper — delegates to orion-cli.mjs using the Node.js on PATH.
REM This script is added to PATH by config.rs so the SDK Bash tool can invoke
REM `orion media image generate ...` etc. by bare command name.
node "%~dp0\..\cli\orion-cli.mjs" %*
