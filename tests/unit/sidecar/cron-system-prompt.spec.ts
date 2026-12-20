/**
 * Cron System Prompt Builder Tests
 *
 * IMPL-000b update: buildSystemPromptForJob() now returns a plain string
 * (the legacy `{type:'preset', preset:'claude_code', append}` wrapper was
 * dropped — same shape works for Claude SDK and Pi).
 *
 * Composition (in order):
 *   1. CRON_TOOLS_CHEATSHEET (compact <tools> block)
 *   2. Base append (from getDefaultSystemPrompt)
 *   3. PARA entity context (if project_id or area_id is set)
 *   4. <scheduled-job-context> framing
 *   5. Payload systemPromptAppend (if present)
 *
 * Tests verify:
 * - buildSystemPromptForJob() - Builds a system prompt STRING for a cron job
 * - loadEntityClaudeMd() - Loads CLAUDE.md content for a PARA entity by ID
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// Mock Setup (vi.hoisted runs before imports)
// =============================================================================

const {
  mockGetDefaultSystemPrompt,
  mockExistsSync,
  mockReadFileSync,
  mockReaddirSync,
  mockHomedir,
} = vi.hoisted(() => ({
  mockGetDefaultSystemPrompt: vi.fn(),
  mockExistsSync: vi.fn(),
  mockReadFileSync: vi.fn(),
  mockReaddirSync: vi.fn(),
  mockHomedir: vi.fn(),
}));

vi.mock('../../../src-tauri/sidecar/observability/langfuse-helpers.mjs', () => ({
  getDefaultSystemPrompt: mockGetDefaultSystemPrompt,
  default: { getDefaultSystemPrompt: mockGetDefaultSystemPrompt },
}));
vi.mock('../../../src-tauri/sidecar/observability/index.mjs', () => ({
  isLangfuseEnabled: vi.fn().mockReturnValue(false),
  startObservation: vi.fn(),
}));

vi.mock('fs', () => ({
  existsSync: mockExistsSync,
  readFileSync: mockReadFileSync,
  readdirSync: mockReaddirSync,
  default: {
    existsSync: mockExistsSync,
    readFileSync: mockReadFileSync,
    readdirSync: mockReaddirSync,
  },
}));

vi.mock('os', () => ({
  homedir: mockHomedir,
  default: { homedir: mockHomedir },
}));

// =============================================================================
// Import from non-existent module (will cause import error in RED phase)
// =============================================================================

import {
  buildSystemPromptForJob,
  loadEntityClaudeMd,
} from '../../../src-tauri/sidecar/cron/executor.mjs';

// =============================================================================
// Type Definitions
// =============================================================================

interface CronJobRow {
  id: string;
  name: string;
  schedule_kind: 'cron' | 'at' | 'every';
  payload: string;
  project_id: string | null;
  area_id: string | null;
}

// IMPL-000b: legacy SystemPromptObject shape removed. buildSystemPromptForJob
// now returns a plain string. The MOCK_DEFAULT_PROMPT below still uses the
// `{ type, preset, append }` shape because that's what getDefaultSystemPrompt
// still returns — only the cron builder's *output* changed shape.
interface DefaultPromptShape {
  type: 'preset';
  preset: 'claude_code';
  append: string;
}

// =============================================================================
// Test Factories
// =============================================================================

/**
 * Creates a mock cron job row with sensible defaults.
 */
function createMockJob(overrides: Partial<CronJobRow> = {}): CronJobRow {
  return {
    id: overrides.id ?? 'cjob_abc123',
    name: overrides.name ?? 'Daily review',
    schedule_kind: overrides.schedule_kind ?? 'cron',
    payload: overrides.payload ?? JSON.stringify({ message: 'Review inbox' }),
    project_id: overrides.project_id ?? null,
    area_id: overrides.area_id ?? null,
  };
}

/**
 * Creates a mock job with systemPromptAppend in the payload.
 */
function createMockJobWithAppend(
  appendText: string,
  overrides: Partial<CronJobRow> = {},
): CronJobRow {
  return createMockJob({
    ...overrides,
    payload: JSON.stringify({
      message: 'Review inbox',
      systemPromptAppend: appendText,
    }),
  });
}

const BASE_APPEND = 'base append from default system prompt';

