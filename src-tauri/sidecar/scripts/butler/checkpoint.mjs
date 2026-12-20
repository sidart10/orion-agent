#!/usr/bin/env node
/**
 * checkpoint.mjs — Save/load workflow state for resume
 *
 * Stores workflow checkpoints as JSON files at {orionHome}/.orion/checkpoints/.
 * Enables resume-across-sessions pattern.
 *
 * Usage:
 *   node scripts/butler/checkpoint.mjs --action save --workflow "inbox-triage" --state '{"step":3,"processed":5}'
 *   node scripts/butler/checkpoint.mjs --action load --workflow "inbox-triage" --format json
 *   node scripts/butler/checkpoint.mjs --action clear --workflow "inbox-triage"
 *   node scripts/butler/checkpoint.mjs --action list --format json
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { outputJson, outputError, parseArgs } from './lib/format.mjs';
import { getOrionHome } from '../../lib/paths.mjs';

const args = parseArgs(process.argv);
const action = args.action || 'list';
const CHECKPOINTS_DIR = join(getOrionHome(), '.orion', 'checkpoints');

function ensureDir() {
  if (!existsSync(CHECKPOINTS_DIR)) {
    mkdirSync(CHECKPOINTS_DIR, { recursive: true });
  }
}

function checkpointPath(workflow) {
  return join(CHECKPOINTS_DIR, `${workflow}.json`);
}

try {
  if (action === 'save') {
    if (!args.workflow) outputError('--workflow is required for save', 'INVALID_ARGS');
    if (!args.state) outputError('--state is required for save (JSON string)', 'INVALID_ARGS');

    let state;
    try {
      state = JSON.parse(args.state);
    } catch {
      outputError('--state must be valid JSON', 'INVALID_JSON');
    }

    ensureDir();
    const checkpoint = {
      workflow: args.workflow,
      state,
      savedAt: new Date().toISOString(),
    };
    writeFileSync(checkpointPath(args.workflow), JSON.stringify(checkpoint, null, 2));

    outputJson({ action: 'save', workflow: args.workflow, success: true, savedAt: checkpoint.savedAt });
  } else if (action === 'load') {
    if (!args.workflow) outputError('--workflow is required for load', 'INVALID_ARGS');

    const path = checkpointPath(args.workflow);
    if (!existsSync(path)) {
      outputJson({ action: 'load', workflow: args.workflow, exists: false, state: null });
    } else {
      const data = JSON.parse(readFileSync(path, 'utf-8'));
      outputJson({ action: 'load', workflow: args.workflow, exists: true, ...data });
    }
  } else if (action === 'clear') {
    if (!args.workflow) outputError('--workflow is required for clear', 'INVALID_ARGS');

    const path = checkpointPath(args.workflow);
    if (existsSync(path)) {
      unlinkSync(path);
      outputJson({ action: 'clear', workflow: args.workflow, cleared: true });
    } else {
      outputJson({ action: 'clear', workflow: args.workflow, cleared: false, reason: 'no checkpoint found' });
    }
  } else if (action === 'list') {
    ensureDir();
    const files = readdirSync(CHECKPOINTS_DIR)
      .filter(f => f.endsWith('.json'))
      .map(f => {
        try {
          const data = JSON.parse(readFileSync(join(CHECKPOINTS_DIR, f), 'utf-8'));
          return { workflow: data.workflow, savedAt: data.savedAt };
        } catch {
          return { workflow: f.replace('.json', ''), savedAt: null };
        }
      });

    outputJson({ action: 'list', count: files.length, checkpoints: files });
  } else {
    outputError(`Unknown action: ${action}. Use save, load, clear, or list.`, 'INVALID_ACTION');
  }
} catch (err) {
  outputError(err.message, 'CHECKPOINT_ERROR');
}
