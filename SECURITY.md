# Security Policy

## Supported Versions

Security fixes are applied to the latest commit on `main` and the latest tagged release.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report vulnerabilities privately via **GitHub Security Advisories** ("Report a vulnerability" in the Security tab of this repository).

Please include:
- A clear description of the vulnerability and its potential impact.
- Minimal reproduction steps or a proof of concept.
- The affected files, commit SHA, or release version.

We will acknowledge receipt within 72 hours and work with you on a coordinated fix before public disclosure.

## Security Model Notes

Orion Agent is a **local-first desktop AI Second Brain** that runs an agent runtime with access to your local PARA vault, a local SQLite database, and optional MCP servers/tools:

- **API keys & OAuth tokens** are stored locally in your OS keychain (macOS Keychain / Windows Credential Manager / Linux secret store) and are never sent to any Orion-hosted server.
- **No telemetry by default:** Sentry and Langfuse are disabled unless you explicitly configure your own DSN/keys locally.
- **Canvas preview isolation:** Generated HTML artifacts execute inside a sandboxed iframe with a strictly allow-listed bridge.
- **Bash & MCP env isolation:** Provider secrets are stripped from agent Bash child environments and blocked from untrusted MCP config variable expansion.
