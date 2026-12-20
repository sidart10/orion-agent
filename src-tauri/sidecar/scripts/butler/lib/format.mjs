/**
 * Shared output formatter for butler runtime scripts.
 * All scripts return structured JSON to stdout.
 */

export function outputJson(data) {
  process.stdout.write(JSON.stringify(data, null, 2));
}

export function outputError(message, code = 'SCRIPT_ERROR') {
  process.stdout.write(JSON.stringify({ error: true, code, message }));
  process.exit(1);
}

export function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const key = argv[i].slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        args[key] = next;
        i++;
      } else {
        args[key] = true;
      }
    }
  }
  return args;
}
