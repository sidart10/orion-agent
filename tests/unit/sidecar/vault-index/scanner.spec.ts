import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { scanVaultBundle } from '../../../../src-tauri/sidecar/vault-index/scanner.mjs';

const root = join(process.cwd(), 'tests', 'fixtures', 'vault-index-maintenance', 'resources-vault');

describe('vault-index scanner', () => {
  it('builds read-only evidence and excludes session logs, secrets, and noisy folders', () => {
    const scan = scanVaultBundle(root, { path: 'Resources/research' });

    expect(scan.bundle.path).toBe('Resources/research');
    expect(scan.bundle.manifest.hasManagedContents).toBe(false);
    expect(scan.entries.some((entry: any) => entry.path.endsWith('ga4-export.md'))).toBe(true);
    expect(scan.denied.some((entry: any) => entry.path.endsWith('private.pem'))).toBe(true);
    expect(scan.omittedFolders.some((entry: any) => entry.reason === 'session-log-source')).toBe(true);
    expect(scan.snippets.map((s: any) => s.text).join('\n')).not.toContain('synthetic session log');
  });

  it('reports possible double frontmatter without attempting repair', () => {
    const scan = scanVaultBundle(root, { path: join('Resources', 'malformed') });
    expect(scan.bundle.manifest.parseIssues).toContainEqual({
      path: 'index.md',
      issue: 'possible-double-frontmatter',
    });
  });
});
