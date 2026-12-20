/**
 * Generate DDD Docs Tool
 *
 * Generate DDD documentation from doc-index.json with deterministic output paths.
 * Supports 5 strategies: component (L3), feature (L2), index, overview, schema
 *
 * Output goes to .orion/ccw/.doc-index/...
 *
 * Ported from CCW tools/generate-ddd-docs.ts (671 LOC)
 */

import { existsSync, readFileSync, mkdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { execSync } from 'node:child_process';
import { createPromptFile, buildCliCommand } from './doc-utils.mjs';

// ── Constants ──────────────────────────────────────────────────────────

/** Default doc-index path relative to project root */
const DEFAULT_DOC_INDEX_PATH = '.orion/ccw/.doc-index/doc-index.json';

/** Valid strategies */
const VALID_STRATEGIES = ['component', 'feature', 'index', 'overview', 'schema'];

/** Valid CLI tools */
const VALID_TOOLS = ['gemini', 'qwen', 'codex'];

// ── Internal helpers ───────────────────────────────────────────────────

/**
 * Load and parse doc-index.json
 * @param {string} indexPath
 * @param {string} workDir
 * @returns {object}
 */
function loadDocIndex(indexPath, workDir) {
  const absPath = resolve(workDir, indexPath);
  if (!existsSync(absPath)) {
    throw new Error(`doc-index.json not found at: ${absPath}. Run ddd:scan or ddd:index-build first.`);
  }
  const raw = readFileSync(absPath, 'utf8');
  return JSON.parse(raw);
}

/**
 * Calculate deterministic output path based on strategy and entityId.
 * All paths are relative to the doc-index directory.
 *
 * @param {string} strategy
 * @param {string|undefined} entityId
 * @param {string} docIndexDir
 * @returns {string}
 */
function calculateDddOutputPath(strategy, entityId, docIndexDir) {
  switch (strategy) {
    case 'component': {
      if (!entityId) throw new Error('entityId is required for component strategy');
      const slug = entityId.replace(/^tech-/, '');
      return join(docIndexDir, 'tech-registry', `${slug}.md`);
    }
    case 'feature': {
      if (!entityId) throw new Error('entityId is required for feature strategy');
      const slug = entityId.replace(/^feat-/, '');
      return join(docIndexDir, 'feature-maps', `${slug}.md`);
    }
    case 'index':
      if (entityId) {
        return join(docIndexDir, entityId, '_index.md');
      }
      return docIndexDir;
    case 'overview':
      if (entityId === 'architecture') {
        return join(docIndexDir, 'ARCHITECTURE.md');
      }
      return join(docIndexDir, 'README.md');
    case 'schema':
      return join(docIndexDir, 'SCHEMA.md');
    default:
      throw new Error(`Unknown strategy: ${strategy}`);
  }
}

/**
 * Build YAML frontmatter string from entity metadata.
 *
 * @param {string} strategy
 * @param {object|null} entity
 * @param {object} docIndex
 * @returns {string}
 */
function buildFrontmatter(strategy, entity, docIndex) {
  const now = new Date().toISOString();

  switch (strategy) {
    case 'component': {
      const comp = entity;
      if (!comp) return '';
      const featureIds = comp.featureIds || [];
      const codeLocations = (comp.codeLocations || []).map(loc => {
        const symbolsStr = loc.symbols && loc.symbols.length > 0
          ? `\n    symbols: [${loc.symbols.join(', ')}]`
          : '';
        return `  - path: ${loc.path}${symbolsStr}`;
      }).join('\n');

      return [
        '---',
        'layer: 3',
        `component_id: ${comp.id}`,
        `name: ${comp.name}`,
        `type: ${comp.type || 'unknown'}`,
        `features: [${featureIds.join(', ')}]`,
        codeLocations ? `code_locations:\n${codeLocations}` : 'code_locations: []',
        `generated_at: ${now}`,
        '---',
      ].join('\n');
    }

    case 'feature': {
      const feat = entity;
      if (!feat) return '';
      const reqIds = feat.requirementIds || [];
      const techIds = feat.techComponentIds || [];
      const tags = feat.tags || [];

      return [
        '---',
        'layer: 2',
        `feature_id: ${feat.id}`,
        `name: ${feat.name}`,
        `epic_id: ${feat.epicId || 'null'}`,
        `status: ${feat.status || 'planned'}`,
        `requirements: [${reqIds.join(', ')}]`,
        `components: [${techIds.join(', ')}]`,
        `depends_on_layer3: [${techIds.join(', ')}]`,
        `tags: [${tags.join(', ')}]`,
        `generated_at: ${now}`,
        '---',
      ].join('\n');
    }

    case 'index':
    case 'overview': {
      const featureIds = (docIndex.features || []).map(f => f.id);
      return [
        '---',
        'layer: 1',
        `depends_on_layer2: [${featureIds.join(', ')}]`,
        `generated_at: ${now}`,
        '---',
      ].join('\n');
    }

    case 'schema':
      return [
        '---',
        `schema_version: ${docIndex.schema_version || docIndex.version || '1.0'}`,
        `generated_at: ${now}`,
        '---',
      ].join('\n');

    default:
      return '';
  }
}

/**
 * Build CLI prompt combining frontmatter, content instructions, and code context.
 *
 * @param {string} strategy
 * @param {object|null} entity
 * @param {string} frontmatter
 * @param {object} docIndex
 * @param {string} outputPath
 * @param {string} workDir
 * @returns {string}
 */
function buildDddPrompt(strategy, entity, frontmatter, docIndex, outputPath, workDir) {
  const absOutputPath = resolve(workDir, outputPath);

  switch (strategy) {
    case 'component': {
      const comp = entity;
      const contextPaths = (comp.codeLocations || []).map(loc => `@${loc.path}`).join(' ');
      // Build change history from actions
      const compActions = (docIndex.actions || [])
        .filter(a => (a.affectedComponents || []).includes(comp.id))
        .map(a => `- ${a.timestamp?.split('T')[0] || 'unknown'} | ${a.type || 'change'} | ${a.description || a.id}`)
        .join('\n');
      const changeHistoryBlock = compActions
        ? `\n\nChange History (include as "## Change History" section):\n${compActions}`
        : '';
      return `PURPOSE: Generate component documentation for ${comp.name}
TASK:
- Document component purpose and responsibility
- List exported symbols (classes, functions, types)
- Document dependencies (internal and external)
- Include code examples for key APIs
- Document integration points with other components
- Include change history timeline
MODE: write
CONTEXT: ${contextPaths || '@**/*'}
EXPECTED: Markdown file with: Overview, API Reference, Dependencies, Usage Examples, Change History
CONSTRAINTS: Focus on public API | Include type signatures

OUTPUT FILE: ${absOutputPath}

The file MUST start with this exact frontmatter:

${frontmatter}

Sections to include after frontmatter:
- Responsibility
- Code Locations
- Related Requirements
- Architecture Decisions
- Dependencies (in/out)
- Change History${changeHistoryBlock}`;
    }

    case 'feature': {
      const feat = entity;
      const techIds = feat.techComponentIds || [];
      const componentDocs = techIds
        .map(id => {
          const slug = id.replace(/^tech-/, '');
          return `@.orion/ccw/.doc-index/tech-registry/${slug}.md`;
        })
        .join(' ');
      // Build change history from actions
      const featActions = (docIndex.actions || [])
        .filter(a => (a.affectedFeatures || []).includes(feat.id))
        .map(a => `- ${a.timestamp?.split('T')[0] || 'unknown'} | ${a.type || 'change'} | ${a.description || a.id}`)
        .join('\n');
      const featChangeHistoryBlock = featActions
        ? `\n\nChange History (include as "## Change History" section):\n${featActions}`
        : '';
      return `PURPOSE: Generate feature documentation for ${feat.name}
TASK:
- Describe feature purpose and business value
- List requirements (from requirementIds)
- Document components involved (from techComponentIds)
- Include architecture decisions (from adrIds)
- Provide integration guide
- Include change history timeline
MODE: write
CONTEXT: ${componentDocs || '@.orion/ccw/.doc-index/tech-registry/*.md'}
EXPECTED: Markdown file with: Overview, Requirements, Components, Architecture, Integration, Change History
CONSTRAINTS: Reference Layer 3 component docs | Business-focused language

OUTPUT FILE: ${absOutputPath}

The file MUST start with this exact frontmatter:

${frontmatter}

Sections to include after frontmatter:
- Overview
- Requirements (with mapping status)
- Technical Components
- Architecture Decisions
- Change History${featChangeHistoryBlock}`;
    }

    case 'index': {
      const docIndexDir = dirname(resolve(workDir, outputPath));
      const parentDir = dirname(docIndexDir);
      return `PURPOSE: Generate index document for ${docIndexDir}
TASK:
- List all entries in this directory with brief descriptions
- Create a navigable catalog with links to each document
- Include status/type columns where applicable
MODE: write
CONTEXT: @${parentDir}/doc-index.json
EXPECTED: Markdown index file with: table of entries, descriptions, links
CONSTRAINTS: Catalog format | Link to sibling documents

OUTPUT FILE: ${absOutputPath}

The file MUST start with this exact frontmatter:

${frontmatter}`;
    }

    case 'overview': {
      const isArchitecture = outputPath.endsWith('ARCHITECTURE.md');
      if (isArchitecture) {
        return `PURPOSE: Generate architecture overview document
TASK:
- System design overview
- Component relationships and dependencies
- Key architecture decisions (from ADRs)
- Technology stack
MODE: write
CONTEXT: @.orion/ccw/.doc-index/doc-index.json @.orion/ccw/.doc-index/tech-registry/*.md
EXPECTED: ARCHITECTURE.md with: System Design, Component Diagram, ADRs, Tech Stack
CONSTRAINTS: Architecture-focused | Reference component docs for details

OUTPUT FILE: ${absOutputPath}

The file MUST start with this exact frontmatter:

${frontmatter}`;
      }
      return `PURPOSE: Generate project README with overview and navigation
TASK:
- Project summary and purpose
- Quick start guide
- Navigation to features, components, and architecture
- Link to doc-index.json
MODE: write
CONTEXT: @.orion/ccw/.doc-index/doc-index.json @.orion/ccw/.doc-index/feature-maps/_index.md
EXPECTED: README.md with: Overview, Quick Start, Navigation, Links
CONSTRAINTS: High-level only | Entry point for new developers

OUTPUT FILE: ${absOutputPath}

The file MUST start with this exact frontmatter:

${frontmatter}`;
    }

    case 'schema': {
      return `PURPOSE: Document doc-index.json schema structure and versioning
TASK:
- Document current schema structure (all fields)
- Define versioning policy (semver: major.minor)
- Document migration protocol for version upgrades
- Provide examples for each schema section
MODE: write
CONTEXT: @.orion/ccw/.doc-index/doc-index.json
EXPECTED: SCHEMA.md with: Schema Structure, Versioning Policy, Migration Protocol, Examples
CONSTRAINTS: Complete field documentation | Clear migration steps

OUTPUT FILE: ${absOutputPath}

The file MUST start with this exact frontmatter:

${frontmatter}`;
    }

    default:
      throw new Error(`Unknown strategy: ${strategy}`);
  }
}

// createPromptFile and buildCliCommand imported from doc-utils.mjs

/**
 * Resolve entity from doc-index based on strategy and entityId.
 *
 * @param {string} strategy
 * @param {string|undefined} entityId
 * @param {object} docIndex
 * @returns {object|null}
 */
function resolveEntity(strategy, entityId, docIndex) {
  if (strategy === 'component') {
    if (!entityId) throw new Error('entityId is required for component strategy');
    const comp = (docIndex.technicalComponents || []).find(c => c.id === entityId);
    if (!comp) throw new Error(`Component not found in doc-index: ${entityId}`);
    return comp;
  }

  if (strategy === 'feature') {
    if (!entityId) throw new Error('entityId is required for feature strategy');
    const feat = (docIndex.features || []).find(f => f.id === entityId);
    if (!feat) throw new Error(`Feature not found in doc-index: ${entityId}`);
    return feat;
  }

  // index, overview, schema do not require a specific entity
  return null;
}

/**
 * For the index strategy, get target directories to generate _index.md for.
 * @param {string|undefined} entityId
 * @returns {string[]}
 */
function getIndexTargets(entityId) {
  if (entityId) {
    return [entityId];
  }
  return ['feature-maps', 'tech-registry', 'action-logs', 'planning'];
}

// ── Public handler ─────────────────────────────────────────────────────

/**
 * Generate DDD documentation.
 *
 * @param {object} params
 * @param {string} params.strategy - component|feature|index|overview|schema
 * @param {string} [params.entityId] - Entity ID from doc-index.json
 * @param {string} [params.docIndexPath] - Path to doc-index.json
 * @param {string} [params.tool='gemini'] - CLI tool to use
 * @param {string} [params.model] - Model name (optional)
 * @param {string} [params.dir] - Working directory
 * @returns {Promise<object>}
 */
export async function handler(params) {
  const {
    strategy,
    entityId,
    docIndexPath = DEFAULT_DOC_INDEX_PATH,
    tool = 'gemini',
    model,
    dir,
  } = params;

  // Validate inputs
  if (!strategy || !VALID_STRATEGIES.includes(strategy)) {
    return { error: `Invalid strategy: ${strategy}. Valid: ${VALID_STRATEGIES.join(', ')}` };
  }
  if (!VALID_TOOLS.includes(tool)) {
    return { error: `Invalid tool: ${tool}. Valid: ${VALID_TOOLS.join(', ')}` };
  }

  try {
    const workDir = dir || process.cwd();

    // Load doc-index.json
    const docIndex = loadDocIndex(docIndexPath, workDir);
    const docIndexDir = dirname(resolve(workDir, docIndexPath));

    const actualModel = model || '';

    // Handle index strategy separately (may generate multiple files)
    if (strategy === 'index') {
      const targets = getIndexTargets(entityId);
      const results = [];

      for (const target of targets) {
        const outputPath = join(docIndexDir, target, '_index.md');
        const absOutputDir = dirname(resolve(workDir, outputPath));

        // Ensure directory exists
        mkdirSync(absOutputDir, { recursive: true });

        const frontmatter = buildFrontmatter('index', null, docIndex);
        const prompt = buildDddPrompt('index', null, frontmatter, docIndex, outputPath, workDir);
        const promptFile = createPromptFile(prompt, 'ddd-docs-prompt');
        const command = buildCliCommand(tool, promptFile, actualModel);

        try {
          const startTime = Date.now();
          execSync(command, {
            cwd: docIndexDir,
            encoding: 'utf8',
            stdio: 'inherit',
            timeout: 600000,
            shell: process.platform === 'win32' ? 'powershell.exe' : '/bin/bash',
          });
          const duration = Math.round((Date.now() - startTime) / 1000);
          results.push(`${target}/_index.md (${duration}s)`);
        } finally {
          try { unlinkSync(promptFile); } catch { /* ignore */ }
        }
      }

      return {
        success: true,
        strategy,
        entity_id: entityId,
        output_path: docIndexDir,
        tool,
        model: actualModel,
        message: `Generated index files: ${results.join(', ')}`,
      };
    }

    // Single-file strategies: component, feature, overview, schema
    const entity = resolveEntity(strategy, entityId, docIndex);
    const outputPath = calculateDddOutputPath(strategy, entityId, docIndexDir);
    const absOutputDir = dirname(resolve(workDir, outputPath));

    // Ensure output directory exists
    mkdirSync(absOutputDir, { recursive: true });

    // Build frontmatter and prompt
    const frontmatter = buildFrontmatter(strategy, entity, docIndex);
    const prompt = buildDddPrompt(strategy, entity, frontmatter, docIndex, outputPath, workDir);

    // Create temp prompt file
    const promptFile = createPromptFile(prompt, 'ddd-docs-prompt');

    // Build CLI command
    const command = buildCliCommand(tool, promptFile, actualModel);

    try {
      const startTime = Date.now();

      execSync(command, {
        cwd: docIndexDir,
        encoding: 'utf8',
        stdio: 'inherit',
        timeout: 600000,
        shell: process.platform === 'win32' ? 'powershell.exe' : '/bin/bash',
      });

      const duration = Math.round((Date.now() - startTime) / 1000);

      // Cleanup
      try { unlinkSync(promptFile); } catch { /* ignore */ }

      return {
        success: true,
        strategy,
        entity_id: entityId,
        output_path: outputPath,
        tool,
        model: actualModel,
        duration_seconds: duration,
        message: `Documentation generated successfully in ${duration}s`,
      };
    } catch (error) {
      // Cleanup on error
      try { unlinkSync(promptFile); } catch { /* ignore */ }

      // Tool fallback: gemini -> qwen -> codex
      const fallbackChain = ['gemini', 'qwen', 'codex'];
      const currentIdx = fallbackChain.indexOf(tool);
      if (currentIdx >= 0 && currentIdx < fallbackChain.length - 1) {
        const nextTool = fallbackChain[currentIdx + 1];
        return handler({ ...params, tool: nextTool });
      }

      return {
        error: `Documentation generation failed: ${error.message}`,
        strategy,
        tool,
      };
    }
  } catch (error) {
    return { error: `Tool execution failed: ${error.message}` };
  }
}
