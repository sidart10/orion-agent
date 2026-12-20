/**
 * Phase 3: Harden
 *
 * Tests for observability hardening:
 * - 3A: Sentry added to Cloudflare Worker (toucan-js middleware)
 * - 3B: Telemetry opt-out disables Sentry (frontend + Rust)
 * - 3C: Rust sentry::capture_message for soft errors
 * - 3D: Component-level error boundary inside AppShell
 * - 3E: Redact filenames from filesSummary in full mask mode
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import {
  getFilesTouchedSummary,
  trackFileTouched,
  resetFilesTracking,
} from '../../../src-tauri/sidecar/observability/langfuse-helpers.mjs';

// ============================================================================
// 3A: Sentry added to Cloudflare Worker
// ============================================================================
describe('3A: Worker Sentry middleware', () => {
  it('orion-worker/package.json includes toucan-js dependency', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const pkg = JSON.parse(
      readFileSync(join(__dirname, '../../../orion-worker/package.json'), 'utf-8')
    );

    expect(pkg.dependencies).toHaveProperty('toucan-js');
    expect(pkg.dependencies['toucan-js']).toMatch(/^\^4/);
  });

  it('index.ts imports Toucan from toucan-js', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const source = readFileSync(
      join(__dirname, '../../../orion-worker/src/index.ts'),
      'utf-8'
    );

    expect(source).toContain("{ Toucan }");
    expect(source).toContain("from 'toucan-js'");
  });

  it('Bindings type includes SENTRY_DSN', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const source = readFileSync(
      join(__dirname, '../../../orion-worker/src/index.ts'),
      'utf-8'
    );

    // SENTRY_DSN should already be in Bindings (verify it persists)
    expect(source).toContain('SENTRY_DSN');
  });

  it('Sentry middleware wraps requests and re-throws errors', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const source = readFileSync(
      join(__dirname, '../../../orion-worker/src/index.ts'),
      'utf-8'
    );

    // Middleware uses toucan-js Toucan class
    expect(source).toContain('new Toucan');
    // Must re-throw so Hono error handler fires
    expect(source).toContain('throw err');
    // Must NOT capture Authorization header (security)
    expect(source).toContain('allowedHeaders');
    expect(source).toContain('user-agent');
    expect(source).toContain('content-type');
  });

  it('Sentry middleware skips when SENTRY_DSN is not set', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const source = readFileSync(
      join(__dirname, '../../../orion-worker/src/index.ts'),
      'utf-8'
    );

    // Guard: skip if no DSN
    expect(source).toContain('!c.env.SENTRY_DSN');
  });

  it('Sentry middleware creates Toucan instance scoped to request', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const source = readFileSync(
      join(__dirname, '../../../orion-worker/src/index.ts'),
      'utf-8'
    );

    // Middleware creates a Toucan instance and captures exceptions
    expect(source).toContain('new Toucan');
    expect(source).toContain('sentry.captureException');
  });
});

// ============================================================================
// 3B: Telemetry opt-out disables Sentry
// ============================================================================
describe('3B: Telemetry opt-out', () => {
  it('sentry.ts checks telemetry opt-out before initialization', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const source = readFileSync(
      join(__dirname, '../../../src/lib/sentry.ts'),
      'utf-8'
    );

    expect(source).toContain('get_telemetry_opt_out');
    // Must check opt-out early in initSentry
    expect(source).toContain('optOut');
  });

  it('sentry.rs has get_telemetry_opt_out command', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const source = readFileSync(
      join(__dirname, '../../../src-tauri/src/commands/sentry.rs'),
      'utf-8'
    );

    expect(source).toContain('get_telemetry_opt_out');
    expect(source).toContain('ORION_TELEMETRY_OPT_OUT');
  });

  it('lib.rs checks opt-out before Sentry client init', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const source = readFileSync(
      join(__dirname, '../../../src-tauri/src/lib.rs'),
      'utf-8'
    );

    expect(source).toContain('ORION_TELEMETRY_OPT_OUT');
    expect(source).toContain('telemetry_opted_out');
  });

  it('lib.rs registers get_telemetry_opt_out in invoke_handler', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const source = readFileSync(
      join(__dirname, '../../../src-tauri/src/lib.rs'),
      'utf-8'
    );

    expect(source).toContain('get_telemetry_opt_out');
  });
});

// ============================================================================
// 3C: Rust sentry::capture_message for soft errors
// ============================================================================
describe('3C: Rust soft error capture', () => {
  it('lib.rs captures embedding init failure to Sentry', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const source = readFileSync(
      join(__dirname, '../../../src-tauri/src/lib.rs'),
      'utf-8'
    );

    // Must have sentry::capture_message near the embedding error
    expect(source).toContain('sentry::capture_message');
    expect(source).toContain('Embedding');
    expect(source).toContain('sentry::Level::Warning');
  });

  it('lib.rs captures DB init failure to Sentry', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const source = readFileSync(
      join(__dirname, '../../../src-tauri/src/lib.rs'),
      'utf-8'
    );

    // Must capture DB init deferred error
    expect(source).toContain('DB init deferred');
    expect(source).toContain('sentry::capture_message');
  });

  it('routing.rs captures parse errors to Sentry', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const source = readFileSync(
      join(__dirname, '../../../src-tauri/src/sidecar/registry/routing.rs'),
      'utf-8'
    );

    expect(source).toContain('sentry::capture_message');
    expect(source).toContain('Sidecar parse error');
    expect(source).toContain('sentry::Level::Warning');
  });

  it('lib.rs still has eprintln! for local debugging alongside Sentry capture', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const source = readFileSync(
      join(__dirname, '../../../src-tauri/src/lib.rs'),
      'utf-8'
    );

    // Both eprintln and sentry::capture_message should co-exist
    expect(source).toContain('eprintln!');
    expect(source).toContain('sentry::capture_message');
  });
});

// ============================================================================
// 3D: Component-level error boundary inside AppShell
// ============================================================================
describe('3D: AppErrorBoundary', () => {
  it('AppErrorBoundary.tsx exists and is a class component', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const source = readFileSync(
      join(__dirname, '../../../src/components/layout/AppErrorBoundary.tsx'),
      'utf-8'
    );

    expect(source).toContain('class AppErrorBoundary');
    expect(source).toContain('React.Component');
    expect(source).toContain('getDerivedStateFromError');
    expect(source).toContain('componentDidCatch');
  });

  it('AppErrorBoundary captures errors to Sentry with component boundary tag', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const source = readFileSync(
      join(__dirname, '../../../src/components/layout/AppErrorBoundary.tsx'),
      'utf-8'
    );

    expect(source).toContain('Sentry.captureException');
    expect(source).toContain("boundary: 'component'");
  });

  it('AppErrorBoundary uses Orion design tokens (no raw Tailwind colors)', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const source = readFileSync(
      join(__dirname, '../../../src/components/layout/AppErrorBoundary.tsx'),
      'utf-8'
    );

    // Must use design tokens
    expect(source).toContain('bg-orion-bg');
    expect(source).toContain('text-orion-fg');
    expect(source).toContain('text-orion-fg-muted');
    // Must use font-serif for heading
    expect(source).toContain('font-serif');
    // Gold hover pattern for button
    expect(source).toContain('hover:bg-orion-gold');
    expect(source).toContain('hover:text-[#1A1A1A]');

    // Must NOT have raw Tailwind colors
    expect(source).not.toMatch(/text-gray-/);
    expect(source).not.toMatch(/bg-gray-/);
    expect(source).not.toMatch(/text-red-/);
    expect(source).not.toMatch(/bg-red-/);
    // Must NOT have rounded-* classes (global border-radius: 0 !important)
    expect(source).not.toMatch(/rounded-/);
    // Must NOT have dark: variants
    expect(source).not.toMatch(/dark:/);
  });

  it('AppErrorBoundary has a "Reload panel" reset button', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const source = readFileSync(
      join(__dirname, '../../../src/components/layout/AppErrorBoundary.tsx'),
      'utf-8'
    );

    expect(source).toContain('Reload panel');
    // Must reset state
    expect(source).toContain('hasError: false');
  });

  it('AppShell.tsx wraps main content with AppErrorBoundary', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const source = readFileSync(
      join(__dirname, '../../../src/components/layout/AppShell.tsx'),
      'utf-8'
    );

    expect(source).toContain('AppErrorBoundary');
    // Quote-style tolerant (file uses double quotes after prettier pass)
    expect(source).toMatch(/from ["']\.\/AppErrorBoundary["']/);
  });
});

// ============================================================================
// 3E: Redact filenames from filesSummary in full mask mode
// ============================================================================
describe('3E: filesSummary filename redaction', () => {
  beforeEach(() => {
    resetFilesTracking();
    // Clear env vars
    delete process.env.LANGFUSE_MASK_LEVEL;
  });

  afterEach(() => {
    resetFilesTracking();
    delete process.env.LANGFUSE_MASK_LEVEL;
  });

  it('returns counts-only when LANGFUSE_MASK_LEVEL=full', () => {
    trackFileTouched('/home/user/secrets.env', 'read');
    trackFileTouched('/home/user/config.yaml', 'read');
    trackFileTouched('/home/user/output.json', 'write');

    process.env.LANGFUSE_MASK_LEVEL = 'full';
    const summary = getFilesTouchedSummary();

    expect(summary).toBe('2 files read, 1 file written');
    // Must NOT contain any filenames
    expect(summary).not.toContain('secrets.env');
    expect(summary).not.toContain('config.yaml');
    expect(summary).not.toContain('output.json');
  });

  it('includes basenames when LANGFUSE_MASK_LEVEL=light', () => {
    trackFileTouched('/home/user/data.json', 'read');
    trackFileTouched('/home/user/output.md', 'write');

    process.env.LANGFUSE_MASK_LEVEL = 'light';
    const summary = getFilesTouchedSummary();

    expect(summary).toContain('data.json');
    expect(summary).toContain('output.md');
  });

  it('includes basenames when LANGFUSE_MASK_LEVEL=none', () => {
    trackFileTouched('/home/user/app.ts', 'read');

    process.env.LANGFUSE_MASK_LEVEL = 'none';
    const summary = getFilesTouchedSummary();

    expect(summary).toContain('app.ts');
  });

  it('includes basenames when LANGFUSE_MASK_LEVEL is unset (default)', () => {
    trackFileTouched('/home/user/index.js', 'read');

    const summary = getFilesTouchedSummary();

    expect(summary).toContain('index.js');
  });

  it('returns "0 files touched" for empty state in all modes', () => {
    process.env.LANGFUSE_MASK_LEVEL = 'full';
    expect(getFilesTouchedSummary()).toBe('0 files touched');

    process.env.LANGFUSE_MASK_LEVEL = 'none';
    expect(getFilesTouchedSummary()).toBe('0 files touched');
  });

  it('full mask: preserves count accuracy with large file counts', () => {
    for (let i = 0; i < 15; i++) {
      trackFileTouched(`/path/file${i}.ts`, 'read');
    }
    for (let i = 0; i < 3; i++) {
      trackFileTouched(`/path/out${i}.json`, 'write');
    }

    process.env.LANGFUSE_MASK_LEVEL = 'full';
    const summary = getFilesTouchedSummary();

    expect(summary).toBe('15 files read, 3 files written');
    // Must NOT contain actual filenames (file0.ts, out0.json etc.)
    expect(summary).not.toContain('file0');
    expect(summary).not.toContain('.ts');
    expect(summary).not.toContain('.json');
  });
});
