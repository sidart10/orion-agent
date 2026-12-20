/**
 * Keyword Detector Tests
 *
 * Verifies keyword detection, priority ordering, conflict resolution,
 * and text sanitization.
 */

import { describe, it, expect } from 'vitest';
import {
  detectKeywords,
  getAllKeywords,
  getPrimaryKeyword,
  sanitizeText,
} from '../../../../src-tauri/sidecar/ccw/hooks/keyword-detector.mjs';

describe('sanitizeText', () => {
  it('returns empty string for falsy input', () => {
    expect(sanitizeText('')).toBe('');
    expect(sanitizeText(null)).toBe('');
    expect(sanitizeText(undefined)).toBe('');
  });

  it('removes XML tags', () => {
    expect(sanitizeText('<tag>team</tag>')).toBe('team');
  });

  it('removes self-closing XML tags', () => {
    expect(sanitizeText('hello <br /> world')).toBe('hello  world');
  });

  it('removes URLs', () => {
    const result = sanitizeText('check https://example.com/autopilot please');
    expect(result).not.toContain('https://');
    expect(result).toContain('please');
  });

  it('removes fenced code blocks', () => {
    const result = sanitizeText('hello ```\nteam\n``` world');
    expect(result).not.toContain('team');
    expect(result).toContain('hello');
  });

  it('removes inline code', () => {
    const result = sanitizeText('use `team` command');
    expect(result).not.toContain('team');
    expect(result).toContain('use');
  });

  it('removes file paths', () => {
    const result = sanitizeText('file at /usr/local/bin/team here');
    expect(result).toContain('here');
  });
});

describe('detectKeywords', () => {
  it('returns null for empty text', () => {
    expect(detectKeywords('')).toBeNull();
  });

  it('detects cancel keyword', () => {
    const result = detectKeywords('cancel the build');
    expect(result).not.toBeNull();
    expect(result!.type).toBe('cancel');
  });

  it('detects autopilot keyword', () => {
    const result = detectKeywords('run in autopilot mode');
    expect(result).not.toBeNull();
    expect(result!.type).toBe('autopilot');
  });

  it('detects plan keyword', () => {
    const result = detectKeywords('plan the feature');
    expect(result).not.toBeNull();
    expect(result!.type).toBe('plan');
  });

  it('detects tdd keyword', () => {
    const result = detectKeywords('use tdd approach');
    expect(result).not.toBeNull();
    expect(result!.type).toBe('tdd');
  });

  it('is case-insensitive', () => {
    const result = detectKeywords('AUTOPILOT this');
    expect(result).not.toBeNull();
    expect(result!.type).toBe('autopilot');
  });

  it('returns higher-priority keyword when multiple present', () => {
    // cancel is higher priority than plan
    const result = detectKeywords('cancel the plan');
    expect(result).not.toBeNull();
    expect(result!.type).toBe('cancel');
  });

  it('skips team when teamEnabled is false', () => {
    const result = detectKeywords('team up', { teamEnabled: false });
    expect(result).toBeNull();
  });

  it('detects team when teamEnabled (default)', () => {
    const result = detectKeywords('team up');
    expect(result).not.toBeNull();
    expect(result!.type).toBe('team');
  });

  it('does NOT detect "my team" (negative lookbehind)', () => {
    const result = detectKeywords('my team is great');
    // "my team" is filtered by negative lookbehind
    expect(result).toBeNull();
  });

  it('does NOT detect "the team" (negative lookbehind)', () => {
    expect(detectKeywords('the team works well')).toBeNull();
  });

  it('detects swarm with agent count', () => {
    const result = detectKeywords('swarm 5 agents');
    expect(result).not.toBeNull();
    expect(result!.type).toBe('swarm');
  });

  it('does NOT detect bare "swarm" without count', () => {
    expect(detectKeywords('swarm mode')).toBeNull();
  });

  it('ignores keywords inside code blocks', () => {
    expect(detectKeywords('```\nautopilot\n```')).toBeNull();
  });

  it('ignores keywords inside inline code', () => {
    expect(detectKeywords('use `autopilot` var')).toBeNull();
  });
});

describe('getAllKeywords', () => {
  it('returns empty array for no matches', () => {
    expect(getAllKeywords('hello world')).toEqual([]);
  });

  it('cancel suppresses all other keywords', () => {
    const results = getAllKeywords('cancel the autopilot plan');
    expect(results.length).toBe(1);
    expect(results[0].type).toBe('cancel');
  });

  it('team removes autopilot from results', () => {
    const results = getAllKeywords('team autopilot');
    const types = results.map((r: any) => r.type);
    expect(types).toContain('team');
    expect(types).not.toContain('autopilot');
  });
});

describe('getPrimaryKeyword', () => {
  it('returns null for no matches', () => {
    expect(getPrimaryKeyword('hello world')).toBeNull();
  });

  it('returns the highest-priority keyword', () => {
    const result = getPrimaryKeyword('use tdd and plan');
    expect(result).not.toBeNull();
    // plan is higher priority than tdd
    expect(result!.type).toBe('plan');
  });
});
