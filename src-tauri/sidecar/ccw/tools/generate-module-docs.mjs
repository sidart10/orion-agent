/**
 * Generate Module Docs Tool
 *
 * Generate documentation for modules and projects with multiple strategies:
 * - full: Full documentation (API.md + README.md for all directories)
 * - single: Single-layer documentation (current directory only)
 * - project-readme: Project overview from module docs
 * - project-architecture: System design documentation
 * - http-api: HTTP API documentation
 *
 * Wraps CLI tools (gemini, qwen, codex) with specialized prompts.
 * Output goes to .orion/ccw/docs/{projectName}/...
 *
 * Ported from CCW tools/generate-module-docs.ts (437 LOC)
 */

import { readdirSync, statSync, existsSync, readFileSync, mkdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { join, resolve, basename, extname, relative } from 'node:path';
import { execSync } from 'node:child_process';
import { homedir } from 'node:os';
import { createPromptFile, buildCliCommand } from './doc-utils.mjs';

// ── Constants ──────────────────────────────────────────────────────────

/** Directories to exclude from scanning */
const EXCLUDE_DIRS = [
  '.git', '__pycache__', 'node_modules', '.venv', 'venv', 'env',
  'dist', 'build', '.cache', '.pytest_cache', '.mypy_cache',
  'coverage', '.nyc_output', 'logs', 'tmp', 'temp', '.workflow',
];

/** Code file extensions */
const CODE_EXTENSIONS = [
  '.ts', '.tsx', '.js', '.jsx', '.py', '.sh', '.go', '.rs',
];

/** Valid strategies */
const VALID_STRATEGIES = ['full', 'single', 'project-readme', 'project-architecture', 'http-api'];

/** Valid CLI tools */
const VALID_TOOLS = ['gemini', 'qwen', 'codex'];

/** Template paths (relative to vault root) */
const TEMPLATE_BASE = '.orion/ccw/templates/prompts/documentation';

// ── Internal helpers ───────────────────────────────────────────────────

/**
 * Detect folder type (code vs navigation).
 * @param {string} dirPath
 * @returns {'code'|'navigation'}
 */
function detectFolderType(dirPath) {
  try {
    const entries = readdirSync(dirPath, { withFileTypes: true });
    const codeFiles = entries.filter(e => {
      if (!e.isFile()) return false;
      const ext = extname(e.name).toLowerCase();
      return CODE_EXTENSIONS.includes(ext);
    });
    return codeFiles.length > 0 ? 'code' : 'navigation';
  } catch {
    return 'navigation';
  }
}

/**
 * Calculate output path relative to project root.
 * @param {string} sourcePath
 * @param {string} projectName
 * @param {string} projectRoot
 * @returns {string}
 */
function calculateOutputPath(sourcePath, projectName, projectRoot) {
  const absSource = resolve(sourcePath);
  const normRoot = resolve(projectRoot);
  let relPath = relative(normRoot, absSource);
  relPath = relPath.replace(/\\/g, '/');

  return join('.orion', 'ccw', 'docs', projectName, relPath);
}

/**
 * Load template content from vault or fallback to defaults.
 * @param {string} templateName
 * @param {string} [vaultRoot]
 * @returns {string}
 */
function loadTemplate(templateName, vaultRoot) {
  if (vaultRoot) {
    const templatePath = join(vaultRoot, TEMPLATE_BASE, `${templateName}.txt`);
    if (existsSync(templatePath)) {
      return readFileSync(templatePath, 'utf8');
    }
  }

  // Also check home directory for global templates
  const homeTemplatePath = join(homedir(), '.orion', 'ccw', 'templates', 'prompts', 'documentation', `${templateName}.txt`);
  if (existsSync(homeTemplatePath)) {
    return readFileSync(homeTemplatePath, 'utf8');
  }

  return getDefaultTemplate(templateName);
}

/**
 * Get default template content.
 * @param {string} templateName
 * @returns {string}
 */
function getDefaultTemplate(templateName) {
  const fallbacks = {
    'api': 'Generate API documentation with function signatures, parameters, return values, and usage examples.',
    'module-readme': 'Generate README documentation with purpose, usage, configuration, and examples.',
    'folder-navigation': 'Generate navigation README with overview of subdirectories and their purposes.',
    'project-readme': 'Generate project README with overview, installation, usage, and configuration.',
    'project-architecture': 'Generate ARCHITECTURE.md with system design, components, and data flow.',
  };

  return fallbacks[templateName] || 'Generate comprehensive documentation.';
}

// createPromptFile and buildCliCommand imported from doc-utils.mjs

/**
 * Scan directory structure and return info.
 * @param {string} targetPath
 * @returns {{ info: string, folderType: 'code'|'navigation' }}
 */
function scanDirectoryStructure(targetPath) {
  const lines = [];
  const dirName = basename(targetPath);

  let totalFiles = 0;
  let totalDirs = 0;

  function countRecursive(dir) {
    try {
      const entries = readdirSync(dir, { withFileTypes: true });
      entries.forEach(e => {
        if (e.name.startsWith('.') || EXCLUDE_DIRS.includes(e.name)) return;
        if (e.isFile()) totalFiles++;
        else if (e.isDirectory()) {
          totalDirs++;
          countRecursive(join(dir, e.name));
        }
      });
    } catch {
      // Ignore
    }
  }

  countRecursive(targetPath);
  const folderType = detectFolderType(targetPath);

  lines.push(`Directory: ${dirName}`);
  lines.push(`Total files: ${totalFiles}`);
  lines.push(`Total directories: ${totalDirs}`);
  lines.push(`Folder type: ${folderType}`);

  return {
    info: lines.join('\n'),
    folderType,
  };
}

// ── Public handler ─────────────────────────────────────────────────────

/**
 * Generate module documentation.
 *
 * @param {object} params
 * @param {string} params.strategy - full|single|project-readme|project-architecture|http-api
 * @param {string} params.sourcePath - Source module directory path
 * @param {string} params.projectName - Project name for output path
 * @param {string} [params.tool='gemini'] - CLI tool to use
 * @param {string} [params.model] - Model name (optional)
 * @param {string} [params.dir] - Working directory (defaults to cwd)
 * @returns {Promise<object>}
 */
export async function handler(params) {
  const { strategy, sourcePath, projectName, tool = 'gemini', model, dir } = params;

  // Validate inputs
  if (!strategy || !VALID_STRATEGIES.includes(strategy)) {
    return { error: `Invalid strategy: ${strategy}. Valid: ${VALID_STRATEGIES.join(', ')}` };
  }
  if (!sourcePath) {
    return { error: 'sourcePath is required' };
  }
  if (!projectName) {
    return { error: 'projectName is required' };
  }
  if (!VALID_TOOLS.includes(tool)) {
    return { error: `Invalid tool: ${tool}. Valid: ${VALID_TOOLS.join(', ')}` };
  }

  try {
    const workDir = dir || process.cwd();
    const targetPath = resolve(workDir, sourcePath);

    if (!existsSync(targetPath)) {
      return { error: `Directory not found: ${targetPath}` };
    }

    if (!statSync(targetPath).isDirectory()) {
      return { error: `Not a directory: ${targetPath}` };
    }

    const actualModel = model || '';

    // Scan directory
    const { info: structureInfo, folderType } = scanDirectoryStructure(targetPath);

    // Calculate output path
    const outputPath = calculateOutputPath(targetPath, projectName, workDir);
    const absOutputPath = resolve(workDir, outputPath);

    // Ensure output directory exists
    mkdirSync(absOutputPath, { recursive: true });

    // Build prompt based on strategy
    let prompt;
    let templateContent;

    switch (strategy) {
      case 'full':
      case 'single':
        if (folderType === 'code') {
          templateContent = loadTemplate('api');
          prompt = `Directory Structure Analysis:\n${structureInfo}\n\nRead: ${strategy === 'full' ? '@**/*' : '@*.ts @*.tsx @*.js @*.jsx @*.py @*.sh @*.md @*.json'}\n\nGenerate documentation files:\n- API.md: Code API documentation\n- README.md: Module overview and usage\n\nOutput directory: ${absOutputPath}\n\nTemplate Guidelines:\n${templateContent}`;
        } else {
          templateContent = loadTemplate('folder-navigation');
          prompt = `Directory Structure Analysis:\n${structureInfo}\n\nRead: @*/API.md @*/README.md\n\nGenerate documentation file:\n- README.md: Navigation overview of subdirectories\n\nOutput directory: ${absOutputPath}\n\nTemplate Guidelines:\n${templateContent}`;
        }
        break;

      case 'project-readme': {
        templateContent = loadTemplate('project-readme');
        const projectDocsDir = resolve(workDir, '.orion', 'ccw', 'docs', projectName);
        prompt = `Read all module documentation:\n@.orion/ccw/docs/${projectName}/**/API.md\n@.orion/ccw/docs/${projectName}/**/README.md\n\nGenerate project-level documentation:\n- README.md in ${projectDocsDir}/\n\nTemplate Guidelines:\n${templateContent}`;
        break;
      }

      case 'project-architecture': {
        templateContent = loadTemplate('project-architecture');
        const projectArchDir = resolve(workDir, '.orion', 'ccw', 'docs', projectName);
        prompt = `Read project documentation:\n@.orion/ccw/docs/${projectName}/README.md\n@.orion/ccw/docs/${projectName}/**/API.md\n\nGenerate:\n- ARCHITECTURE.md: System design documentation\n- EXAMPLES.md: Usage examples\n\nOutput directory: ${projectArchDir}/\n\nTemplate Guidelines:\n${templateContent}`;
        break;
      }

      case 'http-api': {
        const apiDocsDir = resolve(workDir, '.orion', 'ccw', 'docs', projectName, 'api');
        prompt = `Read API route files:\n@**/routes/**/*.ts @**/routes/**/*.js\n@**/api/**/*.ts @**/api/**/*.js\n\nGenerate HTTP API documentation:\n- api/README.md: REST API endpoints documentation\n\nOutput directory: ${apiDocsDir}/`;
        break;
      }
    }

    // Create temporary prompt file
    const promptFile = createPromptFile(prompt);

    // Build command using file-based prompt
    const command = buildCliCommand(tool, promptFile, actualModel);

    try {
      const startTime = Date.now();

      execSync(command, {
        cwd: targetPath,
        encoding: 'utf8',
        stdio: 'inherit',
        timeout: 600000, // 10 minutes
        shell: process.platform === 'win32' ? 'powershell.exe' : '/bin/bash',
      });

      const duration = Math.round((Date.now() - startTime) / 1000);

      // Cleanup prompt file
      try { unlinkSync(promptFile); } catch { /* ignore */ }

      return {
        success: true,
        strategy,
        source_path: sourcePath,
        project_name: projectName,
        output_path: outputPath,
        folder_type: folderType,
        tool,
        model: actualModel,
        duration_seconds: duration,
        message: `Documentation generated successfully in ${duration}s`,
      };
    } catch (error) {
      // Cleanup prompt file on error
      try { unlinkSync(promptFile); } catch { /* ignore */ }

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
