/**
 * Token-contract self-check — type validation, undeclared var() refs, missing
 * schema tokens, unrecognized extras. AI-with-you: reports, never blocks.
 */
import { describe, expect, it } from 'vitest';

import {
  validateTokens,
  validateTokensCss,
  bindTokens,
  CANONICAL_TOKENS,
  DEFAULT_TOKENS,
} from '../../../../src-tauri/sidecar/design-systems/token-contract.mjs';

const issueFor = (r: any, token: string) => r.issues.find((i: any) => i.token === token);

describe('validateTokens', () => {
  it('passes a complete, well-typed token set (the default contract)', () => {
    const r = validateTokens(DEFAULT_TOKENS);
    expect(r.ok).toBe(true);
    expect(r.errorCount).toBe(0);
  });

  it('catches a wrong-typed token in a token set (accent as a length)', () => {
    // A wrong-typed `--accent` (e.g. a hand-edited tokens.css, or a var() ref
    // that resolves to the wrong kind) is caught by the self-check. Note: as of
    // B.1, bindTokens itself refuses to exact-match a wrong-typed source token,
    // so this validates a token RECORD directly — the self-check still guards
    // the non-binding write paths.
    const tokens = { ...DEFAULT_TOKENS, '--accent': '0.5rem' };
    const r = validateTokens(tokens);
    const issue = issueFor(r, '--accent');
    expect(issue?.severity).toBe('error');
    expect(issue?.message).toMatch(/not a valid color/);
    expect(r.ok).toBe(false);
  });

  it('bindTokens no longer binds a wrong-typed exact source token (B.1)', () => {
    // Regression lock for the B.1 hardening: `--accent: 0.5rem` falls back to the
    // neutral default instead of binding the length high-confidence.
    const { tokens } = bindTokens([{ name: '--accent', value: '0.5rem' }]);
    expect(tokens['--accent']).toBe(DEFAULT_TOKENS['--accent']);
    expect(validateTokens(tokens).ok).toBe(true); // the bound set is now clean
  });

  it('flags a var() reference to an undeclared token', () => {
    const tokens = { ...DEFAULT_TOKENS, '--accent': 'var(--nope)' };
    const r = validateTokens(tokens);
    const issue = issueFor(r, '--accent');
    expect(issue?.severity).toBe('error');
    expect(issue?.message).toMatch(/--nope/);
  });

  it('accepts a var() reference to a declared schema token', () => {
    const tokens = { ...DEFAULT_TOKENS, '--accent-on': 'var(--bg)' };
    const r = validateTokens(tokens);
    expect(issueFor(r, '--accent-on')).toBeUndefined();
  });

  it('flags a missing core token as an error and a missing structural token as a warning', () => {
    const tokens: Record<string, string> = { ...DEFAULT_TOKENS };
    delete tokens['--accent']; // core
    delete tokens['--text-xs']; // structural
    const r = validateTokens(tokens);
    expect(issueFor(r, '--accent')?.severity).toBe('error');
    expect(issueFor(r, '--text-xs')?.severity).toBe('warn');
  });

  it('warns on an unrecognized (non-schema) token', () => {
    const tokens = { ...DEFAULT_TOKENS, '--my-custom-thing': '#fff' };
    const r = validateTokens(tokens);
    expect(issueFor(r, '--my-custom-thing')?.severity).toBe('warn');
    // a stray extra is a warning, not an error — still ok.
    expect(r.ok).toBe(true);
  });

  it('is defensive about junk input', () => {
    const r = validateTokens(null as any);
    // every core token is missing → not ok, but it does not throw.
    expect(r.ok).toBe(false);
    expect(r.issues.length).toBeGreaterThan(0);
  });
});

describe('validateTokensCss', () => {
  it('parses a :root block and validates it', () => {
    const css = `:root {\n  --accent: #6366f1;\n  --bg: #fff;\n}`;
    const r = validateTokensCss(css);
    // --accent + --bg are valid colors; the rest are missing (core errors).
    expect(issueFor(r, '--accent')).toBeUndefined();
    expect(issueFor(r, '--bg')).toBeUndefined();
    expect(issueFor(r, '--fg')?.severity).toBe('error'); // missing core
  });

  it('round-trips a freshly rendered importer tokens.css as fully valid', () => {
    // Build a complete tokens record and serialize it to a :root block.
    const css =
      ':root {\n' +
      CANONICAL_TOKENS.map((t) => `  ${t.name}: ${DEFAULT_TOKENS[t.name]};`).join('\n') +
      '\n}';
    const r = validateTokensCss(css);
    expect(r.ok).toBe(true);
    expect(r.issues).toHaveLength(0);
  });
});
