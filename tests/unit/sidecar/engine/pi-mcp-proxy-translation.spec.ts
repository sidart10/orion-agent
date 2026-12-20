/**
 * Regression test for the Pi-only mcp proxy translation reminder
 * (Phase 5 — PEX-extend-mcp-proxy-internal-2026-04-28, EXEC-008 Strategy A).
 *
 * Asserts:
 *   - The reminder file exists at the canonical path.
 *   - It teaches the translation (mcp__<server>__<tool> → mcp.call(...)).
 *   - It includes worked examples for orion-tools, orion, and canvas servers.
 *   - It mentions the JSON-encoded args contract.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const REMINDER_PATH = join(
  process.cwd(),
  'prompts',
  'system-reminders',
  'pi-mcp-proxy-translation.md',
);

describe('pi-mcp-proxy-translation reminder', () => {
  it('exists at the canonical path', () => {
    expect(existsSync(REMINDER_PATH)).toBe(true);
  });

  it('teaches the translation rule', () => {
    const body = readFileSync(REMINDER_PATH, 'utf8');
    // Both forms appear in worked examples
    expect(body).toMatch(/mcp__/);
    expect(body).toMatch(/mcp\(\s*\{/);
    // Translation rule diagram
    expect(body).toMatch(/becomes/);
  });

  it('mentions JSON-encoded string for args (correctness contract)', () => {
    const body = readFileSync(REMINDER_PATH, 'utf8');
    expect(body).toMatch(/JSON-encoded string/);
  });

  it('covers all three internal SDK MCP servers', () => {
    const body = readFileSync(REMINDER_PATH, 'utf8');
    expect(body).toMatch(/orion-tools/);
    expect(body).toMatch(/orion(?!-tools)/); // bare orion server
    expect(body).toMatch(/canvas/);
  });

  it('teaches discovery via mcp.search and mcp.describe', () => {
    const body = readFileSync(REMINDER_PATH, 'utf8');
    expect(body).toMatch(/search/);
    expect(body).toMatch(/describe/);
  });
});
