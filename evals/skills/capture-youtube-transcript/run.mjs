#!/usr/bin/env node
/**
 * capture-youtube-transcript skill eval — contract gate (see evals/skills/lib).
 * Sink behavior covered offline by tests/unit/sidecar/cli/lib/para-capture-resource.spec.ts.
 */
import { fileURLToPath } from 'url';
import { dirname, join, resolve } from 'path';
import { runCaptureContractEval } from '../lib/capture-skill-contract.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');

runCaptureContractEval({
  here: HERE,
  skillPath: join(REPO_ROOT, 'prompts/skills/capture-youtube-transcript/SKILL.md'),
  packId: 'capture-youtube-transcript',
  name: 'capture-youtube-transcript',
  extra: [
    { check: 'types-transcript', ok: (b) => /--type transcript/.test(b), detail: 'must file via the sink with --type transcript' },
    { check: 'honest-about-placeholder', ok: (b) => /placeholder/i.test(b), detail: 'must be honest when only the page (not the spoken transcript) was fetched' },
  ],
});
