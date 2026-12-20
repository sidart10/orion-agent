import {
  matchesCredentialPathFloor,
  matchesSecretPathFloor,
} from '../config/secret-path-floor.mjs';
import { realpathSyncSafe } from '../engine/pi-sandbox/path-policy.mjs';
import { getHardDangerousOperationReason } from './danger.mjs';

const WRITE_LIKE_TOOL = /(?:write|edit|create|update|delete|remove|save|put|upload|copy|move|rename)/i;
const PATH_ARGUMENTS = Object.freeze({
  file_path: 'path',
  filePath: 'path',
  file_paths: 'path',
  filePaths: 'path',
  path: 'path',
  paths: 'path',
  source: 'source',
  source_path: 'source',
  sourcePath: 'source',
  source_paths: 'source',
  sourcePaths: 'source',
  src: 'source',
  from: 'source',
  old_path: 'source',
  oldPath: 'source',
  old_paths: 'source',
  oldPaths: 'source',
  destination: 'destination',
  destination_path: 'destination',
  destinationPath: 'destination',
  destination_paths: 'destination',
  destinationPaths: 'destination',
  dest: 'destination',
  to: 'destination',
  target: 'destination',
  target_path: 'destination',
  targetPath: 'destination',
  target_paths: 'destination',
  targetPaths: 'destination',
  output_path: 'destination',
  outputPath: 'destination',
  output_paths: 'destination',
  outputPaths: 'destination',
  new_path: 'destination',
  newPath: 'destination',
  new_paths: 'destination',
  newPaths: 'destination',
});

function pathValues(value, key) {
  if (Array.isArray(value)) return value.filter((item) => typeof item === 'string');
  if (typeof value !== 'string' || value.length === 0) return [];
  if (key === 'paths' && value.trimStart().startsWith('[')) {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) {
        return parsed.filter((item) => typeof item === 'string');
      }
    } catch {
      // Treat malformed JSON as one literal path; downstream validation still applies.
    }
  }
  return [value];
}

/**
 * Every path-like argument of a tool input with its role
 * ('path' | 'source' | 'destination'). Shared with the CanonicalPathPolicy
 * obligation enumerator (#587 Phase C) so the floor and containment see the
 * same set of paths.
 */
export function collectPathArguments(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return [];
  const paths = [];
  for (const [key, role] of Object.entries(PATH_ARGUMENTS)) {
    for (const value of pathValues(input[key], key)) paths.push({ value, role });
  }
  return paths;
}

export function getToolHardDenyReason(toolName, input) {
  const dangerousReason = getHardDangerousOperationReason(toolName, input);
  if (dangerousReason) return dangerousReason;

  for (const { value, role } of collectPathArguments(input)) {
    const canonicalPath = realpathSyncSafe(value);
    if (matchesCredentialPathFloor(canonicalPath)) {
      return 'Protected credential path';
    }
    if (
      (role === 'destination' || WRITE_LIKE_TOOL.test(toolName)) &&
      matchesSecretPathFloor(canonicalPath)
    ) {
      return 'Protected credential or application-state path';
    }
  }
  return null;
}
