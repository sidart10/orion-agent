/**
 * CCW Spec Loader MCP Tool
 *
 * Load, list, and validate workflow specification files.
 * Ported from CCW tools/spec-loader.ts (472 LOC) + spec-keyword-extractor.ts (~200 LOC).
 * Deferred: spec-init.ts, spec-index-builder.ts (not blocking for MVP).
 */

import { z } from 'zod';
import { existsSync, readFileSync, readdirSync, statSync } from 'fs';
import { join, basename, extname, resolve, sep } from 'path';
import { parse as parseYaml } from 'yaml';
import { getCcwProjectPathsForRead } from '../config/paths.mjs';

// ── Spec Schema ───────────────────────────────────────────────────────

const VALID_SPEC_EXTENSIONS = ['.yaml', '.yml', '.json'];

/**
 * Extract keywords from a spec for search indexing.
 * Simplified from CCW spec-keyword-extractor.ts.
 *
 * @param {object} spec - Parsed spec object
 * @returns {string[]} Keywords
 */
function extractKeywords(spec) {
  const keywords = new Set();

  if (spec.name) keywords.add(spec.name.toLowerCase());
  if (spec.description) {
    spec.description.toLowerCase().split(/\s+/).forEach(w => {
      if (w.length > 3) keywords.add(w);
    });
  }
  if (Array.isArray(spec.tags)) {
    spec.tags.forEach(t => keywords.add(String(t).toLowerCase()));
  }
  if (Array.isArray(spec.steps)) {
    spec.steps.forEach(step => {
      if (step.name) keywords.add(step.name.toLowerCase());
    });
  }

  return [...keywords];
}

/**
 * Validate a workflow spec.
 *
 * @param {object} spec
 * @returns {{ valid: boolean, errors: string[] }}
 */
