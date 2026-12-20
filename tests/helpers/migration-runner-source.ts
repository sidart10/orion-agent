/**
 * Source-level helpers for migration specs that inspect `src/db/migrations/runner.ts`.
 *
 * Specs must not pin a literal `LATEST_MIGRATION_VERSION` — every new migration
 * bumps it and silently breaks every older spec that hard-coded the old value.
 * Assert lower bounds and chaining instead.
 */

/** Parse `export const LATEST_MIGRATION_VERSION = N;` from runner.ts source. */
export function parseLatestMigrationVersion(runnerSource: string): number {
  const match = runnerSource.match(/export const LATEST_MIGRATION_VERSION = (\d+);/);
  if (!match) throw new Error('LATEST_MIGRATION_VERSION declaration not found in runner.ts');
  return Number(match[1]);
}

/** The body of `applyMigrations()` (from its declaration to end of file). */
export function applyMigrationsBody(runnerSource: string): string {
  const start = runnerSource.indexOf('export async function applyMigrations(');
  if (start === -1) throw new Error('applyMigrations() not found in runner.ts');
  return runnerSource.slice(start);
}

/** Highest NNNN among `await applyMigrationNNNN(db);` calls chained in applyMigrations(). */
export function highestChainedMigration(runnerSource: string): number {
  const versions = [...applyMigrationsBody(runnerSource).matchAll(/await applyMigration(\d{4})\(db\);/g)].map(
    (m) => Number(m[1]),
  );
  if (versions.length === 0) throw new Error('no chained applyMigrationNNNN calls found');
  return Math.max(...versions);
}
