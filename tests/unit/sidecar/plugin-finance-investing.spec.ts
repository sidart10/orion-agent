/**
 * Finance & Investing Plugin Validation Tests
 *
 * Validates that the finance-investing plugin pack passes the plugin validator
 * with correct structure, content, and format.
 */

import { describe, it, expect } from 'vitest';
import { validatePlugin } from '../../../src-tauri/sidecar/plugins/plugin-validator.mjs';
import { join } from 'path';
import { existsSync, readFileSync, readdirSync } from 'fs';

const PLUGINS_DIR = join(__dirname, '../../../plugins');
const PLUGIN_DIR = join(PLUGINS_DIR, 'finance-investing');

// plugins/ is gitignored — the finance-investing pack exists only on checkouts
// where it was generated. Skip (rather than fail) when the fixture is absent:
// a fresh clone/worktree has no plugins/ directory. CI already excludes this
// spec for the same reason.
const PLUGIN_PRESENT = existsSync(PLUGIN_DIR);

// =============================================================================
// Core Validation: Plugin passes validatePlugin()
// =============================================================================

describe.skipIf(!PLUGIN_PRESENT)('finance-investing plugin', () => {
  it('passes validation', async () => {
    const result = await validatePlugin(PLUGIN_DIR);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.manifest).toBeDefined();
    expect((result.manifest as any).name).toBe('finance-investing');
  }, 15000);

  it('has a valid .claude-plugin/plugin.json manifest', () => {
    const manifestPath = join(PLUGIN_DIR, '.claude-plugin', 'plugin.json');
    expect(existsSync(manifestPath)).toBe(true);

    const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8'));
    expect(manifest.name).toBe('finance-investing');
    expect(manifest.version).toBe('1.0.0');
    expect(manifest.description).toBeTruthy();
    expect(typeof manifest.author).toBe('string');
    expect(Array.isArray(manifest.keywords)).toBe(true);
    expect(manifest.keywords.length).toBeGreaterThan(0);
    expect(manifest.keywords).toContain('finance');
    expect(manifest.keywords).toContain('investing');
  });

  it('has a CONNECTORS.md file', () => {
    const connectorsPath = join(PLUGIN_DIR, 'CONNECTORS.md');
    expect(existsSync(connectorsPath)).toBe(true);

    const content = readFileSync(connectorsPath, 'utf-8');
    // Connector table was slimmed post-Composio-removal: only the built-in
    // Web Search category remains (Spreadsheets connector dropped).
    expect(content).toContain('Web Search');
    expect(content).not.toContain('Spreadsheets');
  });

  it('has a .mcp.json file', () => {
    const mcpPath = join(PLUGIN_DIR, '.mcp.json');
    expect(existsSync(mcpPath)).toBe(true);

    const content = JSON.parse(readFileSync(mcpPath, 'utf-8'));
    expect(content).toBeDefined();
  });

  // ---------------------------------------------------------------------------
  // Commands
  // ---------------------------------------------------------------------------

  it('has a commands/ directory with .md files', () => {
    const commandsDir = join(PLUGIN_DIR, 'commands');
    expect(existsSync(commandsDir)).toBe(true);

    const commands = readdirSync(commandsDir).filter((f: string) => f.endsWith('.md'));
    expect(commands.length).toBeGreaterThan(0);
  });

  it('has exactly 2 commands', () => {
    const commands = readdirSync(join(PLUGIN_DIR, 'commands')).filter((f: string) =>
      f.endsWith('.md'),
    );
    expect(commands).toEqual(expect.arrayContaining(['market-brief.md', 'analyze-financials.md']));
    expect(commands.length).toBe(2);
  });

  // ---------------------------------------------------------------------------
  // Skills
  // ---------------------------------------------------------------------------

  it('has a skills/ directory with SKILL.md in each subdirectory', () => {
    const skillsDir = join(PLUGIN_DIR, 'skills');
    expect(existsSync(skillsDir)).toBe(true);

    const skillDirs = readdirSync(skillsDir, { withFileTypes: true })
      .filter((d: any) => d.isDirectory())
      .map((d: any) => d.name);

    expect(skillDirs.length).toBeGreaterThan(0);

    for (const dir of skillDirs) {
      const skillMd = join(skillsDir, dir, 'SKILL.md');
      expect(existsSync(skillMd), `Missing SKILL.md in skills/${dir}/`).toBe(true);
    }
  });

  it('has exactly 3 skills', () => {
    const skillDirs = readdirSync(join(PLUGIN_DIR, 'skills'), { withFileTypes: true })
      .filter((d: any) => d.isDirectory())
      .map((d: any) => d.name);

    expect(skillDirs).toEqual(
      expect.arrayContaining(['expense-tracker', 'investment-thesis', 'portfolio-review']),
    );
    expect(skillDirs.length).toBe(3);
  });

  // ---------------------------------------------------------------------------
  // Agents
  // ---------------------------------------------------------------------------

  it('has an agents/ directory with .md files', () => {
    const agentsDir = join(PLUGIN_DIR, 'agents');
    expect(existsSync(agentsDir)).toBe(true);

    const agents = readdirSync(agentsDir).filter((f: string) => f.endsWith('.md'));
    expect(agents.length).toBeGreaterThan(0);
  });

  it('has exactly 1 agent: financial-analyst.md', () => {
    const agents = readdirSync(join(PLUGIN_DIR, 'agents')).filter((f: string) => f.endsWith('.md'));
    expect(agents).toContain('financial-analyst.md');
    expect(agents.length).toBe(1);
  });
});

