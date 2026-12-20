import { readdir, readFile, stat } from 'fs/promises';
import { basename, join } from 'path';

export const VALID_MODES = ['ci', 'deterministic', 'model-matrix', 'live-canary'];
const VALID_COST_CLASSES = ['none', 'low', 'medium', 'high', 'manual'];
const REQUIRED_REQUIRES_FLAGS = ['sidecar', 'fixtureVault', 'network', 'realVault'];
const REQUIRED_PACK_DIRS = ['fixtures', 'scenarios', 'graders'];
const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

export class PackLoaderError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = 'PackLoaderError';
    this.code = options.code || 'PACK_LOADER_ERROR';
    this.details = options.details || [];
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function fieldPath(prefix, field) {
  return prefix ? `${prefix}.${field}` : field;
}

function validateNonEmptyString(value, path, errors) {
  if (typeof value !== 'string' || value.trim() === '') {
    errors.push(`${path} must be a non-empty string`);
  }
}

function validateStringArray(value, path, errors, options = {}) {
  const { required = true, allowedValues = null, nonEmpty = required } = options;

  if (value === undefined && !required) {
    return;
  }

  if (!Array.isArray(value)) {
    errors.push(`${path} must be an array`);
    return;
  }

  if (nonEmpty && value.length === 0) {
    errors.push(`${path} must not be empty`);
  }

  for (const [index, item] of value.entries()) {
    if (typeof item !== 'string' || item.trim() === '') {
      errors.push(`${path}[${index}] must be a non-empty string`);
      continue;
    }
    if (allowedValues && !allowedValues.includes(item)) {
      errors.push(`${path}[${index}] must be one of ${allowedValues.join(', ')}`);
    }
  }
}

function validateRequires(requires, errors) {
  if (!isPlainObject(requires)) {
    errors.push('requires must be an object');
    return;
  }

  for (const flag of REQUIRED_REQUIRES_FLAGS) {
    if (typeof requires[flag] !== 'boolean') {
      errors.push(`requires.${flag} must be a boolean`);
    }
  }
}

function validateScenario(scenario, index, manifestModes, errors) {
  const prefix = `scenarios[${index}]`;

  if (!isPlainObject(scenario)) {
    errors.push(`${prefix} must be an object`);
    return;
  }

  validateNonEmptyString(scenario.id, fieldPath(prefix, 'id'), errors);
  if (typeof scenario.id === 'string' && !ID_PATTERN.test(scenario.id)) {
    errors.push(`${prefix}.id must match ${ID_PATTERN}`);
  }

  validateNonEmptyString(scenario.name, fieldPath(prefix, 'name'), errors);

  if (scenario.description !== undefined && typeof scenario.description !== 'string') {
    errors.push(`${prefix}.description must be a string`);
  }

  validateStringArray(scenario.modes, fieldPath(prefix, 'modes'), errors, {
    required: false,
    allowedValues: VALID_MODES,
    nonEmpty: true,
  });

  if (Array.isArray(scenario.modes)) {
    for (const mode of scenario.modes) {
      if (!manifestModes.includes(mode)) {
        errors.push(`${prefix}.modes includes "${mode}", which is not enabled by manifest.modes`);
      }
    }
  }
}

export function validateManifest(manifest, context = {}) {
  const errors = [];

  if (!isPlainObject(manifest)) {
    throw new PackLoaderError('Manifest must be a JSON object', {
      code: 'INVALID_MANIFEST',
      details: ['manifest root must be an object'],
    });
  }

  validateNonEmptyString(manifest.id, 'id', errors);
  if (typeof manifest.id === 'string' && !ID_PATTERN.test(manifest.id)) {
    errors.push(`id must match ${ID_PATTERN}`);
  }

  if (context.packDirName && manifest.id !== context.packDirName) {
    errors.push(`id must match pack directory name "${context.packDirName}"`);
  }

  validateNonEmptyString(manifest.name, 'name', errors);
  validateNonEmptyString(manifest.owner, 'owner', errors);
  validateStringArray(manifest.modes, 'modes', errors, {
    allowedValues: VALID_MODES,
  });
  validateRequires(manifest.requires, errors);
  validateStringArray(manifest.allowedModels, 'allowedModels', errors);

  if (!VALID_COST_CLASSES.includes(manifest.costClass)) {
    errors.push(`costClass must be one of ${VALID_COST_CLASSES.join(', ')}`);
  }

  if (manifest.description !== undefined && typeof manifest.description !== 'string') {
    errors.push('description must be a string');
  }

  if (manifest.scenarios !== undefined && !Array.isArray(manifest.scenarios)) {
    errors.push('scenarios must be an array when provided');
  }

  const manifestModes = Array.isArray(manifest.modes) ? manifest.modes : [];
  if (Array.isArray(manifest.scenarios)) {
    const ids = new Set();
    for (const [index, scenario] of manifest.scenarios.entries()) {
      validateScenario(scenario, index, manifestModes, errors);
      if (isPlainObject(scenario) && typeof scenario.id === 'string') {
        if (ids.has(scenario.id)) {
          errors.push(`scenarios contains duplicate id "${scenario.id}"`);
        }
        ids.add(scenario.id);
      }
    }
  }

  if (errors.length > 0) {
    const label = context.packDirName || manifest.id || context.manifestPath || 'unknown';
    throw new PackLoaderError(`Malformed pack "${label}": ${errors.join('; ')}`, {
      code: 'INVALID_MANIFEST',
      details: errors,
    });
  }

  return {
    ...manifest,
    scenarios: manifest.scenarios || [],
  };
}