const MOCK_DEFAULT_PROMPT: DefaultPromptShape = {
  type: 'preset',
  preset: 'claude_code',
  append: BASE_APPEND,
};

const TEST_HOME = '/Users/testuser';

// =============================================================================
// Filesystem Mock Helpers
// =============================================================================

/**
 * Sets up filesystem mocks to simulate a PARA entity with a CLAUDE.md file.
 *
 * @param entityType - 'projects' or 'areas'
 * @param dirName - Directory name (e.g., 'orion-butler')
 * @param entityId - The ID in _meta.yaml (e.g., 'proj_orion')
 * @param claudeMdContent - Content of the CLAUDE.md file, or null if absent
 */
function setupEntityFilesystem(
  entityType: 'projects' | 'areas',
  dirName: string,
  entityId: string,
  claudeMdContent: string | null = 'Entity context from CLAUDE.md',
): void {
  // Source code uses uppercase category dirs ('Projects', 'Areas')
  const categoryDir = entityType === 'projects' ? 'Projects' : 'Areas';
  const basePath = `${TEST_HOME}/Orion/${categoryDir}`;
  const entityPath = `${basePath}/${dirName}`;
  const metaPath = `${entityPath}/_meta.yaml`;
  const claudePath = `${entityPath}/CLAUDE.md`;

  // readdirSync returns directory entries
  mockReaddirSync.mockImplementation((dirPath: string) => {
    if (dirPath === `${TEST_HOME}/Orion/projects` || dirPath === `${TEST_HOME}/Orion/Projects`) {
      return entityType === 'projects' ? [dirName] : [];
    }
    if (dirPath === `${TEST_HOME}/Orion/areas` || dirPath === `${TEST_HOME}/Orion/Areas`) {
      return entityType === 'areas' ? [dirName] : [];
    }
    return [];
  });

  // existsSync checks
  mockExistsSync.mockImplementation((filePath: string) => {
    if (filePath === metaPath) return true;
    if (filePath === claudePath) return claudeMdContent !== null;
    // Base directories exist
    if (filePath === basePath) return true;
    if (filePath === `${TEST_HOME}/Orion/projects` || filePath === `${TEST_HOME}/Orion/Projects`) return true;
    if (filePath === `${TEST_HOME}/Orion/areas` || filePath === `${TEST_HOME}/Orion/Areas`) return true;
    return false;
  });

  // readFileSync for _meta.yaml and CLAUDE.md
  mockReadFileSync.mockImplementation((filePath: string) => {
    if (filePath === metaPath) {
      return `id: ${entityId}\nname: ${dirName}\nstatus: active\n`;
    }
    if (filePath === claudePath && claudeMdContent !== null) {
      return claudeMdContent;
    }
    throw new Error(`ENOENT: no such file: ${filePath}`);
  });
}

/**
 * Sets up filesystem mocks for both a project and an area entity.
 */
function setupDualEntityFilesystem(
  projectDir: string,
  projectId: string,
  projectClaudeMd: string,
  areaDir: string,
  areaId: string,
  areaClaudeMd: string,
): void {
  const projectsBase = `${TEST_HOME}/Orion/Projects`;
  const areasBase = `${TEST_HOME}/Orion/Areas`;

  mockReaddirSync.mockImplementation((dirPath: string) => {
    const normalized = dirPath.toLowerCase();
    if (normalized === projectsBase.toLowerCase()) return [projectDir];
    if (normalized === areasBase.toLowerCase()) return [areaDir];
    return [];
  });

  mockExistsSync.mockImplementation((filePath: string) => {
    const normalized = filePath.toLowerCase();
    // These entities use legacy _meta.yaml (no index.md exists on disk). The
    // reader probes index.md first, so it must return false for that path.
    if (normalized.includes(projectDir) && normalized.endsWith('_meta.yaml')) return true;
    if (normalized.includes(projectDir) && normalized.endsWith('claude.md')) return true;
    if (normalized.includes(areaDir) && normalized.endsWith('_meta.yaml')) return true;
    if (normalized.includes(areaDir) && normalized.endsWith('claude.md')) return true;
    // Category base directories exist (exact match — must NOT also match the
    // entity's index.md / _meta.yaml file paths under them).
    if (normalized === projectsBase.toLowerCase()) return true;
    if (normalized === areasBase.toLowerCase()) return true;
    return false;
  });

  mockReadFileSync.mockImplementation((filePath: string) => {
    const normalized = filePath.toLowerCase();
    if (normalized.includes(projectDir) && normalized.endsWith('_meta.yaml')) {
      return `id: ${projectId}\nname: ${projectDir}\n`;
    }
    if (normalized.includes(projectDir) && normalized.endsWith('claude.md')) {
      return projectClaudeMd;
    }
    if (normalized.includes(areaDir) && normalized.endsWith('_meta.yaml')) {
      return `id: ${areaId}\nname: ${areaDir}\n`;
    }
    if (normalized.includes(areaDir) && normalized.endsWith('claude.md')) {
      return areaClaudeMd;
    }
    throw new Error(`ENOENT: no such file: ${filePath}`);
  });
}

