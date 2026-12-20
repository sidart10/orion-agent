#!/usr/bin/env node
/**
 * capture-bookmark-batch skill eval — contract gate (see evals/skills/lib).
 * Sink behavior covered offline by tests/unit/sidecar/cli/lib/para-capture-resource.spec.ts.
 */
import { fileURLToPath } from 'url';
import { dirname, join, resolve } from 'path';
import { runCaptureContractEval } from '../lib/capture-skill-contract.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');

runCaptureContractEval({
  here: HERE,
  skillPath: join(REPO_ROOT, 'prompts/skills/capture-bookmark-batch/SKILL.md'),
  packId: 'capture-bookmark-batch',
  name: 'capture-bookmark-batch',
  extra: [
    { check: 'loops-over-a-list', ok: (b) => /batch/i.test(b) && /loop/i.test(b), detail: 'must loop the sink over a list of URLs' },
    { check: 'items-reviewable', ok: (b) => /review/i.test(b), detail: 'bulk items must be reviewable (not silently committed)' },
    { check: 'resilient-loop', ok: (b) => /never abort|continue the batch|keep going/i.test(b), detail: 'one bad URL must not abort the batch' },
  ],
});