// =============================================================================
// Content Validation
// =============================================================================

describe.skipIf(!PLUGIN_PRESENT)('finance-investing plugin content', () => {
  // ---------------------------------------------------------------------------
  // Agent Content
  // ---------------------------------------------------------------------------

  describe('financial-analyst agent', () => {
    it('has valid frontmatter with description and model', () => {
      const content = readFileSync(join(PLUGIN_DIR, 'agents', 'financial-analyst.md'), 'utf-8');
      expect(content).toMatch(/^---\n/);
      expect(content).toMatch(/description:/);
      expect(content).toMatch(/model:\s*sonnet/);
    });

    it('includes disclaimer constraints', () => {
      const content = readFileSync(join(PLUGIN_DIR, 'agents', 'financial-analyst.md'), 'utf-8');
      expect(content.toLowerCase()).toMatch(/not\s+financial\s+advice/i);
    });

    it('includes bull and bear case mention', () => {
      const content = readFileSync(join(PLUGIN_DIR, 'agents', 'financial-analyst.md'), 'utf-8');
      expect(content.toLowerCase()).toContain('bull');
      expect(content.toLowerCase()).toContain('bear');
    });
  });

  // ---------------------------------------------------------------------------
  // Command Content
  // ---------------------------------------------------------------------------

  describe('market-brief command', () => {
    it('references major indices', () => {
      const content = readFileSync(join(PLUGIN_DIR, 'commands', 'market-brief.md'), 'utf-8');
      expect(content).toContain('S&P 500');
      expect(content).toContain('NASDAQ');
    });

    it('includes an Output section', () => {
      const content = readFileSync(join(PLUGIN_DIR, 'commands', 'market-brief.md'), 'utf-8');
      expect(content).toContain('## Output');
    });
  });

  describe('analyze-financials command', () => {
    it('references key financial metrics', () => {
      const content = readFileSync(join(PLUGIN_DIR, 'commands', 'analyze-financials.md'), 'utf-8');
      expect(content.toLowerCase()).toContain('revenue');
      expect(content.toLowerCase()).toContain('margin');
    });

    it('includes an Output section', () => {
      const content = readFileSync(join(PLUGIN_DIR, 'commands', 'analyze-financials.md'), 'utf-8');
      expect(content).toContain('## Output');
    });
  });

  // ---------------------------------------------------------------------------
  // Skill Content
  // ---------------------------------------------------------------------------

  describe('expense-tracker skill', () => {
    it('has valid frontmatter with description', () => {
      const content = readFileSync(
        join(PLUGIN_DIR, 'skills', 'expense-tracker', 'SKILL.md'),
        'utf-8',
      );
      expect(content).toMatch(/^---\n/);
      expect(content).toMatch(/description:/);
    });

    it('references PARA vault for saving', () => {
      const content = readFileSync(
        join(PLUGIN_DIR, 'skills', 'expense-tracker', 'SKILL.md'),
        'utf-8',
      );
      expect(content).toContain('Resources/');
    });

    it('references spreadsheets connector', () => {
      const content = readFileSync(
        join(PLUGIN_DIR, 'skills', 'expense-tracker', 'SKILL.md'),
        'utf-8',
      );
      expect(content).toContain('~~spreadsheets');
    });

    it('mentions categorization', () => {
      const content = readFileSync(
        join(PLUGIN_DIR, 'skills', 'expense-tracker', 'SKILL.md'),
        'utf-8',
      );
      expect(content.toLowerCase()).toContain('categoriz');
    });
  });

  describe('investment-thesis skill', () => {
    it('has valid frontmatter with description', () => {
      const content = readFileSync(
        join(PLUGIN_DIR, 'skills', 'investment-thesis', 'SKILL.md'),
        'utf-8',
      );
      expect(content).toMatch(/^---\n/);
      expect(content).toMatch(/description:/);
    });

    it('references PARA vault for saving', () => {
      const content = readFileSync(
        join(PLUGIN_DIR, 'skills', 'investment-thesis', 'SKILL.md'),
        'utf-8',
      );
      expect(content).toContain('Resources/');
    });

    it('includes bull/bear case structure', () => {
      const content = readFileSync(
        join(PLUGIN_DIR, 'skills', 'investment-thesis', 'SKILL.md'),
        'utf-8',
      );
      expect(content.toLowerCase()).toContain('bull');
      expect(content.toLowerCase()).toContain('bear');
    });

    it('references web search for research', () => {
      const content = readFileSync(
        join(PLUGIN_DIR, 'skills', 'investment-thesis', 'SKILL.md'),
        'utf-8',
      );
      expect(content).toContain('~~web search');
    });
  });

  describe('portfolio-review skill', () => {
    it('has valid frontmatter with description', () => {
      const content = readFileSync(
        join(PLUGIN_DIR, 'skills', 'portfolio-review', 'SKILL.md'),
        'utf-8',
      );
      expect(content).toMatch(/^---\n/);
      expect(content).toMatch(/description:/);
    });

    it('references sector allocation', () => {
      const content = readFileSync(
        join(PLUGIN_DIR, 'skills', 'portfolio-review', 'SKILL.md'),
        'utf-8',
      );
      expect(content.toLowerCase()).toContain('sector');
      expect(content.toLowerCase()).toContain('allocation');
    });

    it('references rebalancing', () => {
      const content = readFileSync(
        join(PLUGIN_DIR, 'skills', 'portfolio-review', 'SKILL.md'),
        'utf-8',
      );
      expect(content.toLowerCase()).toContain('rebalanc');
    });

    it('includes Markowitz or efficient frontier concepts', () => {
      const content = readFileSync(
        join(PLUGIN_DIR, 'skills', 'portfolio-review', 'SKILL.md'),
        'utf-8',
      );
      const lower = content.toLowerCase();
      const hasPortfolioTheory =
        lower.includes('markowitz') ||
        lower.includes('efficient frontier') ||
        lower.includes('mean-variance');
      expect(hasPortfolioTheory).toBe(true);
    });

    it('includes disclaimer', () => {
      const content = readFileSync(
        join(PLUGIN_DIR, 'skills', 'portfolio-review', 'SKILL.md'),
        'utf-8',
      );
      expect(content.toLowerCase()).toMatch(/not\s+financial\s+advice/i);
    });
  });

  // ---------------------------------------------------------------------------
  // Disclaimer check across all content files
  // ---------------------------------------------------------------------------

  describe('disclaimer compliance', () => {
    it('agent includes disclaimer', () => {
      const content = readFileSync(join(PLUGIN_DIR, 'agents', 'financial-analyst.md'), 'utf-8');
      expect(content.toLowerCase()).toMatch(/not\s+financial\s+advice/i);
    });
  });
});
