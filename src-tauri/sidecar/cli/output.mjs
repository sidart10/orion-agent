/**
 * CLI Output Formatting
 *
 * Handles --json mode (machine-readable) and human-readable text output.
 */

/**
 * Write data to stdout.
 * @param {any} data - Data to output
 * @param {boolean} jsonMode - If true, output as single-line JSON
 */
export function output(data, jsonMode = false) {
  if (jsonMode) {
    process.stdout.write(JSON.stringify(data) + '\n');
  } else {
    process.stdout.write(
      typeof data === 'string' ? data + '\n' : JSON.stringify(data, null, 2) + '\n'
    );
  }
}

/**
 * Output a table in human-readable format, or JSON array in json mode.
 * @param {Array<Record<string, any>>} rows
 * @param {string[]} columns - Column keys to display
 * @param {boolean} jsonMode
 */
export function outputTable(rows, columns, jsonMode = false) {
  if (jsonMode) {
    // Filter to specified columns only — prevents leaking internal fields (e.g., payload, last_error)
    const filtered = rows.map(row =>
      Object.fromEntries(columns.map(col => [col, row[col]]))
    );
    output(filtered, true);
    return;
  }
  if (rows.length === 0) {
    process.stdout.write('(no results)\n');
    return;
  }
  // Simple column-aligned text table
  const widths = columns.map(col =>
    Math.max(col.length, ...rows.map(r => String(r[col] ?? '').length))
  );
  // Header
  const header = columns.map((col, i) => col.padEnd(widths[i])).join('  ');
  process.stdout.write(header + '\n');
  process.stdout.write(columns.map((_, i) => '─'.repeat(widths[i])).join('──') + '\n');
  // Rows
  for (const row of rows) {
    const line = columns.map((col, i) => String(row[col] ?? '').padEnd(widths[i])).join('  ');
    process.stdout.write(line + '\n');
  }
}