async function assertRequiredPackDirs(packDir, packId) {
  const missing = [];

  for (const dirName of REQUIRED_PACK_DIRS) {
    try {
      const dirStat = await stat(join(packDir, dirName));
      if (!dirStat.isDirectory()) {
        missing.push(`${dirName}/`);
      }
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        missing.push(`${dirName}/`);
      } else {
        throw error;
      }
    }
  }

  if (missing.length > 0) {
    throw new PackLoaderError(`Malformed pack "${packId}": missing required directories ${missing.join(', ')}`, {
      code: 'INVALID_PACK_DIRECTORIES',
      details: missing,
    });
  }
}

export async function loadPack(packDir, options = {}) {
  const packDirName = options.packDirName || basename(packDir);
  const manifestPath = join(packDir, 'manifest.json');
  let raw;

  try {
    raw = await readFile(manifestPath, 'utf-8');
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      throw new PackLoaderError(`Malformed pack "${packDirName}": missing manifest.json`, {
        code: 'MISSING_MANIFEST',
      });
    }
    throw error;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new PackLoaderError(`Malformed pack "${packDirName}": manifest.json contains invalid JSON: ${error.message}`, {
      code: 'INVALID_JSON',
    });
  }

  const manifest = validateManifest(parsed, { packDirName, manifestPath });
  await assertRequiredPackDirs(packDir, manifest.id);

  return {
    ...manifest,
    dir: packDir,
    manifestPath,
  };
}

export async function discoverPacks(options = {}) {
  const { packsDir } = options;
  if (!packsDir) {
    throw new PackLoaderError('packsDir is required', { code: 'PACKS_DIR_REQUIRED' });
  }

  let entries;
  try {
    entries = await readdir(packsDir, { withFileTypes: true });
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      throw new PackLoaderError(`Pack directory not found: ${packsDir}`, {
        code: 'PACKS_DIR_NOT_FOUND',
      });
    }
    throw error;
  }

  const packDirs = entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name));

  const packs = [];
  for (const entry of packDirs) {
    packs.push(await loadPack(join(packsDir, entry.name), { packDirName: entry.name }));
  }

  return packs;
}

export function selectPacks(packs, filters = {}) {
  const { pack: packId, mode } = filters;
  let selected = packs;

  if (packId) {
    selected = packs.filter((pack) => pack.id === packId);
    if (selected.length === 0) {
      throw new PackLoaderError(`Pack not found: ${packId}`, { code: 'PACK_NOT_FOUND' });
    }
  }

  if (mode) {
    selected = selected.filter((pack) => pack.modes.includes(mode));
  }

  if (selected.length === 0) {
    const label = packId ? `pack "${packId}"` : 'available packs';
    throw new PackLoaderError(`No ${label} can run in mode "${mode}"`, { code: 'NO_PACKS_FOR_MODE' });
  }

  return selected;
}

export function selectScenarios(packs, filters = {}) {
  const { scenario: scenarioId, mode } = filters;
  const scenarios = [];

  for (const pack of packs) {
    for (const scenario of pack.scenarios) {
      const scenarioModes = scenario.modes || pack.modes;
      if (mode && !scenarioModes.includes(mode)) {
        continue;
      }

      scenarios.push({
        ...scenario,
        packId: pack.id,
        packName: pack.name,
      });
    }
  }

  if (!scenarioId) {
    return scenarios;
  }

  const selected = scenarios.filter((scenario) => scenario.id === scenarioId);
  if (selected.length === 0) {
    throw new PackLoaderError(`Scenario not found for selected packs/mode: ${scenarioId}`, {
      code: 'SCENARIO_NOT_FOUND',
    });
  }

  return selected;
}

export function formatPackList(packs) {
  const lines = ['', `Release-gate packs (${packs.length})`, ''];

  for (const pack of packs) {
    lines.push(`- ${pack.id}: ${pack.name}`);
    lines.push(`  owner: ${pack.owner}`);
    lines.push(`  modes: ${pack.modes.join(', ')}`);
    lines.push(`  scenarios: ${pack.scenarios.length}`);
  }

  lines.push('');
  return lines.join('\n');
}

export function formatDryRun({ mode, packs, scenarios }) {
  const lines = ['', `Dry run: ${scenarios.length} scenario(s) in ${mode} mode`, ''];

  for (const pack of packs) {
    const packScenarios = scenarios.filter((scenario) => scenario.packId === pack.id);
    lines.push(`[${pack.id}] ${pack.name}`);
    if (packScenarios.length === 0) {
      lines.push('  - no scenarios selected');
      continue;
    }

    for (const scenario of packScenarios) {
      lines.push(`  - ${scenario.id}: ${scenario.name}`);
    }
  }

  lines.push('');
  return lines.join('\n');
}
