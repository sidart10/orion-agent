/**
 * Tests for project-auto-detect-hook.mjs
 *
 * Tests the UserPromptSubmit hook that keyword-matches user messages
 * against PARA projects and emits projectContextChange events.
 *
 * Pure functions (matchProject, extractKeywords) are tested directly.
 * The hook factory is tested via DI mocks.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { join } from 'path';
import { homedir } from 'os';

// The module exports pure functions + hook factory
// We mock fs so scanProjects() works without real filesystem
// ESM modules need `default` export to satisfy `import fs from 'fs'` patterns
vi.mock('fs', () => {
  const mock = {
    readdirSync: vi.fn(() => []),
    readFileSync: vi.fn(() => ''),
    existsSync: vi.fn(() => false),
  };
  return { ...mock, default: mock };
});

// Must import AFTER vi.mock
const {
  extractKeywords,
  matchProject,
  scanProjects,
  createProjectAutoDetectHook,
  _resetAutoDetectState,
} = await import('../../../src-tauri/sidecar/hooks/project-auto-detect-hook.mjs');

const { readdirSync, readFileSync } = await import('fs');

// ---------------------------------------------------------------------------
// Test data
// ---------------------------------------------------------------------------

function makeProject(name: string, slug: string, keywords: string[]) {
  return {
    name,
    slug,
    path: join(homedir(), 'Orion', 'Projects', slug),
    keywords,
  };
}

const WEBSITE_PROJECT = makeProject('Website Redesign', 'website-redesign', [
  'website', 'redesign', 'frontend', 'landing',
]);

const MOBILE_APP_PROJECT = makeProject('Mobile App', 'mobile-app', [
  'mobile', 'app', 'ios', 'android', 'flutter',
]);

const ECOMMERCE_PROJECT = makeProject('E-Commerce Platform', 'ecommerce-platform', [
  'ecommerce', 'platform', 'checkout', 'payments', 'cart', 'inventory',
]);

const SHORT_NAME_PROJECT = makeProject('AI', 'ai-research', [
  'artificial', 'intelligence', 'research', 'machine', 'learning',
]);

const ALL_PROJECTS = [WEBSITE_PROJECT, MOBILE_APP_PROJECT, ECOMMERCE_PROJECT, SHORT_NAME_PROJECT];

// ---------------------------------------------------------------------------
// extractKeywords
// ---------------------------------------------------------------------------

describe('extractKeywords', () => {
  it('extracts words from name, slug, tags, and description', () => {
    const keywords = extractKeywords(
      'Website Redesign',
      'website-redesign',
      ['frontend', 'ux'],
      'Redesigning the company landing page',
    );
    expect(keywords).toContain('website');
    expect(keywords).toContain('redesign');
    expect(keywords).toContain('frontend');
    expect(keywords).toContain('landing');
    expect(keywords).toContain('page');
  });

  it('filters out stopwords', () => {
    const keywords = extractKeywords('The Big Project', 'the-big-project', null, null);
    expect(keywords).not.toContain('the');
    expect(keywords).toContain('big');
    expect(keywords).toContain('project');
  });

  it('filters out short words (< 3 chars)', () => {
    const keywords = extractKeywords('AI ML DL', 'ai-ml-dl', null, null);
    // All are < 3 chars
    expect(keywords).toHaveLength(0);
  });

  it('handles null/undefined inputs gracefully', () => {
    const keywords = extractKeywords(null, null, null, null);
    expect(keywords).toEqual([]);
  });

  it('deduplicates keywords from multiple sources', () => {
    const keywords = extractKeywords('website', 'website', ['website'], 'website stuff');
    const websiteCount = keywords.filter((k: string) => k === 'website').length;
    expect(websiteCount).toBe(1);
  });

  it('lowercases all keywords', () => {
    const keywords = extractKeywords('MyProject', 'my-project', ['TypeScript'], 'React App');
    expect(keywords.every((k: string) => k === k.toLowerCase())).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// matchProject
// ---------------------------------------------------------------------------

describe('matchProject', () => {
  describe('returns null for low-confidence matches', () => {
    it('returns null for empty prompt', () => {
      expect(matchProject('', ALL_PROJECTS)).toBeNull();
    });

    it('returns null for null prompt', () => {
      expect(matchProject(null, ALL_PROJECTS)).toBeNull();
    });

    it('returns null for empty projects array', () => {
      expect(matchProject('hello world project', [])).toBeNull();
    });

    it('returns null for all-stopword prompt', () => {
      expect(matchProject('the and for with from', ALL_PROJECTS)).toBeNull();
    });

    it('returns null for 1-2 keyword hits (below threshold)', () => {
      // Only 'mobile' matches (1 keyword) — below threshold of 3
      expect(matchProject('I want to build something mobile', ALL_PROJECTS)).toBeNull();
    });

    it('returns null for short words that do not match', () => {
      expect(matchProject('do we have an AI ML project', ALL_PROJECTS)).toBeNull();
    });
  });

  describe('matches on exact name', () => {
    it('matches when project name appears in prompt (case-insensitive)', () => {
      const result = matchProject('Let me work on the Website Redesign project today', ALL_PROJECTS);
      expect(result).not.toBeNull();
      expect(result!.slug).toBe('website-redesign');
    });

    it('matches on lowercase name in prompt', () => {
      const result = matchProject('check the website redesign status', ALL_PROJECTS);
      expect(result).not.toBeNull();
      expect(result!.slug).toBe('website-redesign');
    });

    it('exact name match scores 5+ (always beats keyword-only)', () => {
      // ECOMMERCE has 6 keywords. Even if 2 match,
      // "Website Redesign" exact name (5) + some keywords > any keyword-only score < 5
      const result = matchProject(
        'Website Redesign needs new checkout page for ecommerce',
        ALL_PROJECTS,
      );
      // Website Redesign: exact name (5) + at least 1 keyword
      // E-Commerce: 'ecommerce' (1) + 'checkout' (1) + 'page' maybe... = 2-3
      expect(result).not.toBeNull();
      expect(result!.slug).toBe('website-redesign');
    });
  });

  describe('matches on keyword overlap (>= 3 hits)', () => {
    it('matches with exactly 3 keyword hits', () => {
      // mobile, ios, android all match MOBILE_APP_PROJECT
      const result = matchProject('building a mobile ios and android experience', ALL_PROJECTS);
      expect(result).not.toBeNull();
      expect(result!.slug).toBe('mobile-app');
    });

    it('matches project with most keyword hits', () => {
      // ecommerce, checkout, payments, cart = 4 hits
      const result = matchProject('update ecommerce checkout payments and cart flow', ALL_PROJECTS);
      expect(result).not.toBeNull();
      expect(result!.slug).toBe('ecommerce-platform');
    });
  });

  describe('additive scoring (exact name + keywords)', () => {
    it('exact name match always beats 6 keyword-only matches', () => {
      // E-Commerce has 6 keywords; even if all 6 match (score=6),
      // "Mobile App" exact name (5) + mobile(1) + app(1) = 7 beats 6
      const manyKeywordProject = makeProject('Test', 'test-proj', [
        'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta',
      ]);
      const namedProject = makeProject('Mobile App', 'mobile-app', ['mobile', 'app']);

      const result = matchProject(
        'Mobile App needs alpha beta gamma delta epsilon zeta updates',
        [manyKeywordProject, namedProject],
      );
      // namedProject: exact name (5) + mobile(1) + app(1) = 7
      // manyKeywordProject: all 6 keywords + 'updates' not a keyword = 6
      expect(result).not.toBeNull();
      expect(result!.slug).toBe('mobile-app');
    });
  });

  describe('edge cases', () => {
    it('skips projects with names shorter than MIN_KEYWORD_LENGTH for name matching', () => {
      // "AI" is 2 chars, below MIN_KEYWORD_LENGTH=3 — no exact name match
      const result = matchProject('I need AI help with research', ALL_PROJECTS);
      // "AI" too short for name match, but "research" matches ai-research keyword
      // Only 1 keyword hit — below threshold
      expect(result).toBeNull();
    });

    it('handles special characters in prompt', () => {
      const result = matchProject(
        '(mobile) [app] {ios} android? flutter!',
        ALL_PROJECTS,
      );
      expect(result).not.toBeNull();
      expect(result!.slug).toBe('mobile-app');
    });

    it('handles tie by returning first match', () => {
      const p1 = makeProject('Project Alpha', 'alpha', ['shared', 'keyword', 'overlap']);
      const p2 = makeProject('Project Beta', 'beta', ['shared', 'keyword', 'overlap']);
      // Both score identically — first one wins
      const result = matchProject('shared keyword overlap issue', [p1, p2]);
      expect(result).not.toBeNull();
      expect(result!.slug).toBe('alpha');
    });
  });
});

// ---------------------------------------------------------------------------
// scanProjects (with fs mocks)
// ---------------------------------------------------------------------------

describe('scanProjects', () => {
  beforeEach(() => {
    _resetAutoDetectState();
    vi.mocked(readdirSync).mockReset();
    vi.mocked(readFileSync).mockReset();
  });

  it('returns empty array when projects dir does not exist', () => {
    vi.mocked(readdirSync).mockImplementation(() => { throw new Error('ENOENT'); });
    const projects = scanProjects();
    expect(projects).toEqual([]);
  });

  it('scans project directories and parses _meta.yaml', () => {
    vi.mocked(readdirSync).mockReturnValue([
      { name: 'website-redesign', isDirectory: () => true } as any,
      { name: 'mobile-app', isDirectory: () => true } as any,
    ]);
    vi.mocked(readFileSync).mockImplementation((path: any) => {
      if (String(path).includes('website-redesign')) {
        return 'name: Website Redesign\ndescription: Redesigning the website\ntags:\n  - frontend\n  - ux\n';
      }
      if (String(path).includes('mobile-app')) {
        return 'name: Mobile App\ndescription: iOS and Android app\n';
      }
      throw new Error('ENOENT');
    });

    const projects = scanProjects();
    expect(projects).toHaveLength(2);
    expect(projects[0].name).toBe('Website Redesign');
    expect(projects[0].slug).toBe('website-redesign');
    expect(projects[0].keywords).toContain('website');
    expect(projects[0].keywords).toContain('frontend');
    expect(projects[1].name).toBe('Mobile App');
  });

  it('uses directory name when _meta.yaml is missing', () => {
    vi.mocked(readdirSync).mockReturnValue([
      { name: 'my-project', isDirectory: () => true } as any,
    ]);
    vi.mocked(readFileSync).mockImplementation(() => { throw new Error('ENOENT'); });

    const projects = scanProjects();
    expect(projects).toHaveLength(1);
    expect(projects[0].name).toBe('my-project');
    expect(projects[0].slug).toBe('my-project');
  });

  it('skips hidden directories', () => {
    vi.mocked(readdirSync).mockReturnValue([
      { name: '.hidden', isDirectory: () => true } as any,
      { name: 'visible', isDirectory: () => true } as any,
    ]);
    vi.mocked(readFileSync).mockImplementation(() => { throw new Error('ENOENT'); });

    const projects = scanProjects();
    expect(projects).toHaveLength(1);
    expect(projects[0].slug).toBe('visible');
  });

  it('caches results for 30 seconds', () => {
    vi.mocked(readdirSync).mockReturnValue([
      { name: 'proj', isDirectory: () => true } as any,
    ]);
    vi.mocked(readFileSync).mockImplementation(() => { throw new Error('ENOENT'); });

    scanProjects();
    scanProjects(); // Second call should use cache

    // readdirSync called only once (cached second time)
    expect(readdirSync).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// createProjectAutoDetectHook
// ---------------------------------------------------------------------------

describe('createProjectAutoDetectHook', () => {
  let emitFn: ReturnType<typeof vi.fn>;
  let logFn: ReturnType<typeof vi.fn>;
  let getRequestId: ReturnType<typeof vi.fn>;
  let getConversationId: ReturnType<typeof vi.fn>;
  let getProjectPath: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    _resetAutoDetectState();
    emitFn = vi.fn();
    logFn = vi.fn();
    getRequestId = vi.fn(() => 'req-123');
    getConversationId = vi.fn(() => 'conv-abc');
    getProjectPath = vi.fn(() => null);

    // Set up fs mocks for scanProjects
    vi.mocked(readdirSync).mockReturnValue([
      { name: 'website-redesign', isDirectory: () => true } as any,
    ]);
    vi.mocked(readFileSync).mockReturnValue(
      'name: Website Redesign\ndescription: Full website redesign project\ntags:\n  - frontend\n  - design\n',
    );
  });

  function createHook() {
    return createProjectAutoDetectHook(emitFn, logFn, getRequestId, getConversationId, getProjectPath);
  }

  it('returns hook object with matcher and hooks array', () => {
    const hook = createHook();
    expect(hook.matcher).toBe('*');
    expect(hook.hooks).toHaveLength(1);
    expect(typeof hook.hooks[0]).toBe('function');
  });

  it('emits projectContextChange on high-confidence match', async () => {
    const hook = createHook();
    await hook.hooks[0]({ prompt: 'Let me work on the Website Redesign project today' });

    expect(emitFn).toHaveBeenCalledOnce();
    expect(emitFn).toHaveBeenCalledWith(expect.objectContaining({
      type: 'projectContextChange',
      projectSlug: 'website-redesign',
      action: 'detected',
      conversationId: 'conv-abc',
    }));
  });

  it('does not emit on low-confidence match', async () => {
    const hook = createHook();
    await hook.hooks[0]({ prompt: 'Tell me about general frontend trends' });

    expect(emitFn).not.toHaveBeenCalled();
  });

  it('skips detection when conversationId is empty', async () => {
    getConversationId.mockReturnValue('');
    const hook = createHook();
    await hook.hooks[0]({ prompt: 'Website Redesign project update' });

    expect(emitFn).not.toHaveBeenCalled();
  });

  it('fires only once per conversation (deduplication)', async () => {
    const hook = createHook();
    await hook.hooks[0]({ prompt: 'Website Redesign project update please' });
    await hook.hooks[0]({ prompt: 'More about the Website Redesign work' });

    expect(emitFn).toHaveBeenCalledOnce();
  });

  it('skips when session is already in project mode', async () => {
    getProjectPath.mockReturnValue(join(homedir(), 'Orion', 'Projects', 'other-project'));
    const hook = createHook();
    await hook.hooks[0]({ prompt: 'Website Redesign project update please' });

    expect(emitFn).not.toHaveBeenCalled();
  });

  it('does NOT skip when project path is Orion home (ad-hoc mode)', async () => {
    getProjectPath.mockReturnValue(join(homedir(), 'Orion'));
    const hook = createHook();
    await hook.hooks[0]({ prompt: 'Website Redesign project update please' });

    expect(emitFn).toHaveBeenCalledOnce();
  });

  it('skips prompts shorter than 10 characters', async () => {
    const hook = createHook();
    await hook.hooks[0]({ prompt: 'hi' });

    expect(emitFn).not.toHaveBeenCalled();
  });

  it('handles missing prompt gracefully', async () => {
    const hook = createHook();
    await hook.hooks[0]({});

    expect(emitFn).not.toHaveBeenCalled();
  });

  it('returns empty when scanProjects finds nothing (fs error handled internally)', async () => {
    // scanProjects() catches its own fs errors and returns []
    vi.mocked(readdirSync).mockImplementation(() => { throw new Error('Permission denied'); });
    _resetAutoDetectState(); // Clear cache to force re-scan

    const hook = createHook();
    const result = await hook.hooks[0]({ prompt: 'Website Redesign project work' });

    // Hook returns {} without emitting — scanProjects returned empty array
    expect(result).toEqual({});
    expect(emitFn).not.toHaveBeenCalled();
  });

  it('catches unexpected errors and logs them', async () => {
    // Force an unexpected error by making getConversationId throw
    const badGetConvId = vi.fn(() => { throw new Error('Unexpected'); });
    const hook = createProjectAutoDetectHook(emitFn, logFn, getRequestId, badGetConvId, getProjectPath);
    const result = await hook.hooks[0]({ prompt: 'Website Redesign project work' });

    expect(result).toEqual({});
    expect(logFn).toHaveBeenCalledWith(expect.stringContaining('Error'));
  });

  it('always returns empty object', async () => {
    const hook = createHook();
    const result = await hook.hooks[0]({ prompt: 'Website Redesign project update' });
    expect(result).toEqual({});
  });
});
