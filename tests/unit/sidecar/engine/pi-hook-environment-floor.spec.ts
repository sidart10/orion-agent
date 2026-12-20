import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('Pi hook child environment floor', () => {
  it('routes hook scripts through the sole safe-child API without ambient inheritance', () => {
    const source = readFileSync(
      'src-tauri/sidecar/engine/pi-hook-adapter.mjs',
      'utf8',
    );
    expect(source).toMatch(/env:\s*buildSafeChildEnv\(['"]pi-hook['"]\)/);
    expect(source).not.toMatch(/env:\s*process\.env/);
  });
});
