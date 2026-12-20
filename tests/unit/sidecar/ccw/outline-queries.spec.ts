/**
 * CCW Outline Queries Tests
 *
 * Tests for outline-queries.mjs exports: detectLanguage,
 * getSupportedLanguages, LANGUAGE_CONFIGS.
 * Covers language detection from file extensions, hint support,
 * and configuration completeness.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

let mod: any;

beforeEach(async () => {
  vi.resetModules();
  mod = await import('../../../../src-tauri/sidecar/ccw/tools/outline-queries.mjs');
});

// ── LANGUAGE_CONFIGS ───────────────────────────────────────────────────

describe('LANGUAGE_CONFIGS', () => {
  it('is an object with entries for all supported languages', () => {
    expect(typeof mod.LANGUAGE_CONFIGS).toBe('object');
    expect(mod.LANGUAGE_CONFIGS.typescript).toBeDefined();
    expect(mod.LANGUAGE_CONFIGS.tsx).toBeDefined();
    expect(mod.LANGUAGE_CONFIGS.javascript).toBeDefined();
    expect(mod.LANGUAGE_CONFIGS.python).toBeDefined();
    expect(mod.LANGUAGE_CONFIGS.go).toBeDefined();
    expect(mod.LANGUAGE_CONFIGS.rust).toBeDefined();
    expect(mod.LANGUAGE_CONFIGS.java).toBeDefined();
    expect(mod.LANGUAGE_CONFIGS.csharp).toBeDefined();
    expect(mod.LANGUAGE_CONFIGS.c).toBeDefined();
    expect(mod.LANGUAGE_CONFIGS.cpp).toBeDefined();
    expect(mod.LANGUAGE_CONFIGS.ruby).toBeDefined();
  });

  it('each config has grammarName, extensions, and symbolQuery', () => {
    for (const [lang, config] of Object.entries(mod.LANGUAGE_CONFIGS) as [string, any][]) {
      expect(config.grammarName, `${lang} missing grammarName`).toBeDefined();
      expect(Array.isArray(config.extensions), `${lang} extensions not array`).toBe(true);
      expect(config.extensions.length, `${lang} has no extensions`).toBeGreaterThan(0);
      expect(typeof config.symbolQuery, `${lang} symbolQuery not string`).toBe('string');
      expect(config.symbolQuery.length, `${lang} symbolQuery is empty`).toBeGreaterThan(0);
    }
  });

  it('has correct grammar names for each language', () => {
    expect(mod.LANGUAGE_CONFIGS.typescript.grammarName).toBe('typescript');
    expect(mod.LANGUAGE_CONFIGS.csharp.grammarName).toBe('c_sharp');
    expect(mod.LANGUAGE_CONFIGS.cpp.grammarName).toBe('cpp');
    expect(mod.LANGUAGE_CONFIGS.ruby.grammarName).toBe('ruby');
  });
});

// ── detectLanguage ─────────────────────────────────────────────────────

describe('detectLanguage', () => {
  it('detects TypeScript from .ts extension', () => {
    const config = mod.detectLanguage('file.ts');
    expect(config).toBeDefined();
    expect(config.grammarName).toBe('typescript');
  });

  it('detects TSX from .tsx extension', () => {
    const config = mod.detectLanguage('Component.tsx');
    expect(config).toBeDefined();
    expect(config.grammarName).toBe('tsx');
  });

  it('detects JavaScript from .js extension', () => {
    const config = mod.detectLanguage('script.js');
    expect(config).toBeDefined();
    expect(config.grammarName).toBe('javascript');
  });

  it('detects JavaScript from .mjs extension', () => {
    const config = mod.detectLanguage('module.mjs');
    expect(config).toBeDefined();
    expect(config.grammarName).toBe('javascript');
  });

  it('detects Python from .py extension', () => {
    const config = mod.detectLanguage('main.py');
    expect(config).toBeDefined();
    expect(config.grammarName).toBe('python');
  });

  it('detects Rust from .rs extension', () => {
    const config = mod.detectLanguage('lib.rs');
    expect(config).toBeDefined();
    expect(config.grammarName).toBe('rust');
  });

  it('detects Go from .go extension', () => {
    const config = mod.detectLanguage('main.go');
    expect(config).toBeDefined();
    expect(config.grammarName).toBe('go');
  });

  it('detects Java from .java extension', () => {
    const config = mod.detectLanguage('Main.java');
    expect(config).toBeDefined();
    expect(config.grammarName).toBe('java');
  });

  it('detects C from .c extension', () => {
    const config = mod.detectLanguage('main.c');
    expect(config).toBeDefined();
    expect(config.grammarName).toBe('c');
  });

  it('detects C from .h extension', () => {
    const config = mod.detectLanguage('header.h');
    expect(config).toBeDefined();
    expect(config.grammarName).toBe('c');
  });

  it('detects C++ from .cpp extension', () => {
    const config = mod.detectLanguage('main.cpp');
    expect(config).toBeDefined();
    expect(config.grammarName).toBe('cpp');
  });

  it('detects C# from .cs extension', () => {
    const config = mod.detectLanguage('Program.cs');
    expect(config).toBeDefined();
    expect(config.grammarName).toBe('c_sharp');
  });

  it('detects Ruby from .rb extension', () => {
    const config = mod.detectLanguage('app.rb');
    expect(config).toBeDefined();
    expect(config.grammarName).toBe('ruby');
  });

  it('returns null for unsupported extensions', () => {
    expect(mod.detectLanguage('file.txt')).toBeNull();
    expect(mod.detectLanguage('file.css')).toBeNull();
    expect(mod.detectLanguage('file.html')).toBeNull();
  });

  it('uses hint over extension when provided', () => {
    const config = mod.detectLanguage('file.txt', 'python');
    expect(config).toBeDefined();
    expect(config.grammarName).toBe('python');
  });

  it('handles case-insensitive extension', () => {
    const config = mod.detectLanguage('FILE.TS');
    expect(config).toBeDefined();
    expect(config.grammarName).toBe('typescript');
  });

  it('handles paths with directories', () => {
    const config = mod.detectLanguage('/some/path/to/file.rs');
    expect(config).toBeDefined();
    expect(config.grammarName).toBe('rust');
  });
});

// ── getSupportedLanguages ──────────────────────────────────────────────

describe('getSupportedLanguages', () => {
  it('returns an array of language name strings', () => {
    const langs = mod.getSupportedLanguages();
    expect(Array.isArray(langs)).toBe(true);
    expect(langs.length).toBeGreaterThan(0);
    for (const lang of langs) {
      expect(typeof lang).toBe('string');
    }
  });

  it('includes all expected languages', () => {
    const langs = mod.getSupportedLanguages();
    expect(langs).toContain('typescript');
    expect(langs).toContain('javascript');
    expect(langs).toContain('python');
    expect(langs).toContain('rust');
    expect(langs).toContain('go');
    expect(langs).toContain('java');
    expect(langs).toContain('c');
    expect(langs).toContain('cpp');
    expect(langs).toContain('csharp');
    expect(langs).toContain('ruby');
  });

  it('returns the same keys as LANGUAGE_CONFIGS', () => {
    const langs = mod.getSupportedLanguages();
    const configKeys = Object.keys(mod.LANGUAGE_CONFIGS);
    expect(langs.sort()).toEqual(configKeys.sort());
  });
});
