import { defineConfig, defineProject } from 'vitest/config';
import path from 'path';
import react from '@vitejs/plugin-react';

/**
 * Vitest Configuration for Orion Agent
 *
 * This configuration defines multiple test projects:
 * - unit: Standard unit tests
 * - integration: Integration tests
 * - xstate-tests: XState state machine model-based tests
 *
 * Run specific projects:
 * - npx vitest run --project=unit
 * - npx vitest run --project=xstate-tests
 *
 * @see https://vitest.dev/config/
 */
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
const dirname =
  typeof __dirname !== 'undefined' ? __dirname : path.dirname(fileURLToPath(import.meta.url));

// Sidecar code resolves its packages from src-tauri/sidecar/node_modules while
// test files resolve the same specifiers from the root node_modules. Vitest
// keys vi.mock() registrations by RESOLVED module id, so two physical copies of
// one package mean the mock registered from the test never intercepts the copy
// the sidecar module actually imports ("Number of calls: 0" failures). Pin each
// dual-copy package to a single physical file — checkout-relative, so it works
// in the primary checkout, any git worktree, and CI alike. Prefer the sidecar
// copy (what production uses); fall back to the root copy when sidecar deps are
// not installed.
const sidecarPkg = (name: string): string => {
  const sidecar = path.resolve(dirname, 'src-tauri/sidecar/node_modules', name);
  return existsSync(sidecar) ? sidecar : path.resolve(dirname, 'node_modules', name);
};


export default defineConfig({
  plugins: [react()],
  resolve: {
    // Array form: the module-identity pins below need regex `find` patterns,
    // which the object form does not support.
    alias: [
      { find: '@', replacement: path.resolve(__dirname, './src') },
      { find: '@orion/ui', replacement: path.resolve(__dirname, './src/components/ui') },
      {
        find: '@a2ui-runtime',
        replacement: path.resolve(__dirname, './src/packages/a2ui-runtime'),
      },
      // Sidecar packages live in src-tauri/sidecar/node_modules, not root.
      // Alias them so tests can import sidecar modules that depend on them.
      {
        find: 'grammy',
        replacement: path.resolve(__dirname, 'src-tauri/sidecar/node_modules/grammy'),
      },
      // Module-identity pins (see sidecarPkg above). Replacements point at the
      // exact files the packages' exports maps resolve to under the "import"
      // condition, so aliased and non-aliased resolution land on the same file.
      {
        find: /^@earendil-works\/pi-ai\/compat$/,
        replacement: path.join(sidecarPkg('@earendil-works/pi-ai'), 'dist/compat.js'),
      },
      {
        find: /^@earendil-works\/pi-coding-agent$/,
        replacement: path.join(sidecarPkg('@earendil-works/pi-coding-agent'), 'dist/index.js'),
      },
      // The MCP SDK's exports map is a uniform "./<sub>.js" → "./dist/esm/<sub>.js"
      // mirror for every .js subpath (import condition), so a regex rewrite is
      // exactly equivalent to normal resolution — minus the dual-copy split.
      {
        find: /^@modelcontextprotocol\/sdk\/(.+\.js)$/,
        replacement: path.join(sidecarPkg('@modelcontextprotocol/sdk'), 'dist/esm') + '/$1',
      },
    ],
  },
  test: {
    // Global test settings
    globals: true,
    environment: 'jsdom',
    // Keep the root config project-neutral. Vitest merges root and project
    // include/exclude arrays, so a broad root include leaks non-unit tests into
    // `--project=unit` and non-integration tests into `--project=integration`.
    include: [],
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      'tests/e2e/**',
      'tests/api/**',
      'tests/visual/**',
    ],
    // Required for userEvent + vi.useFakeTimers() compatibility in React 19.
    // Without shouldAdvanceTime, userEvent.click() deadlocks because its
    // internal delays never resolve when timers are fully faked.
    fakeTimers: {
      shouldAdvanceTime: true,
    },
    coverage: {
      provider: 'v8',
      reporter: ['text', 'text-summary', 'json-summary', 'html'],
      reportsDirectory: './coverage',
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        'src/**/*.spec.{ts,tsx}',
        'src/**/*.test.{ts,tsx}',
        'src/**/*.d.ts',
        'src/**/types.ts',
        'src/**/index.ts',
      ],
    },
    // Project-specific configurations
    projects: [
      // Unit tests project
      {
        extends: true,
        test: {
          name: 'unit',
          root: '.',
          include: ['tests/unit/**/*.{test,spec}.{ts,tsx}'],
          exclude: [
            'tests/unit/**/*.xstate-test.ts',
            'tests/integration/**',
          ],
          environment: 'jsdom',
          setupFiles: ['./tests/setup.tsx'],
          testTimeout: 15000,
          // Unit tests may exceed 5s default under parallel load
          // Enable mocking for sidecar .mjs files (ESM modules). Exclude
          // node_modules/@sinclair (typebox): vitest 4.1's transform of typebox's
          // circular ESM submodule graph throws at module init ("Cannot read
          // properties of undefined (reading 'defineProperty')"), erroring any
          // spec that transitively imports it (tool-surface + mcp-bridge schema
          // snapshots). typebox loads fine when externalized (native ESM), so
          // exclude only @sinclair and keep all other sidecar inlining intact.
          server: {
            deps: {
              inline: [/src-tauri\/sidecar\/(?!node_modules\/@sinclair)/],
            },
          },
        },
      },
      // Integration tests project
      {
        extends: true,
        test: {
          name: 'integration',
          root: '.',
          include: ['tests/integration/**/*.{test,spec}.{ts,tsx}'],
          exclude: [
            'tests/unit/**',
            'tests/accessibility/**',
            'tests/fixtures/**',
            'tests/security/**',
            'tests/performance/**',
            'tests/visual/**',
            'tests/alias-smoke.spec.ts',
          ],
          environment: 'jsdom',
          setupFiles: ['./tests/setup.tsx'],
          testTimeout: 30000,
          hookTimeout: 15000,
        },
      },
      // XState model-based tests project
      {
        extends: true,
        test: {
          name: 'xstate-tests',
          root: '.',
          include: ['tests/**/*.xstate-test.ts'],
          environment: 'jsdom',
          setupFiles: ['./tests/setup.tsx'],
          testTimeout: 30000,
          // XState tests may need more time for path exploration
          hookTimeout: 10000,
        },
      },
    ],
  },
});
