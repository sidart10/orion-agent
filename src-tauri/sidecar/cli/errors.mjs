/**
 * CLI Error Handling
 *
 * Consistent error output for both json and text modes.
 */

/**
 * Print an error message and exit with code 1.
 * @param {string} message
 * @param {boolean} jsonMode
 */
export function exitWithError(message, jsonMode = false) {
  if (jsonMode) {
    process.stdout.write(JSON.stringify({ error: message }) + '\n');
  } else {
    process.stderr.write(`Error: ${message}\n`);
  }
  process.exit(1);
}

/**
 * Print a usage/help error (wrong arguments) and exit.
 * @param {string} command - The command that was misused
 * @param {string} usage - Usage string
 * @param {boolean} jsonMode
 */
export function exitWithUsage(command, usage, jsonMode = false) {
  if (jsonMode) {
    process.stdout.write(JSON.stringify({ error: `Invalid usage for '${command}'`, usage }) + '\n');
  } else {
    process.stderr.write(`Usage: ${usage}\n`);
  }
  process.exit(1);
}