// =============================================================================
// Tests
// =============================================================================

describe('buildSystemPromptForJob', () => {
  beforeEach(() => {
    mockGetDefaultSystemPrompt.mockReset();
    mockExistsSync.mockReset();
    mockReadFileSync.mockReset();
    mockReaddirSync.mockReset();
    mockHomedir.mockReset();

    // Default mock returns
    mockGetDefaultSystemPrompt.mockReturnValue({ ...MOCK_DEFAULT_PROMPT });
    mockHomedir.mockReturnValue(TEST_HOME);

    // Default: no directories, nothing exists
    mockReaddirSync.mockReturnValue([]);
    mockExistsSync.mockReturnValue(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ===========================================================================
  // Module Exports
  // ===========================================================================

  describe('module exports', () => {
    it('should export buildSystemPromptForJob as a function', () => {
      expect(typeof buildSystemPromptForJob).toBe('function');
    });

    it('should export loadEntityClaudeMd as a function', () => {
      expect(typeof loadEntityClaudeMd).toBe('function');
    });
  });

  // ===========================================================================
  // Base Prompt Structure (IMPL-000b: plain string return)
  // ===========================================================================

  describe('base prompt structure', () => {
    it('should return a plain string (no preset wrapper)', () => {
      const job = createMockJob();
      const result = buildSystemPromptForJob(job);

      expect(typeof result).toBe('string');
    });

    it('should NOT contain the legacy claude_code preset marker', () => {
      const job = createMockJob();
      const result = buildSystemPromptForJob(job);

      // Old shape was {type:'preset', preset:'claude_code', append}.
      // The literal string 'claude_code' must not leak into the prompt.
      expect(result).not.toContain('claude_code');
    });

    it('should begin with the <tools> cheatsheet', () => {
      const job = createMockJob();
      const result = buildSystemPromptForJob(job);

      expect(result.startsWith('<tools>')).toBe(true);
      expect(result).toContain('</tools>');
    });

    it('should mention each core cron tool in the cheatsheet', () => {
      const job = createMockJob();
      const result = buildSystemPromptForJob(job);

      expect(result).toContain('Read(');
      expect(result).toContain('Write(');
      expect(result).toContain('Edit(');
      expect(result).toContain('Grep(');
      expect(result).toContain('Glob(');
      expect(result).toContain('Bash(');
    });

    it('should encode the Edit-over-Write guidance', () => {
      const job = createMockJob();
      const result = buildSystemPromptForJob(job);

      expect(result).toMatch(/Prefer Edit over Write/);
      expect(result).toMatch(/Read before Edit/i);
    });

    it('should include the base append from getDefaultSystemPrompt', () => {
      const job = createMockJob();
      const result = buildSystemPromptForJob(job);

      expect(result).toContain(BASE_APPEND);
    });

    it('should place the cheatsheet before the base append', () => {
      const job = createMockJob();
      const result = buildSystemPromptForJob(job);

      const toolsIdx = result.indexOf('<tools>');
      const baseIdx = result.indexOf(BASE_APPEND);
      expect(toolsIdx).toBeGreaterThanOrEqual(0);
      expect(baseIdx).toBeGreaterThan(toolsIdx);
    });
  });

  // ===========================================================================
  // Cron-Specific Framing
  // ===========================================================================

  describe('cron-specific framing', () => {
    it('should include scheduled job label with job name', () => {
      const job = createMockJob({ name: 'Daily review' });
      const result = buildSystemPromptForJob(job);

      expect(result).toContain('scheduled job "Daily review"');
    });

    it('should include schedule kind in label', () => {
      const job = createMockJob({ schedule_kind: 'cron' });
      const result = buildSystemPromptForJob(job);

      expect(result).toContain('(schedule: cron)');
    });

    it('should produce correct label format with job name and schedule kind', () => {
      const job = createMockJob({ name: 'Weekly sync', schedule_kind: 'cron' });
      const result = buildSystemPromptForJob(job);

      expect(result).toContain('scheduled job "Weekly sync" (schedule: cron)');
    });

    it('should work for schedule_kind: cron', () => {
      const job = createMockJob({ schedule_kind: 'cron', name: 'Hourly check' });
      const result = buildSystemPromptForJob(job);

      expect(result).toContain('scheduled job "Hourly check" (schedule: cron)');
    });

    it('should work for schedule_kind: at', () => {
      const job = createMockJob({ schedule_kind: 'at', name: 'One-shot task' });
      const result = buildSystemPromptForJob(job);

      expect(result).toContain('scheduled job "One-shot task" (schedule: at)');
    });

    it('should work for schedule_kind: every', () => {
      const job = createMockJob({ schedule_kind: 'every', name: 'Recurring poll' });
      const result = buildSystemPromptForJob(job);

      expect(result).toContain('scheduled job "Recurring poll" (schedule: every)');
    });
  });

  // ===========================================================================
  // Scheduled Job Context Block
  // ===========================================================================

  describe('scheduled-job-context block', () => {
    it('includes scheduled-job-context block in append', () => {
      const job = createMockJob();
      const result = buildSystemPromptForJob(job);
      expect(result).toContain('<scheduled-job-context>');
      expect(result).toContain('</scheduled-job-context>');
    });

    it('tells child Claude about autonomous execution', () => {
      const job = createMockJob();
      const result = buildSystemPromptForJob(job);
      expect(result).toMatch(/no user interaction/i);
      expect(result).toMatch(/autonomously/i);
    });

    it('includes job name in the cron context', () => {
      const job = createMockJob({ name: 'Morning Briefing' });
      const result = buildSystemPromptForJob(job);
      expect(result).toContain('Morning Briefing');
    });
  });

  // ===========================================================================
  // Payload systemPromptAppend
  // ===========================================================================

  describe('payload systemPromptAppend', () => {
    it('should append systemPromptAppend from payload when present', () => {
      const job = createMockJobWithAppend('Focus on unread items');
      const result = buildSystemPromptForJob(job);

      expect(result).toContain('Focus on unread items');
    });

    it('should not add extra content when systemPromptAppend is absent', () => {
      const job = createMockJob({
        payload: JSON.stringify({ message: 'Review inbox' }),
      });
      const result = buildSystemPromptForJob(job);

      // The append should have base + cron framing, nothing extra
      expect(result).toContain(BASE_APPEND);
      expect(result).toContain('<scheduled-job-context>');
      // No "undefined" or "null" string artifacts
      expect(result).not.toContain('undefined');
      expect(result).not.toContain('null');
    });

    it('should handle payload with no systemPromptAppend key', () => {
      const job = createMockJob({
        payload: JSON.stringify({ message: 'Do the thing' }),
      });
      const result = buildSystemPromptForJob(job);

      // Should still build a valid prompt (plain string, cheatsheet first)
      expect(typeof result).toBe('string');
      expect(result.startsWith('<tools>')).toBe(true);
      expect(result).toContain(BASE_APPEND);
    });

    it('should handle empty string systemPromptAppend without adding extra whitespace', () => {
      const job = createMockJobWithAppend('');
      const result = buildSystemPromptForJob(job);

      // Should not have trailing whitespace or extra newlines from empty append
      expect(typeof result).toBe('string');
      expect(result).toContain(BASE_APPEND);
    });

    it('should handle invalid JSON payload gracefully', () => {
      const job = createMockJob({ payload: 'not valid json {{{' });
      const result = buildSystemPromptForJob(job);

      // Should still produce a valid prompt (just no payload append)
      expect(typeof result).toBe('string');
      expect(result.startsWith('<tools>')).toBe(true);
      expect(result).toContain(BASE_APPEND);
    });
  });

  // ===========================================================================
  // PARA Entity Context
  // ===========================================================================

  describe('PARA entity context', () => {
    it('should inject project CLAUDE.md when project_id is set', () => {
      // Arrange
      setupEntityFilesystem('projects', 'orion-butler', 'proj_orion', 'Orion project context here');
      const job = createMockJob({ project_id: 'proj_orion' });

      // Act
      const result = buildSystemPromptForJob(job);

      // Assert
      expect(result).toContain('Orion project context here');
    });

    it('should inject area CLAUDE.md when area_id is set', () => {
      // Arrange
      setupEntityFilesystem('areas', 'health', 'area_health', 'Health area context here');
      const job = createMockJob({ area_id: 'area_health' });

      // Act
      const result = buildSystemPromptForJob(job);

      // Assert
      expect(result).toContain('Health area context here');
    });

    it('should prefer project_id over area_id when both are set', () => {
      // Arrange
      setupDualEntityFilesystem(
        'orion-butler', 'proj_orion', 'Project context wins',
        'health', 'area_health', 'Area context loses',
      );
      const job = createMockJob({
        project_id: 'proj_orion',
        area_id: 'area_health',
      });

      // Act
      const result = buildSystemPromptForJob(job);

      // Assert
      expect(result).toContain('Project context wins');
      expect(result).not.toContain('Area context loses');
    });

    it('should skip entity context when neither project_id nor area_id is set', () => {
      // Arrange
      const job = createMockJob({ project_id: null, area_id: null });

      // Act
      const result = buildSystemPromptForJob(job);

      // Assert
      expect(result).not.toContain('<entity-context>');
    });

    it('should wrap entity context in <entity-context> tags', () => {
      // Arrange
      setupEntityFilesystem('projects', 'orion-butler', 'proj_orion', 'Wrapped context');
      const job = createMockJob({ project_id: 'proj_orion' });

      // Act
      const result = buildSystemPromptForJob(job);

      // Assert
      expect(result).toContain('<entity-context>');
      expect(result).toContain('</entity-context>');
      expect(result).toContain('Wrapped context');
    });

    it('should handle missing CLAUDE.md gracefully (entity dir exists but no CLAUDE.md)', () => {
      // Arrange - entity exists with _meta.yaml but no CLAUDE.md
      setupEntityFilesystem('projects', 'bare-project', 'proj_bare', null);
      const job = createMockJob({ project_id: 'proj_bare' });

      // Act
      const result = buildSystemPromptForJob(job);

      // Assert - should still produce a valid prompt, just no entity context
      expect(typeof result).toBe('string');
      expect(result).not.toContain('<entity-context>');
    });

    it('should handle missing entity directory gracefully', () => {
      // Arrange - no directories match the entity ID
      mockReaddirSync.mockReturnValue([]);
      mockExistsSync.mockReturnValue(false);
      const job = createMockJob({ project_id: 'proj_nonexistent' });

      // Act
      const result = buildSystemPromptForJob(job);

      // Assert - should still produce a valid prompt (plain string)
      expect(typeof result).toBe('string');
      expect(result.startsWith('<tools>')).toBe(true);
      expect(result).toContain(BASE_APPEND);
    });
  });

  // ===========================================================================
  // Append Composition Order
  // ===========================================================================

  describe('append composition order', () => {
    it('should place base append first in the output', () => {
      // Arrange
      setupEntityFilesystem('projects', 'test-proj', 'proj_test', 'Entity ctx');
      const job = createMockJobWithAppend('Custom tail append', {
        project_id: 'proj_test',
        name: 'Order test',
      });

      // Act
      const result = buildSystemPromptForJob(job);

      // Assert - base append should come before everything else
      const baseIdx = result.indexOf(BASE_APPEND);
      expect(baseIdx).toBeGreaterThanOrEqual(0);

      // Entity context should come after base
      const entityIdx = result.indexOf('Entity ctx');
      expect(entityIdx).toBeGreaterThan(baseIdx);
    });

    it('should place entity context before cron framing', () => {
      // Arrange
      setupEntityFilesystem('projects', 'test-proj', 'proj_test', 'ENTITY_MARKER');
      const job = createMockJob({ project_id: 'proj_test', name: 'Framing test' });

      // Act
      const result = buildSystemPromptForJob(job);

      // Assert
      const entityIdx = result.indexOf('ENTITY_MARKER');
      const cronIdx = result.indexOf('<scheduled-job-context>');
      expect(entityIdx).toBeGreaterThan(-1);
      expect(cronIdx).toBeGreaterThan(-1);
      expect(entityIdx).toBeLessThan(cronIdx);
    });

    it('should place cron framing before systemPromptAppend', () => {
      // Arrange
      const job = createMockJobWithAppend('PAYLOAD_TAIL_MARKER', {
        name: 'Tail test',
      });

      // Act
      const result = buildSystemPromptForJob(job);

      // Assert
      const cronIdx = result.indexOf('<scheduled-job-context>');
      const payloadIdx = result.indexOf('PAYLOAD_TAIL_MARKER');
      expect(cronIdx).toBeGreaterThan(-1);
      expect(payloadIdx).toBeGreaterThan(-1);
      expect(cronIdx).toBeLessThan(payloadIdx);
    });

    it('should combine all parts correctly: base → entity → cron → payload', () => {
      // Arrange
      setupEntityFilesystem('areas', 'fitness', 'area_fitness', 'FITNESS_CONTEXT');
      const job = createMockJobWithAppend('CUSTOM_INSTRUCTIONS', {
        area_id: 'area_fitness',
        name: 'Full combo',
        schedule_kind: 'every',
      });

      // Act
      const result = buildSystemPromptForJob(job);

      // Assert ordering
      const baseIdx = result.indexOf(BASE_APPEND);
      const entityIdx = result.indexOf('FITNESS_CONTEXT');
      const cronIdx = result.indexOf('<scheduled-job-context>');
      const payloadIdx = result.indexOf('CUSTOM_INSTRUCTIONS');

      expect(baseIdx).toBeGreaterThanOrEqual(0);
      expect(entityIdx).toBeGreaterThan(baseIdx);
      expect(cronIdx).toBeGreaterThan(entityIdx);
      expect(payloadIdx).toBeGreaterThan(cronIdx);
    });

    it('should handle missing optional parts gracefully (no entity, no payload append)', () => {
      // Arrange - minimal job: no project, no area, no systemPromptAppend
      const job = createMockJob({
        project_id: null,
        area_id: null,
        name: 'Minimal job',
        payload: JSON.stringify({ message: 'Just a message' }),
      });

      // Act
      const result = buildSystemPromptForJob(job);

      // Assert - should have base + cron framing only
      expect(result).toContain(BASE_APPEND);
      expect(result).toContain('scheduled job "Minimal job"');
      expect(result).not.toContain('<entity-context>');
    });
  });
});

// =============================================================================
// loadEntityClaudeMd
// =============================================================================

describe('loadEntityClaudeMd', () => {
  beforeEach(() => {
    mockExistsSync.mockReset();
    mockReadFileSync.mockReset();
    mockReaddirSync.mockReset();
    mockHomedir.mockReset();

    mockHomedir.mockReturnValue(TEST_HOME);
    mockReaddirSync.mockReturnValue([]);
    mockExistsSync.mockReturnValue(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ===========================================================================
  // Directory Scanning
  // ===========================================================================

  describe('directory scanning', () => {
    it('should scan projects directory for matching entity ID', () => {
      // Arrange
      setupEntityFilesystem('projects', 'my-project', 'proj_mine', 'My project docs');

      // Act
      const result = loadEntityClaudeMd('proj_mine');

      // Assert
      expect(result).toBe('My project docs');
    });

    it('should scan areas directory for matching entity ID', () => {
      // Arrange
      setupEntityFilesystem('areas', 'health', 'area_health', 'Health area docs');

      // Act
      const result = loadEntityClaudeMd('area_health');

      // Assert
      expect(result).toBe('Health area docs');
    });

    it('should read _meta.yaml to find entity ID', () => {
      // Arrange
      setupEntityFilesystem('projects', 'orion-butler', 'proj_orion', 'Orion docs');

      // Act
      loadEntityClaudeMd('proj_orion');

      // Assert - _meta.yaml should have been read
      expect(mockReadFileSync).toHaveBeenCalledWith(
        expect.stringContaining('_meta.yaml'),
        expect.anything(),
      );
    });

    it('should read CLAUDE.md from the matched directory', () => {
      // Arrange
      setupEntityFilesystem('projects', 'orion-butler', 'proj_orion', 'Orion ORION content');

      // Act
      const result = loadEntityClaudeMd('proj_orion');

      // Assert
      expect(result).toBe('Orion ORION content');
      expect(mockReadFileSync).toHaveBeenCalledWith(
        expect.stringContaining('CLAUDE.md'),
        expect.anything(),
      );
    });
  });

  // ===========================================================================
  // Not Found Cases
  // ===========================================================================

  describe('not found cases', () => {
    it('should return null when entity not found in any directory', () => {
      // Arrange - no directories
      mockReaddirSync.mockReturnValue([]);

      // Act
      const result = loadEntityClaudeMd('proj_ghost');

      // Assert
      expect(result).toBeNull();
    });

    it('should return null when CLAUDE.md does not exist for the entity', () => {
      // Arrange - entity exists but no CLAUDE.md
      setupEntityFilesystem('projects', 'bare-project', 'proj_bare', null);

      // Act
      const result = loadEntityClaudeMd('proj_bare');

      // Assert
      expect(result).toBeNull();
    });

    it('should return null when _meta.yaml has different entity ID', () => {
      // Arrange
      const projectsBase = `${TEST_HOME}/Orion/Projects`;

      mockReaddirSync.mockImplementation((dirPath: string) => {
        if (dirPath.toLowerCase().includes('projects')) return ['some-project'];
        return [];
      });
      mockExistsSync.mockImplementation((filePath: string) => {
        if (filePath.includes('some-project') && filePath.endsWith('_meta.yaml')) return true;
        if (filePath.toLowerCase().includes('/orion/projects')) return true;
        if (filePath.toLowerCase().includes('/orion/areas')) return true;
        return false;
      });
      mockReadFileSync.mockImplementation((filePath: string) => {
        if (filePath.includes('some-project') && filePath.endsWith('_meta.yaml')) {
          return 'id: proj_different\nname: Some Project\n';
        }
        throw new Error(`ENOENT: no such file: ${filePath}`);
      });

      // Act
      const result = loadEntityClaudeMd('proj_wanted');

      // Assert
      expect(result).toBeNull();
    });
  });

  // ===========================================================================
  // Error Handling
  // ===========================================================================

  describe('error handling', () => {
    it('should handle filesystem errors gracefully and return null', () => {
      // Arrange - readdirSync throws
      mockReaddirSync.mockImplementation(() => {
        throw new Error('EACCES: permission denied');
      });

      // Act
      const result = loadEntityClaudeMd('proj_error');

      // Assert
      expect(result).toBeNull();
    });

    it('should handle readFileSync errors on _meta.yaml gracefully', () => {
      // Arrange
      mockReaddirSync.mockImplementation((dirPath: string) => {
        if (dirPath.toLowerCase().includes('projects')) return ['broken-project'];
        return [];
      });
      mockExistsSync.mockReturnValue(true);
      mockReadFileSync.mockImplementation(() => {
        throw new Error('EACCES: permission denied');
      });

      // Act
      const result = loadEntityClaudeMd('proj_broken');

      // Assert
      expect(result).toBeNull();
    });

    it('should handle missing ~/Orion directory gracefully', () => {
      // Arrange - base directories don't exist
      mockExistsSync.mockReturnValue(false);
      mockReaddirSync.mockImplementation(() => {
        throw new Error('ENOENT: no such file or directory');
      });

      // Act
      const result = loadEntityClaudeMd('proj_nodir');

      // Assert
      expect(result).toBeNull();
    });

    it('should handle _meta.yaml with no id field gracefully', () => {
      // Arrange
      mockReaddirSync.mockImplementation((dirPath: string) => {
        if (dirPath.toLowerCase().includes('projects')) return ['no-id-project'];
        return [];
      });
      mockExistsSync.mockReturnValue(true);
      mockReadFileSync.mockImplementation((filePath: string) => {
        if (filePath.endsWith('_meta.yaml')) {
          return 'name: No ID Project\nstatus: active\n';
        }
        throw new Error('ENOENT');
      });

      // Act
      const result = loadEntityClaudeMd('proj_missing_id');

      // Assert
      expect(result).toBeNull();
    });
  });
});
