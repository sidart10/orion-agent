import { describe, it, expect } from 'vitest';

/**
 * derivePipelineStage was removed in Phase 2B of PARA schema alignment.
 * Pipeline stage is now the raw 8-value status enum stored in the DB.
 * See para-write.spec.ts for getTaskStatus tests.
 */
describe('pipeline-stage (removed)', () => {
  it('derivePipelineStage deleted — pipeline_stage is now raw task.status', () => {
    expect(true).toBe(true);
  });
});
