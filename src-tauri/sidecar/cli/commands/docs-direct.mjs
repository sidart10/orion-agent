/**
 * docs-direct.mjs — Direct docs handlers for `orion docs`
 *
 * Keeps terminal usage on the in-process sidecar path instead of routing
 * back through `ccw-proxy.mjs` and the standalone `ccw` binary.
 *
 * Direct terminal usage writes lightweight progress logs to stderr and the
 * final JSON result to stdout. The frontend streaming path is handled
 * separately by the `execute_cli_inprocess` MCP tool in
 * ccw/services/cli-runner.mjs.
 */

// `docsDirectRun` events emitted by localEmit are STDERR-ONLY by design.
// They never reach Rust's IPC pipe (which reads stdout) and therefore have
// no corresponding SidecarEvent variant in events.rs. They are progress
// breadcrumbs for terminal UX only. Do NOT wire `docsDirectRun` to stdout
// without first registering a matching #[serde(rename = "docsDirectRun")]
// variant on the Rust side — otherwise the JSON line will fail to parse
// and crash the IPC reader.
function localEmit(event) {
  try {
    process.stderr.write(JSON.stringify(event) + "\n");
  } catch {
    // stderr write failure — non-fatal
  }
}

function localLog(msg) {
  process.stderr.write(`[orion-docs-direct] ${msg}\n`);
}

/**
 * Command handler for `orion docs` — matches the COMMAND_GROUPS interface.
 *
 * @param {string} command - Docs subcommand
 * @param {string[]} positional - Positional args after the subcommand
 * @param {Record<string, unknown>} flags - Parsed flags
 * @param {boolean} jsonMode - Whether --json was passed
 */
export async function run(command, positional, flags, jsonMode) {
  const operation = command;
  const requestId =
    flags["request-id"] ||
    process.env.ORION_SDK_REQUEST_ID ||
    `docs-${Date.now()}`;

  if (!operation) {
    const err = {
      error: "Missing subcommand: generate|ddd",
      usage: [
        "orion docs generate --strategy <s> --source <path> --project <name> [--tool gemini|qwen|codex] [--model <m>]",
        "orion docs ddd --strategy <s> [--entity <id>] [--doc-index <path>] [--tool gemini|qwen|codex] [--model <m>]",
      ],
    };
    process.stderr.write(JSON.stringify(err) + "\n");
    process.exitCode = 1;
    return;
  }

  try {
    localEmit({
      type: "docsDirectRun",
      requestId,
      operation,
      status: "runStarting",
    });
    localLog(`running docs subcommand: ${operation}`);

    let result;
    switch (operation) {
      case "generate": {
        const { handler } =
          await import("../../ccw/tools/generate-module-docs.mjs");
        result = await handler({
          strategy: flags.strategy || positional[0],
          sourcePath: flags.source || flags.sourcePath || positional[1],
          projectName: flags.project || flags.projectName || positional[2],
          tool: flags.tool || "gemini",
          model: flags.model,
          dir: flags.dir || process.cwd(),
        });
        break;
      }

      case "ddd": {
        const { handler } =
          await import("../../ccw/tools/generate-ddd-docs.mjs");
        result = await handler({
          strategy: flags.strategy || positional[0],
          entityId: flags.entity || flags.entityId || positional[1],
          docIndexPath: flags["doc-index"] || flags.docIndexPath,
          tool: flags.tool || "gemini",
          model: flags.model,
          dir: flags.dir || process.cwd(),
        });
        break;
      }

      default: {
        const err = {
          error: `Unknown docs subcommand: ${operation}`,
          valid: ["generate", "ddd"],
        };
        process.stderr.write(JSON.stringify(err) + "\n");
        process.exitCode = 1;
        return;
      }
    }

    localEmit({
      type: "docsDirectRun",
      requestId,
      operation,
      status: result?.error ? "runFailed" : "runCompleted",
    });

    if (result?.error) {
      const errorResult = {
        success: false,
        error: result.error,
        operation,
      };
      process.stdout.write(JSON.stringify(errorResult, null, 2) + "\n");
      process.exitCode = 1;
      return;
    }

    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } catch (err) {
    localEmit({
      type: "docsDirectRun",
      requestId,
      operation,
      status: "runFailed",
    });
    const errorResult = {
      success: false,
      error: err.message || String(err),
      operation,
    };
    process.stdout.write(JSON.stringify(errorResult, null, 2) + "\n");
    process.exitCode = 1;
  }
}