function validateSpec(spec) {
  const errors = [];

  if (!spec.name || typeof spec.name !== 'string') {
    errors.push('Missing or invalid "name" field');
  }
  if (!spec.version || typeof spec.version !== 'string') {
    errors.push('Missing or invalid "version" field');
  }
  if (!Array.isArray(spec.steps) || spec.steps.length === 0) {
    errors.push('Missing or empty "steps" array');
  } else {
    spec.steps.forEach((step, i) => {
      if (!step.prompt && !step.command && !step.skill) {
        errors.push(`Step ${i}: must have at least one of "prompt", "command", or "skill"`);
      }
    });
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Parse a spec file (YAML or JSON).
 *
 * @param {string} filePath
 * @returns {object|null}
 */
function parseSpecFile(filePath) {
  try {
    const content = readFileSync(filePath, 'utf-8');
    const ext = extname(filePath).toLowerCase();

    if (ext === '.json') {
      return JSON.parse(content);
    }
    if (ext === '.yaml' || ext === '.yml') {
      // JSON is a subset of YAML, so parseYaml handles .yaml files that are
      // actually JSON as well as real YAML. A structured object is required so
      // downstream consumers can read spec.name / spec.steps / spec.tags.
      const parsed = parseYaml(content);
      // YAML scalars parse successfully but are not valid workflow specs.
      return parsed && typeof parsed === 'object' ? parsed : null;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * @param {object} deps
 * @param {string} deps.projectPath
 * @param {Function} deps.log
 * @returns {Array} MCP tool definitions
 */
export function getTools(deps) {
  const { projectPath, log } = deps;

  return [
    {
      name: 'spec_loader',
      description: `Load and manage CCW workflow specifications. Actions:
- load: Load a specific spec file by path or name
- list: List all specs in the project's spec directory
- validate: Validate a spec against the schema
- search: Search specs by keyword`,
      inputSchema: z.object({
        action: z.enum(['load', 'list', 'validate', 'search']),
        path: z.string().optional().describe('Spec file path (for load)'),
        name: z.string().optional().describe('Spec name (for load by name)'),
        query: z.string().optional().describe('Search keyword (for search)'),
      }),
      async execute(input) {
        try {
          const readPaths = getCcwProjectPathsForRead(projectPath);
          // Specs can be in project root or .orion/ccw/specs/
          const specDirs = [
            join(projectPath, '.ccw', 'specs'),
            join(projectPath, 'specs'),
            join(readPaths.root, 'specs'),
          ];

          switch (input.action) {
            case 'load': {
              if (input.path) {
                // Path containment: only allow reading from spec directories
                const resolved = resolve(input.path);
                const allowed = specDirs.some(d => {
                  const base = resolve(d);
                  // CRITICAL: append separator to prevent /specs matching /specs-evil/
                  return resolved === base || resolved.startsWith(base + sep);
                });
                if (!allowed) {
                  return { type: 'text', text: JSON.stringify({ error: 'Path outside allowed spec directories' }) };
                }
                const spec = parseSpecFile(input.path);
                if (!spec) {
                  return { type: 'text', text: JSON.stringify({ error: `Failed to parse spec: ${input.path}` }) };
                }
                return { type: 'text', text: JSON.stringify(spec) };
              }
              if (input.name) {
                // Search spec dirs for matching name
                for (const dir of specDirs) {
                  if (!existsSync(dir)) continue;
                  for (const file of readdirSync(dir)) {
                    if (!VALID_SPEC_EXTENSIONS.includes(extname(file).toLowerCase())) continue;
                    const nameWithoutExt = basename(file, extname(file));
                    if (nameWithoutExt === input.name || nameWithoutExt.includes(input.name)) {
                      const spec = parseSpecFile(join(dir, file));
                      if (spec) return { type: 'text', text: JSON.stringify(spec) };
                    }
                  }
                }
                return { type: 'text', text: JSON.stringify({ error: `Spec not found: ${input.name}` }) };
              }
              return { type: 'text', text: JSON.stringify({ error: 'path or name required for load' }) };
            }

            case 'list': {
              const specs = [];
              for (const dir of specDirs) {
                if (!existsSync(dir)) continue;
                for (const file of readdirSync(dir)) {
                  if (!VALID_SPEC_EXTENSIONS.includes(extname(file).toLowerCase())) continue;
                  const filePath = join(dir, file);
                  const stat = statSync(filePath);
                  const spec = parseSpecFile(filePath);
                  specs.push({
                    name: basename(file, extname(file)),
                    path: filePath,
                    size: stat.size,
                    modified: stat.mtime.toISOString(),
                    specName: spec?.name || null,
                    stepCount: spec?.steps?.length || 0,
                  });
                }
              }
              return { type: 'text', text: JSON.stringify({ specs, count: specs.length }) };
            }

            case 'validate': {
              if (!input.path && !input.name) {
                return { type: 'text', text: JSON.stringify({ error: 'path or name required for validate' }) };
              }
              // Path containment: same check as 'load' action
              if (input.path) {
                const resolvedValidate = resolve(input.path);
                const allowedValidate = specDirs.some(d => {
                  const base = resolve(d);
                  return resolvedValidate === base || resolvedValidate.startsWith(base + sep);
                });
                if (!allowedValidate) {
                  return { type: 'text', text: JSON.stringify({ error: 'Path outside allowed spec directories' }) };
                }
              }
              const specPath = input.path || (() => {
                for (const dir of specDirs) {
                  if (!existsSync(dir)) continue;
                  for (const file of readdirSync(dir)) {
                    if (basename(file, extname(file)).includes(input.name)) {
                      return join(dir, file);
                    }
                  }
                }
                return null;
              })();

              if (!specPath) {
                return { type: 'text', text: JSON.stringify({ error: `Spec not found: ${input.name}` }) };
              }

              const spec = parseSpecFile(specPath);
              if (!spec) {
                return { type: 'text', text: JSON.stringify({ valid: false, errors: ['Failed to parse spec file'] }) };
              }
              const result = validateSpec(spec);
              return { type: 'text', text: JSON.stringify(result) };
            }

            case 'search': {
              if (!input.query) {
                return { type: 'text', text: JSON.stringify({ error: 'query required for search' }) };
              }
              const q = input.query.toLowerCase();
              const results = [];

              for (const dir of specDirs) {
                if (!existsSync(dir)) continue;
                for (const file of readdirSync(dir)) {
                  if (!VALID_SPEC_EXTENSIONS.includes(extname(file).toLowerCase())) continue;
                  const spec = parseSpecFile(join(dir, file));
                  if (!spec) continue;
                  const keywords = extractKeywords(spec);
                  if (keywords.some(k => k.includes(q)) || basename(file).toLowerCase().includes(q)) {
                    results.push({
                      name: basename(file, extname(file)),
                      path: join(dir, file),
                      specName: spec.name || null,
                      keywords: keywords.slice(0, 10),
                    });
                  }
                }
              }
              return { type: 'text', text: JSON.stringify({ results, count: results.length }) };
            }

            default:
              return { type: 'text', text: JSON.stringify({ error: `Unknown action: ${input.action}` }) };
          }
        } catch (err) {
          return { type: 'text', text: JSON.stringify({ error: err.message }) };
        }
      },
    },
  ];
}
