// @vitest-environment node

/**
 * Bot configuration durable ownership contract.
 *
 * Rust is the sole durable owner of `<vault>/.orion/bot-tokens.json`
 * (`bot_configure_platform`: snapshot -> atomic temp-file write ->
 * compensation -> coordinated host restart). The Node bot host starts from
 * the committed file but must never persist to it: a host-side writer would
 * silently reintroduce dual ownership of a credentials file with divergent
 * formatting and atomicity.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const botServiceSource = readFileSync(
  resolve(__dirname, '../../../../src-tauri/sidecar/bot/bot-service.mjs'),
  'utf-8',
);
const tokenStoreSource = readFileSync(
  resolve(__dirname, '../../../../src-tauri/sidecar/bot/token-store.mjs'),
  'utf-8',
);

describe('bot configuration durable ownership', () => {
  it('bot host has no configure command arm', () => {
    expect(botServiceSource).not.toMatch(/case\s+['"]configure['"]/);
  });

  it('bot host never persists through the token store', () => {
    expect(botServiceSource).not.toMatch(/tokenStore\s*\.\s*(write|remove)\s*\(/);
  });

  it('token store is read-only', () => {
    expect(tokenStoreSource).not.toMatch(/\b(writeFileSync|mkdirSync)\b/);
    expect(tokenStoreSource).not.toMatch(/^\s{2}(write|remove)\s*\(/m);
  });
});
