/**
 * The Tauri SQL plugin rejects any command the window's capability doesn't grant
 * ("plugin:sql|close not allowed by ACL"). connection.ts calls db.close() on sign-out
 * and on every vault switch; without `sql:allow-close` that call failed silently and
 * the previous profile's pool stayed open while the next profile's DB loaded.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '..', '..', '..');
const capability = JSON.parse(
  readFileSync(join(root, 'src-tauri/capabilities/default.json'), 'utf8'),
) as { permissions: Array<string | { identifier: string }> };
const granted = new Set(
  capability.permissions.map((p) => (typeof p === 'string' ? p : p.identifier)),
);
const connectionSource = readFileSync(join(root, 'src/db/connection.ts'), 'utf8');

describe('SQL plugin capability', () => {
  it('SQLCAP-001: grants close, which connection.ts uses on sign-out and vault switch', () => {
    expect(connectionSource).toMatch(/\bdb\.close\(/);
    expect(granted.has('sql:allow-close')).toBe(true);
  });

  it('SQLCAP-002: grants every SQL command the frontend calls', () => {
    for (const cmd of ['load', 'execute', 'select', 'close']) {
      expect(granted.has(`sql:allow-${cmd}`), `sql:allow-${cmd}`).toBe(true);
    }
  });
});
