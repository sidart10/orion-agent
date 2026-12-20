#!/usr/bin/env node
/**
 * capture-pdf-paper skill eval — contract gate (see evals/skills/lib).
 * Sink behavior (incl. PDF extraction via unpdf) covered by the substrate's
 * extract path; sink dedup/write covered by tests/unit/sidecar/cli/lib/para-capture-resource.spec.ts.
 */
import { fileURLToPath } from 'url';
import { dirname, join, resolve } from 'path';
import { runCaptureContractEval } from '../lib/capture-skill-contract.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');

runCaptureContractEval({
  here: HERE,
  skillPath: join(REPO_ROOT, 'prompts/skills/capture-pdf-paper/SKILL.md'),
  packId: 'capture-pdf-paper',
  name: 'capture-pdf-paper',
  extra: [
    { check: 'types-paper', ok: (b) => /--type paper/.test(b), detail: 'must file via the sink with --type paper' },
    { check: 'prefers-pdf-url', ok: (b) => /pdf url/i.test(b) || /arxiv\.org\/pdf/i.test(b), detail: 'must prefer the PDF URL over the abstract page for full text' },
  ],
});
